
const express = require("express");
const WebSocket = require("ws");
const fs = require("fs");
const crypto = require("crypto");
const path = require("path");

const app = express();

app.use(express.static(path.join(__dirname, "public")));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

const PORT = process.env.PORT || 8080;
const KEY_ID = process.env.KALSHI_API_KEY_ID;
const KEY_PATH = process.env.KALSHI_PRIVATE_KEY_PATH;

const WS_URL = "wss://external-api-ws.kalshi.com/trade-api/ws/v2";
const REST_BASE = "https://external-api-read.kalshi.com/trade-api/v2";

const clients = new Set();

let ws = null;
let retryTimer = null;
let subId = 1;
let tickerSid = null;
let orderbookSid = null;
let lastOrderbookSeq = null;
let orderbookNeedsSnapshot = true;
let lastSnapshotRequestAt = 0;
let refreshingMarket = false;

const orderBook = {
  yes: {},
  no: {}
};

const latest = {
  connected: false,
  cfPrice: null,
  cfTimestamp: null,
  marketTicker: null,
  yesBid: null,
  yesAsk: null,
  noBid: null,
  noAsk: null,
  strike: null,
  strikeType: null,
  strikeUpdatedAt: null,
  marketCloseTime: null,
  marketStatus: null,
  lastMessage: null,
  errors: []
};


// BROADCAST DASHBOARD UPDATES

