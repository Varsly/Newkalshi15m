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
const orderBook = {
  yes: {},
  no: {}
};
let latest = {
  connected: false, cfPrice: null, cfTimestamp: null,
  marketTicker: null, yesBid: null, yesAsk: null, noBid: null, noAsk: null,
  strike: null, marketStatus: null, lastMessage: null, errors: []
};
const clients = new Set();
let ws = null, retryTimer = null, subId = 1;
let orderbookSid = null;
let lastOrderbookSeq = null;

let orderbookNeedsSnapshot = false;
let tickerSid = null;
let refreshingMarket = false;
function broadcast() {
  const msg = JSON.stringify({type:"snapshot", data:latest});
  for (const c of clients) if (c.readyState === WebSocket.OPEN) c.send(msg);
}
function setError(e) {
  latest.errors = [String(e).slice(0,240), ...latest.errors].slice(0,4);
  broadcast();
}

function signedHeaders(pathToSign) {
  if (!KEY_ID || (!KEY_PATH && !process.env.KALSHI_PRIVATE_KEY)) {
    throw new Error("Missing Kalshi API credentials.");
  }

  const keyText = process.env.KALSHI_PRIVATE_KEY
    ? process.env.KALSHI_PRIVATE_KEY.replace(/\\n/g, "\n")
    : fs.readFileSync(KEY_PATH, "utf8");

  const privateKey = crypto.createPrivateKey(keyText);
  const ts = Date.now().toString();
  const message = Buffer.from(ts + "GET" + pathToSign);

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
      "Unsupported Kalshi key type: " + privateKey.asymmetricKeyType
    );
  }

  return {
    "KALSHI-ACCESS-KEY": KEY_ID,
    "KALSHI-ACCESS-SIGNATURE": signature.toString("base64"),
    "KALSHI-ACCESS-TIMESTAMP": ts
  };
}

async function getActiveMarket() {
  const p="/trade-api/v2/markets?series_ticker=KXXRP15M&status=open";
  const url="https://external-api-read.kalshi.com"+p;
  const r=await fetch(url,{headers:signedHeaders("/trade-api/v2/markets")});
  if(!r.ok) throw new Error("Kalshi market REST HTTP "+r.status);
  const j=await r.json();
  const markets=j.markets||[];
  const m=markets.find(x=>x.status==="active")||markets[0];
  if(!m) throw new Error("No open KXXRP15M market found");
  latest.marketTicker=m.ticker; latest.marketStatus=m.status;
  latest.strike=m.floor_strike ?? m.strike ?? null;
  latest.yesBid=m.yes_bid??null;latest.yesAsk=m.yes_ask??null;
  latest.noBid=m.no_bid??null;latest.noAsk=m.no_ask??null;
  broadcast(); return m;
}
async function refreshActiveMarket() {
  if (refreshingMarket) return;

  if (
    !ws ||
    ws.readyState !== WebSocket.OPEN ||
    !tickerSid ||
    !orderbookSid
  ) return;

  refreshingMarket = true;

  try {
    const oldTicker = latest.marketTicker;
    const savedQuotes = {
  yesBid: latest.yesBid,
  yesAsk: latest.yesAsk,
  noBid: latest.noBid,
  noAsk: latest.noAsk
};
    const m = await getActiveMarket();
    const newTicker = m.ticker;
    if (oldTicker === newTicker) {
  latest.yesBid = savedQuotes.yesBid;
  latest.yesAsk = savedQuotes.yesAsk;
  latest.noBid = savedQuotes.noBid;
  latest.noAsk = savedQuotes.noAsk;
  return;
    }

    if (!oldTicker || oldTicker === newTicker) return;

    console.log("MARKET ROLLOVER:", oldTicker, "->", newTicker);

    orderBook.yes = {};
    orderBook.no = {};

    latest.yesBid = null;
    latest.yesAsk = null;
    latest.noBid = null;
    latest.noAsk = null;

    // Add new ticker subscription
    ws.send(JSON.stringify({
      id: subId++,
      cmd: "update_subscription",
      params: {
        sids: [tickerSid],
        market_tickers: [newTicker],
        action: "add_markets",
        send_initial_snapshot: true
      }
    }));

    // Add new order book market
    ws.send(JSON.stringify({
      id: subId++,
      cmd: "update_subscription",
      params: {
        sids: [orderbookSid],
        market_tickers: [newTicker],
        action: "add_markets"
      }
    }));

    // Request fresh order book snapshot
    ws.send(JSON.stringify({
      id: subId++,
      cmd: "update_subscription",
      params: {
        sids: [orderbookSid],
        market_tickers: [newTicker],
        action: "get_snapshot"
      }
    }));

    // Remove old market subscriptions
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

    broadcast();

  } catch (e) {
    setError("Market refresh error: " + e.message);
  } finally {
    refreshingMarket = false;
  }
}

