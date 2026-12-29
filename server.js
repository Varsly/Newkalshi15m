const express = require("express");
const WebSocket = require("ws");
const fs = require("fs");
const crypto = require("crypto");
const path = require("path");

const app = express();
app.use(express.static(path.join(__dirname, "public")));
const PORT = process.env.PORT || 8080;
const KEY_ID = process.env.KALSHI_API_KEY_ID;
const KEY_PATH = process.env.KALSHI_PRIVATE_KEY_PATH;
const WS_URL = "wss://external-api-ws.kalshi.com/trade-api/ws/v2";

let latest = {
  connected: false, cfPrice: null, cfTimestamp: null,
  marketTicker: null, yesBid: null, yesAsk: null, noBid: null, noAsk: null,
  strike: null, marketStatus: null, lastMessage: null, errors: []
};
const clients = new Set();
let ws = null, retryTimer = null, subId = 1;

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
    console.log("KALSHI RAW MESSAGE:", raw.toString());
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

      const value =
  d.value_usd ??
  d.value ??
  d.index_value ??
  d.price ??
  d.cfbenchmarks_value;

if (value !== undefined) {
  latest.cfPrice = Number(value);
  latest.cfTimestamp =
    d.source_ts_ms ?? d.ts_ms ?? d.timestamp ?? Date.now();
}
      if (value !== undefined) {
        latest.cfPrice = Number(value);
        latest.cfTimestamp =
          d.ts_ms ?? d.timestamp ?? Date.now();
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
  }catch(e){setError(e);retryTimer=setTimeout(connect,5000);}
}
app.get("/api/status",(req,res)=>res.json(latest));
const server=app.listen(PORT,()=>console.log("XRP live feed server listening on "+PORT));
const wss=new WebSocket.Server({server,path:"/live"});
wss.on("connection",c=>{clients.add(c);c.send(JSON.stringify({type:"snapshot",data:latest}));c.on("close",()=>clients.delete(c));});
connect();