function broadcast() {
  const payload = JSON.stringify({
    type: "snapshot",
    data: latest
  });

  for (const client of clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}


// ERROR HANDLING

function setError(error) {
  const message = String(
    error && error.message ? error.message : error
  ).slice(0, 240);

  latest.errors = [
    message,
    ...latest.errors.filter(item => item !== message)
  ].slice(0, 4);

  broadcast();
}

function clearError(message) {
  latest.errors = latest.errors.filter(
    item => item !== message
  );
}


// KALSHI AUTHENTICATION

function signedHeaders(pathToSign) {
  if (
    !KEY_ID ||
    (!KEY_PATH && !process.env.KALSHI_PRIVATE_KEY)
  ) {
    throw new Error(
      "Missing Kalshi API credentials. Check Render environment variables."
    );
  }

  const keyText = process.env.KALSHI_PRIVATE_KEY
    ? process.env.KALSHI_PRIVATE_KEY.replace(/\\n/g, "\n")
    : fs.readFileSync(KEY_PATH, "utf8");

  const privateKey = crypto.createPrivateKey(keyText);

  const timestamp = Date.now().toString();

  const message = Buffer.from(
    timestamp + "GET" + pathToSign
  );

  let signature;

  if (privateKey.asymmetricKeyType === "ed25519") {
    signature = crypto.sign(null, message, privateKey);

  } else if (privateKey.asymmetricKeyType === "rsa") {
    signature = crypto.sign("sha256", message, {
      key: privateKey,
      padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
      saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST
    });

  } else {
    throw new Error(
      "Unsupported Kalshi key type: " +
      privateKey.asymmetricKeyType
    );
  }

  return {
    "KALSHI-ACCESS-KEY": KEY_ID,
    "KALSHI-ACCESS-SIGNATURE": signature.toString("base64"),
    "KALSHI-ACCESS-TIMESTAMP": timestamp
  };
}


// GET ACTIVE XRP MARKET

async function getActiveMarket() {
  const response = await fetch(
    REST_BASE + "/markets?series_ticker=KXXRP15M&status=open&limit=100",
    { headers: { "Accept": "application/json" } }
  );

  if (!response.ok) {
    throw new Error("Kalshi public market REST HTTP " + response.status);
  }

  const body = await response.json();
  const markets = Array.isArray(body.markets) ? body.markets : [];
  const now = Date.now();

  const live = markets.filter(m => {
    const open = m.open_time ? Date.parse(m.open_time) : NaN;
    const close = m.close_time ? Date.parse(m.close_time) : NaN;
    return (!Number.isFinite(open) || open <= now) &&
      (!Number.isFinite(close) || close > now);
  });

  const candidates = live.length ? live : markets;
  candidates.sort((a, b) =>
    (Date.parse(b.open_time || b.created_time || 0) || 0) -
    (Date.parse(a.open_time || a.created_time || 0) || 0)
  );

  const market =
    candidates.find(m => m.status === "active") ||
    candidates.find(m => m.status === "open") ||
    candidates[0];

  if (!market) throw new Error("No current open KXXRP15M market returned by Kalshi");
  return market;
}


// REQUEST ORDERBOOK SNAPSHOT

function requestOrderbookSnapshot() {
  if (
    !ws ||
    ws.readyState !== WebSocket.OPEN ||
    !orderbookSid ||
    !latest.marketTicker
  ) {
    return;
  }

  // Avoid flooding Kalshi with snapshot requests during a bad feed.
  const now = Date.now();
  if (now - lastSnapshotRequestAt < 2000) return;
  lastSnapshotRequestAt = now;

  ws.send(JSON.stringify({
    id: subId++,
    cmd: "update_subscription",
    params: {
      sids: [orderbookSid],
      market_tickers: [latest.marketTicker],
      action: "get_snapshot"
    }
  }));
}


// CLEAR ORDERBOOK

function clearOrderbook() {
  orderBook.yes = {};
  orderBook.no = {};

  latest.yesBid = null;
  latest.yesAsk = null;
  latest.noBid = null;
  latest.noAsk = null;
}


// UPDATE ORDERBOOK QUOTES

function updateOrderbookQuotes() {
  const yesPrices = Object.keys(orderBook.yes)
    .filter(price => Number(orderBook.yes[price]) > 0)
    .map(Number)
    .filter(Number.isFinite);

  const noPrices = Object.keys(orderBook.no)
    .filter(price => Number(orderBook.no[price]) > 0)
    .map(Number)
    .filter(Number.isFinite);

  const bestYes = yesPrices.length
    ? Math.max(...yesPrices)
    : null;

  const bestNo = noPrices.length
    ? Math.max(...noPrices)
    : null;

  if (bestYes === null || bestNo === null) {
    latest.yesBid = bestYes;
    latest.noBid = bestNo;

    latest.yesAsk =
      bestNo === null ? null : 1 - bestNo;

    latest.noAsk =
      bestYes === null ? null : 1 - bestYes;

    broadcast();
    return;
  }

  const combinedBids = bestYes + bestNo;

  if (combinedBids > 1.001) {
    const warning = "Order book crossed or out of sync";

    if (!latest.errors.includes(warning)) {
      latest.errors = [
        warning,
        ...latest.errors
      ].slice(0, 4);
    }

    // Never publish a crossed book as tradable. Discard the local
    // levels and request a clean snapshot so the feed can recover
    // even when Kalshi has not emitted a sequence-number gap.
    latest.yesBid = null;
    latest.yesAsk = null;
    latest.noBid = null;
    latest.noAsk = null;

    orderBook.yes = {};
    orderBook.no = {};
    orderbookNeedsSnapshot = true;
    requestOrderbookSnapshot();

    console.log(
      "ORDERBOOK CROSS WARNING:",
      "YES:",
      bestYes,
      "NO:",
      bestNo,
      "TOTAL:",
      combinedBids,
      "— requesting fresh snapshot"
    );

  } else {
    clearError("Order book crossed or out of sync");

    latest.yesBid = bestYes;
    latest.noBid = bestNo;

    latest.yesAsk = 1 - bestNo;
    latest.noAsk = 1 - bestYes;
  }

  broadcast();
}


// CHECK FOR NEW XRP MARKET

async function refreshActiveMarket() {
  if (refreshingMarket) {
    return;
  }

  refreshingMarket = true;

  try {
    const market = await getActiveMarket();

    const oldTicker = latest.marketTicker;
    const newTicker = market.ticker;

    if (oldTicker === newTicker) {
      latest.marketStatus = market.status;
      latest.strike = market.floor_strike ?? null;
      latest.strikeType = market.strike_type ?? null;
      latest.strikeUpdatedAt = Date.now();
      latest.marketCloseTime = market.close_time ?? null;
      broadcast();
      return;
    }

    console.log(
      "MARKET ROLLOVER:",
      oldTicker,
      "->",
      newTicker
    );

    latest.marketTicker = newTicker;
    latest.marketStatus = market.status;
    latest.strike = market.floor_strike ?? null;
    latest.strikeType = market.strike_type ?? null;
    latest.strikeUpdatedAt = Date.now();
    latest.marketCloseTime = market.close_time ?? null;
    clearOrderbook();

    lastOrderbookSeq = null;
    orderbookNeedsSnapshot = true;

    // ADD NEW TICKER MARKET

    // The public strike feed remains available when WS is offline.
    if (ws && ws.readyState === WebSocket.OPEN && tickerSid && orderbookSid) {
      for (const sid of [tickerSid, orderbookSid]) {
        ws.send(JSON.stringify({
          id: subId++,
          cmd: "update_subscription",
          params: {
            sids: [sid],
            market_tickers: [newTicker],
            action: "add_markets"
          }
        }));
      }
      requestOrderbookSnapshot();
      if (oldTicker) {
        for (const sid of [tickerSid, orderbookSid]) {
          ws.send(JSON.stringify({
            id: subId++,
            cmd: "update_subscription",
            params: {
              sids: [sid],
              market_tickers: [oldTicker],
              action: "delete_markets"
            }
          }));
        }
      }
    }

    broadcast();

  } catch (error) {
    setError(
      "Market refresh error: " + error.message
    );

  } finally {
    refreshingMarket = false;
  }
}


// CONNECT TO KALSHI

function connect() {
  if (
    !KEY_ID ||
    (!KEY_PATH && !process.env.KALSHI_PRIVATE_KEY)
  ) {
    setError(
      "Configure Kalshi API credentials in Render environment variables."
    );
    return;
  }

  try {
    ws = new WebSocket(
      WS_URL,
      {
        headers: signedHeaders("/trade-api/ws/v2")
      }
    );

    ws.on("open", async () => {
      latest.connected = true;
      latest.errors = [];

      tickerSid = null;
      orderbookSid = null;

      lastOrderbookSeq = null;
      orderbookNeedsSnapshot = true;

      clearOrderbook();
      broadcast();

      try {
        const market = await getActiveMarket();

        latest.marketTicker = market.ticker;
        latest.marketStatus = market.status;

        latest.strike = market.floor_strike ?? null;
        latest.strikeType = market.strike_type ?? null;
        latest.strikeUpdatedAt = Date.now();
        latest.marketCloseTime = market.close_time ?? null;
        broadcast();

        // Subscribe to both XRP benchmark streams:
        // 5Hz for the freshest live price, 1Hz for Kalshi's rolling averages.
        ws.send(JSON.stringify({
          id: subId++,
          cmd: "subscribe",
          params: {
            channels: ["cfbenchmarks_value_5hz"],
            index_ids: ["XRPUSD_RTI"]
          }
        }));

        ws.send(JSON.stringify({
          id: subId++,
          cmd: "subscribe",
          params: {
            channels: ["cfbenchmarks_value"],
            index_ids: ["XRPUSD_RTI"]
          }
        }));

        // SUBSCRIBE TO TICKER AND ORDERBOOK

        ws.send(JSON.stringify({
          id: subId++,
          cmd: "subscribe",
          params: {
            channels: [
              "ticker",
              "orderbook_delta"
            ],
            market_tickers: [
              latest.marketTicker
            ]
          }
        }));

      } catch (error) {
        setError(error);
      }
    });


    // HANDLE INCOMING MESSAGES

    ws.on("message", raw => {
      latest.lastMessage = new Date().toISOString();

      try {
        const message = JSON.parse(raw.toString());

        const data =
          message.msg ||
          message.data ||
          message;


        // SUBSCRIPTION IDS

        if (
          message.type === "subscribed" &&
          message.msg
        ) {
          if (
            message.msg.channel === "orderbook_delta"
          ) {
            orderbookSid = message.msg.sid;

            console.log(
              "ORDERBOOK SID:",
              orderbookSid
            );
          }

          if (
            message.msg.channel === "ticker"
          ) {
            tickerSid = message.msg.sid;

            console.log(
              "TICKER SID:",
              tickerSid
            );
          }
        }


        // WEBSOCKET ERRORS

        if (message.type === "error") {
          setError(
            "Kalshi WebSocket error: " +
            JSON.stringify(data)
          );
        }


        // XRP CF BENCHMARKS PRICE

        if (
          message.type === "cfbenchmarks_value" ||
          message.type === "cfbenchmarks_value_5hz"
        ) {
          const cf =
            typeof data.data === "string"
              ? JSON.parse(data.data)
              : (data.data || data);

          const indexId =
            data.index_id ||
            cf.index_id ||
            cf.id;

          if (indexId === "XRPUSD_RTI") {
            const value =
              data.value_usd ??
              cf.value ??
              data.value ??
              data.index_value ??
              data.price ??
              data.cfbenchmarks_value;

            const sourceTimestamp = Number(
              data.source_ts_ms ??
              cf.time ??
              data.ts_ms ??
              data.timestamp ??
              data.received_at ??
              Date.now()
            );

            // The 5Hz and 1Hz streams can overlap. Never let an older
            // 1Hz tick overwrite a newer 5Hz price.
            if (
              value !== undefined &&
              Number.isFinite(Number(value)) &&
              sourceTimestamp >= Number(latest.cfTimestamp || 0)
            ) {
              latest.cfPrice = Number(value);
              latest.cfTimestamp = sourceTimestamp;
            }
          }
        }


        // ORDERBOOK SNAPSHOTS AND DELTAS
        // Track sequence numbers for the entire subscription.

        if (
          message.sid === orderbookSid &&
          Number.isFinite(message.seq) &&
          (
            message.type === "orderbook_snapshot" ||
            message.type === "orderbook_delta"
          )
        ) {
          const ticker = data.market_ticker;

          // NEW SNAPSHOT

          if (
            message.type === "orderbook_snapshot"
          ) {
            lastOrderbookSeq = message.seq;

            if (ticker === latest.marketTicker) {
              orderBook.yes = {};
              orderBook.no = {};

              for (
                const level of (
                  data.yes_dollars_fp || []
                )
              ) {
                const price = String(level[0]);
                const size = Number(level[1]);

                if (
                  Number.isFinite(size) &&
                  size > 0
                ) {
                  orderBook.yes[price] = size;
                }
              }

              for (
                const level of (
                  data.no_dollars_fp || []
                )
              ) {
                const price = String(level[0]);
                const size = Number(level[1]);

                if (
                  Number.isFinite(size) &&
                  size > 0
                ) {
                  orderBook.no[price] = size;
                }
              }

              orderbookNeedsSnapshot = false;

              console.log(
                "ORDERBOOK SNAPSHOT RECEIVED:",
                ticker,
                "SEQ:",
                message.seq
              );

              updateOrderbookQuotes();
            }
          }

          // ORDERBOOK DELTA

          else {
            const expectedSeq =
              lastOrderbookSeq === null
                ? null
                : lastOrderbookSeq + 1;

            if (
              expectedSeq === null ||
              message.seq !== expectedSeq
            ) {
              console.log(
                "ORDERBOOK SEQUENCE GAP:",
                lastOrderbookSeq,
                "->",
                message.seq
              );

              lastOrderbookSeq = message.seq;
              orderbookNeedsSnapshot = true;

              clearOrderbook();
              requestOrderbookSnapshot();

            } else {
              lastOrderbookSeq = message.seq;

              if (
                ticker === latest.marketTicker &&
                !orderbookNeedsSnapshot
              ) {
                const side = data.side;
                const price = String(
                  data.price_dollars
                );

                const delta = Number(
                  data.delta_fp
                );

                if (
                  (side === "yes" || side === "no") &&
                  Number.isFinite(delta)
                ) {
                  const book = orderBook[side];

                  const newSize =
                    (book[price] || 0) + delta;

                  if (newSize <= 0) {
                    delete book[price];
                  } else {
                    book[price] = newSize;
                  }

                  updateOrderbookQuotes();
                }
              }
            }
          }
        }


        // IMPORTANT:
        // Ticker messages do not overwrite orderbook quotes.
        // The orderbook feed is the only source for those fields.

        broadcast();

      } catch (error) {
        setError(
          "Message parsing error: " + error.message
        );
      }
    });


    // CONNECTION CLOSED

    ws.on("close", () => {
      latest.connected = false;

      tickerSid = null;
      orderbookSid = null;

      lastOrderbookSeq = null;
      orderbookNeedsSnapshot = true;

      clearOrderbook();
      broadcast();

      clearTimeout(retryTimer);

      retryTimer = setTimeout(
        connect,
        5000
      );
    });


    // WEBSOCKET ERRORS

    ws.on("error", error => {
      setError(
        "WebSocket error: " + error.message
      );
    });

  } catch (error) {
    setError(error);

    clearTimeout(retryTimer);

    retryTimer = setTimeout(
      connect,
      5000
    );
  }
}


// DASHBOARD STATUS ENDPOINT

app.get("/api/status", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(latest);
});

// Dedicated official Kalshi contract strike endpoint.
app.get("/api/strike", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    source: "Kalshi Trade API v2",
    seriesTicker: "KXXRP15M",
    marketTicker: latest.marketTicker,
    strike: latest.strike,
    strikeType: latest.strikeType,
    marketStatus: latest.marketStatus,
    marketCloseTime: latest.marketCloseTime,
    updatedAt: latest.strikeUpdatedAt
  });
});


// START SERVER

const server = app.listen(PORT, () => {
  console.log(
    "XRP live feed server listening on " + PORT
  );
});


// DASHBOARD LIVE CONNECTION

const wss = new WebSocket.Server({
  server,
  path: "/live"
});

wss.on("connection", client => {
  clients.add(client);

  client.send(JSON.stringify({
    type: "snapshot",
    data: latest
  }));

  client.on("close", () => {
    clients.delete(client);
  });
});


// CHECK FOR MARKET ROLLOVER

// Poll the official strike independently of the authenticated WS connection.
refreshActiveMarket();
setInterval(refreshActiveMarket, 2000);


// START KALSHI CONNECTION

connect();