function connect() {
  if (!KEY_ID || (!KEY_PATH && !process.env.KALSHI_PRIVATE_KEY)) {setError("Configure Kalshi API credentials in .env to connect authenticated CF index feed.");return;}
  try {
    const wsPath="/trade-api/ws/v2";
    const headers=signedHeaders(wsPath);
    ws=new WebSocket(WS_URL,{headers});
    ws.on("open",async()=>{
      latest.connected=true;latest.errors=[];broadcast();
      try {
        await getActiveMarket();
        orderBook.yes = {};
orderBook.no = {};

latest.yesBid = null;
latest.yesAsk = null;
latest.noBid = null;
latest.noAsk = null;
        // Subscribe to CF Benchmarks XRP index at the 1Hz channel.
        ws.send(JSON.stringify({id:subId++,cmd:"subscribe",params:{channels:["cfbenchmarks_value"],index_ids:["XRPUSDRTI"]}}));
        ws.send(JSON.stringify({
  id: subId++,
  cmd: "subscribe",
  params: {
    channels: ["cfbenchmarks_value"],
    index_ids: ["all"]
  }
}));
        // Subscribe to live market ticker/orderbook data.
        if(latest.marketTicker) ws.send(JSON.stringify({id:subId++,cmd:"subscribe",params:{channels:["ticker","orderbook_delta"],market_tickers:[latest.marketTicker]}}));
      } catch(e){setError(e);}
    });
ws.on("message", (raw) => {
  latest.lastMessage = new Date().toISOString();

  try {
    const m = JSON.parse(raw.toString());
    if (m.type === "subscribed" && m.msg) {
  if (m.msg.channel === "orderbook_delta") {
    orderbookSid = m.msg.sid;
    console.log("ORDERBOOK SID:", orderbookSid);
  }

  if (m.msg.channel === "ticker") {
    tickerSid = m.msg.sid;
    console.log("TICKER SID:", tickerSid);
  }
    }
    console.log("KALSHI RAW MESSAGE:", raw.toString());
    if (m.type === "subscribed" || m.type === "subscription") {
  console.log("SUBSCRIPTION RESPONSE:", JSON.stringify(m));
    }
    if (m.type === "orderbook_snapshot") {
      lastOrderbookSeq = m.seq;
orderbookNeedsSnapshot = false;
  console.log("SNAPSHOT DATA:", JSON.stringify(m.msg));
    }if (m.sid === orderbookSid && Number.isFinite(m.seq)) {
  if (lastOrderbookSeq !== null && m.seq !== lastOrderbookSeq + 1) {
    
// Kalshi order book snapshot and updates
if (
  (m.type === "orderbook_snapshot" ||
   m.type === "orderbook_delta") &&
  d.market_ticker === latest.marketTicker
) {
  if (m.type === "orderbook_snapshot") {lastOrderbookSeq = m.seq;
orderbookNeedsSnapshot = false;
    orderBook.yes = {};
    orderBook.no = {};

    const yesLevels = d.yes_dollars_fp || [];
const noLevels = d.no_dollars_fp || [];

    for (const level of yesLevels) {
      orderBook.yes[level[0]] = Number(level[1]);
    }console.log("ORDERBOOK SEQUENCE GAP:", lastOrderbookSeq, "->", m.seq);
    orderBook.yes = {};
    orderBook.no = {};
    lastOrderbookSeq = null;
    latest.yesBid = null;
    latest.yesAsk = null;
    latest.noBid = null;
    latest.noAsk = null;
  } else {
    lastOrderbookSeq = m.seq;
  }
    }
if (
  m.sid === orderbookSid &&
  Number.isFinite(m.seq) &&
  (m.type === "orderbook_snapshot" || m.type === "orderbook_delta")
) {
  if (
    lastOrderbookSeq !== null &&
    m.seq !== lastOrderbookSeq + 1
  ) {
    console.log("ORDERBOOK SEQUENCE GAP:", lastOrderbookSeq, "->", m.seq);

    orderBook.yes = {};
    orderBook.no = {};

    lastOrderbookSeq = null;
    orderbookNeedsSnapshot = true;
    ws.send(JSON.stringify({
  id: subId++,
  cmd: "update_subscription",
  params: {
    sids: [orderbookSid],
    market_tickers: [latest.marketTicker],
    action: "get_snapshot"
  }
}));

    latest.yesBid = null;
    latest.yesAsk = null;
    latest.noBid = null;
    latest.noAsk = null;
  } else {
    lastOrderbookSeq = m.seq;
  }
}
    const d = m.msg || m.data || m;
    const channel = m.channel || "";

    
    // XRP CF Benchmarks price
    if (m.type === "cfbenchmarks_value") {
      const cf = typeof d.data === "string"
        ? JSON.parse(d.data)
        : (d.data || d);

      const indexId = d.index_id || cf.id;

      if (indexId === "XRPUSD_RTI") {
        const value =
          cf.value ??
          d.value_usd ??
          d.value ??
          d.index_value ??
          d.price ??
          d.cfbenchmarks_value;

        if (value !== undefined) {
          latest.cfPrice = Number(value);
          latest.cfTimestamp =
            cf.time ?? d.source_ts_ms ?? d.ts_ms ?? d.timestamp ?? Date.now();
        }
      }
    }



  latest.lastMessage = new Date().toISOString();

  try {
    const m = JSON.parse(raw.toString());

    if (m.type === "subscribed" && m.msg) {
      if (m.msg.channel === "orderbook_delta") {
        orderbookSid = m.msg.sid;
        console.log("ORDERBOOK SID:", orderbookSid);
      }

      if (m.msg.channel === "ticker") {
        tickerSid = m.msg.sid;
        console.log("TICKER SID:", tickerSid);
      }
    }

    console.log("KALSHI RAW MESSAGE:", raw.toString());

    if (m.type === "subscribed" || m.type === "subscription") {
      console.log("SUBSCRIPTION RESPONSE:", JSON.stringify(m));
    

    const d = m.msg || m.data || m;
    const channel = m.channel || "";

    // XRP CF Benchmarks price
    if (m.type === "cfbenchmarks_value") {
      const cf = typeof d.data === "string"
        ? JSON.parse(d.data)
        : (d.data || d);

      const indexId = d.index_id || cf.id;

      if (indexId === "XRPUSD_RTI") {
        const value =
          cf.value ??
          d.value_usd ??
          d.value ??
          d.index_value ??
          d.price ??
          d.cfbenchmarks_value;

        if (value !== undefined) {
          latest.cfPrice = Number(value);
          latest.cfTimestamp =
            cf.time ?? d.source_ts_ms ?? d.ts_ms ??
            d.timestamp ?? Date.now();
        }
      }
    }

    // Order book sequence tracking
    if (
      m.sid === orderbookSid &&
      Number.isFinite(m.seq) &&
      (m.type === "orderbook_snapshot" ||
       m.type === "orderbook_delta")
    ) {
      
        lastOrderbookSeq = m.seq;

        if (d.market_ticker === latest.marketTicker) {
          orderbookNeedsSnapshot = false;
        }

        console.log("ORDERBOOK SNAPSHOT RECEIVED:", m.seq);
      } else if (m.type === "orderbook_delta") {
        if (
          !orderbookNeedsSnapshot &&
          lastOrderbookSeq !== null &&
          m.seq !== lastOrderbookSeq + 1
        ) {
          console.log(
            "ORDERBOOK SEQUENCE GAP:",
            lastOrderbookSeq,
            "->",
            m.seq
          );

          orderBook.yes = {};
          orderBook.no = {};

          lastOrderbookSeq = null;
          orderbookNeedsSnapshot = true;

          latest.yesBid = null;
          latest.yesAsk = null;
          latest.noBid = null;
          latest.noAsk = null;

          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
              id: subId++,
              cmd: "update_subscription",
              params: {
                sids: [orderbookSid],
                market_tickers: [latest.marketTicker],
                action: "get_snapshot"

ws.on("message", (raw) => {
  latest.lastMessage = new Date().toISOString();

  try {
    const m = JSON.parse(raw.toString());

    // Subscription IDs
    if (m.type === "subscribed" && m.msg) {
      if (m.msg.channel === "orderbook_delta") {
        orderbookSid = m.msg.sid;
        console.log("ORDERBOOK SID:", orderbookSid);
      }

      if (m.msg.channel === "ticker") {
        tickerSid = m.msg.sid;
        console.log("TICKER SID:", tickerSid);
      }
    }

    console.log("KALSHI RAW MESSAGE:", raw.toString());

    if (m.type === "subscribed" || m.type === "subscription") {
      console.log("SUBSCRIPTION RESPONSE:", JSON.stringify(m));
    }

    const d = m.msg || m.data || m;
    const channel = m.channel || "";

    // XRP CF Benchmarks price
    if (m.type === "cfbenchmarks_value") {
      const cf = typeof d.data === "string"
        ? JSON.parse(d.data)
        : (d.data || d);

      const indexId = d.index_id || cf.id;

      if (indexId === "XRPUSD_RTI") {
        const value =
          cf.value ??
          d.value_usd ??
          d.value ??
          d.index_value ??
          d.price ??
          d.cfbenchmarks_value;

        if (value !== undefined) {
          latest.cfPrice = Number(value);
          latest.cfTimestamp =
            cf.time ?? d.source_ts_ms ?? d.ts_ms ??
            d.timestamp ?? Date.now();
        }
      }
    }

    // Order book sequence tracking
    if (
      m.sid === orderbookSid &&
      Number.isFinite(m.seq) &&
      (m.type === "orderbook_snapshot" ||
       m.type === "orderbook_delta")
    ) {
      if (m.type === "orderbook_snapshot") {
        lastOrderbookSeq = m.seq;

        if (d.market_ticker === latest.marketTicker) {
          orderbookNeedsSnapshot = false;
        }

        console.log("ORDERBOOK SNAPSHOT RECEIVED:", m.seq);

      } else if (m.type === "orderbook_delta") {
        if (
          !orderbookNeedsSnapshot &&
          lastOrderbookSeq !== null &&
          m.seq !== lastOrderbookSeq + 1
        ) {
          console.log(
            "ORDERBOOK SEQUENCE GAP:",
            lastOrderbookSeq,
            "->",
            m.seq
          );

          orderBook.yes = {};
          orderBook.no = {};

          lastOrderbookSeq = null;
          orderbookNeedsSnapshot = true;

          latest.yesBid = null;
          latest.yesAsk = null;
          latest.noBid = null;
          latest.noAsk = null;

          if (ws.readyState === WebSocket.OPEN) {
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

        } else if (!orderbookNeedsSnapshot) {
          lastOrderbookSeq = m.seq;
        }
      }
    }

    // Kalshi order book snapshot and updates
    if (
      (m.type === "orderbook_snapshot" ||
       m.type === "orderbook_delta") &&
      d.market_ticker === latest.marketTicker
    ) {
      if (m.type === "orderbook_snapshot") {
        orderBook.yes = {};
        orderBook.no = {};

        const yesLevels = d.yes_dollars_fp || [];
        const noLevels = d.no_dollars_fp || [];

        for (const level of yesLevels) {
          orderBook.yes[level[0]] = Number(level[1]);
        }

        for (const level of noLevels) {
          orderBook.no[level[0]] = Number(level[1]);
        }
      }

      if (
        m.type === "orderbook_delta" &&
        !orderbookNeedsSnapshot
      ) {
        const side = d.side;
        const price = d.price_dollars;
        const delta = Number(d.delta_fp);

        if (
          (side === "yes" || side === "no") &&
          price !== undefined &&
          Number.isFinite(delta)
        ) {
          const book = orderBook[side];
          const newSize = (book[price] || 0) + delta;

          if (newSize <= 0) {
            delete book[price];
          } else {
            book[price] = newSize;
          }
        }
      }

      const yesPrices = Object.keys(orderBook.yes)
        .filter(p => orderBook.yes[p] > 0)
        .map(Number);

      const noPrices = Object.keys(orderBook.no)
        .filter(p => orderBook.no[p] > 0)
        .map(Number);

      const bestYes = yesPrices.length
        ? Math.max(...yesPrices)
        : null;

      const bestNo = noPrices.length
        ? Math.max(...noPrices)
        : null;

      if (
        bestYes !== null &&
        bestNo !== null &&
        bestYes + bestNo > 1.001
      ) {
        latest.yesBid = null;
        latest.yesAsk = null;
        latest.noBid = null;
        latest.noAsk = null;

        if (!latest.errors.includes(
          "Order book crossed or out of sync"
        )) {
          latest.errors.push(
            "Order book crossed or out of sync"
          );
        }
      } else {
        latest.yesBid = bestYes;
        latest.noBid = bestNo;
        latest.yesAsk = bestNo === null ? null : 1 - bestNo;
        latest.noAsk = bestYes === null ? null : 1 - bestYes;
      }
    }

    // Kalshi market ticker
    if (
      channel.includes("ticker") ||
      d.market_ticker === latest.marketTicker
    ) {
      if (d.market_ticker === latest.marketTicker) {
        latest.yesBid = d.yes_bid ?? latest.yesBid;
        latest.yesAsk = d.yes_ask ?? latest.yesAsk;
        latest.noBid = d.no_bid ?? latest.noBid;
        latest.noAsk = d.no_ask ?? latest.noAsk;
      }
    }

    broadcast();

  } catch (e) {
    setError("Message parsing error: " + e.message);
  }
});


    ws.on("close",()=>{latest.connected=false;broadcast();clearTimeout(retryTimer);retryTimer=setTimeout(connect,5000);});
  } catch(e) {
    setError(e);
    retryTimer = setTimeout(connect, 5000);
  }
  }
app.get("/api/status",(req,res)=>res.json(latest));
const server=app.listen(PORT,()=>console.log("XRP live feed server listening on "+PORT));
const wss=new WebSocket.Server({server,path:"/live"});
wss.on("connection",c=>{clients.add(c);c.send(JSON.stringify({type:"snapshot",data:latest}));c.on("close",()=>clients.delete(c));});
setInterval(refreshActiveMarket, 10000);
connect();
