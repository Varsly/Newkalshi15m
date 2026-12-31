const express = require("express");
const https = require("https");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 10000;
const SYMBOL = process.env.WTI_MARKET_TICKER || "KXWTIFUTURE";
const POLL_MS = Math.max(15000, Number(process.env.WTI_POLL_MS) || 15000);
const history = [];
let state = { status: "warming", symbol: SYMBOL, price: null, previousClose: null, changePct: null, timestamp: null, source: "Kalshi WTI one-month futures reference index", error: "Waiting for first quote" };
let busy = false;

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { "User-Agent": "Mozilla/5.0 AtlasWTI/1.0", "Accept": "application/json" } }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => body += chunk);
      res.on("end", () => {
        if (res.statusCode !== 200) return reject(new Error("Quote provider HTTP " + res.statusCode));
        try { resolve(JSON.parse(body)); } catch (_) { reject(new Error("Quote provider returned invalid JSON")); }
      });
    });
    req.setTimeout(12000, () => req.destroy(new Error("Quote provider timeout")));
    req.on("error", reject);
  });
}
function ema(values, period) {
  if (!values.length) return null;
  const k = 2 / (period + 1); let out = values[0];
  for (let i = 1; i < values.length; i++) out = values[i] * k + out * (1-k);
  return out;
}
function rsi(values, period = 14) {
  if (values.length <= period) return null;
  let gains = 0, losses = 0;
  for (let i = values.length-period; i < values.length; i++) {
    const d = values[i] - values[i-1]; if (d > 0) gains += d; else losses -= d;
  }
  if (losses === 0) return 100;
  return 100 - 100 / (1 + gains/losses);
}
function analyse(rows) {
  const closes = rows.map(x => x.close).filter(Number.isFinite);
  if (closes.length < 22) return { status: "warming", note: "Need at least 22 fresh Kalshi reference-index samples before technical scoring.", samples: closes.length };
  const last = closes[closes.length-1], e9 = ema(closes.slice(-80),9), e21 = ema(closes.slice(-120),21), r = rsi(closes,14);
  const prev = closes[closes.length-2], roc1 = (last/prev-1)*100;
  const roc5 = closes.length > 5 ? (last/closes[closes.length-6]-1)*100 : null;
  const trend = e9 > e21 ? "UP" : e9 < e21 ? "DOWN" : "FLAT";
  const reversalLong = (r <= 35 ? 25 : r <= 42 ? 12 : 0) + (roc1 > 0 ? 20 : 0) + (last > prev ? 15 : 0) + (e9 > e21 ? 20 : 0);
  const reversalShort = (r >= 65 ? 25 : r >= 58 ? 12 : 0) + (roc1 < 0 ? 20 : 0) + (last < prev ? 15 : 0) + (e9 < e21 ? 20 : 0);
  const pullbackLong = (trend === "UP" ? 35 : 0) + (last < e9 && last > e21 ? 25 : 0) + (r >= 40 && r <= 58 ? 20 : 0) + (roc1 > 0 ? 10 : 0);
  const pullbackShort = (trend === "DOWN" ? 35 : 0) + (last > e9 && last < e21 ? 25 : 0) + (r >= 42 && r <= 60 ? 20 : 0) + (roc1 < 0 ? 10 : 0);
  const best = Math.max(reversalLong,reversalShort,pullbackLong,pullbackShort);
  const side = best < 55 ? "WAIT" : best === reversalLong ? "WATCH LONG REVERSAL" : best === reversalShort ? "WATCH SHORT REVERSAL" : best === pullbackLong ? "WATCH LONG PULLBACK" : "WATCH SHORT PULLBACK";
  return { status:"ready", trend, ema9:e9, ema21:e21, rsi14:r, rocSamplePct:roc1, roc5SamplePct:roc5,
    reversal:{long:reversalLong,short:reversalShort}, pullback:{long:pullbackLong,short:pullbackShort},
    setupScore:best, action:side, disclaimer:"Heuristic setup scores, not calibrated probabilities or proven trade expectancy. Paper research only." };
}
async function refresh() {
  if (busy) return; busy = true;
  try {
    const url = "https://external-api-read.kalshi.com/trade-api/v2/margin/markets/" + encodeURIComponent(SYMBOL);
    const payload = await fetchJson(url);
    const market = payload && payload.market;
    if (!market) throw new Error("Kalshi returned no market object for " + SYMBOL);
    const reference = market.reference_price || {};
    const refRaw = Number(reference.price), sourceTs = Number(reference.ts_ms);
    const contractSize = Number(market.contract_size), multiplier = Number(market.underlying_multiplier);
    if (!Number.isFinite(refRaw) || refRaw <= 0) throw new Error("Kalshi reference price is missing or invalid");
    if (!Number.isFinite(sourceTs) || sourceTs <= 0) throw new Error("Kalshi reference timestamp is missing");
    if (!Number.isFinite(contractSize) || contractSize <= 0 || !Number.isFinite(multiplier) || multiplier <= 0) throw new Error("Kalshi contract conversion metadata is invalid");
    const price = refRaw / (contractSize * multiplier);
    if (!Number.isFinite(price) || price <= 0) throw new Error("Converted WTI price is invalid");
    const sourceAgeMs = Date.now() - sourceTs;
    const prior = history.length ? history[0].close : price;
    const point = { time: sourceTs, open: price, high: price, low: price, close: price, volume: Number(market.volume_24h || 0) };
    if (!history.length || history[history.length-1].time !== sourceTs) history.push(point);
    while (history.length > 1200) history.shift();
    const stale = sourceAgeMs < -30000 || sourceAgeMs > 60000;
    state = { status: stale ? "stale" : "live-data", symbol: SYMBOL, price,
      previousClose: prior, changePct: prior ? (price/prior-1)*100 : 0,
      timestamp: new Date(sourceTs).toISOString(), receivedAt: new Date().toISOString(),
      sourceAgeMs, source: "Kalshi public Perps API · Pyth constant one-month WTI futures index",
      instrument: market.title || "WTI crude oil · constant one-month futures index",
      currency: "USD", exchange: "Kalshi", contractSize, underlyingMultiplier: multiplier,
      contractReferencePrice: refRaw, kalshiMarketPrice: Number(market.price),
      bid: Number(market.bid), ask: Number(market.ask), volume24h: Number(market.volume_24h || 0),
      openInterest: Number(market.open_interest || 0), marketStatus: market.status || "unknown",
      schedule: market.schedule || null, analysis: analyse(history),
      error: stale ? "Kalshi reference index timestamp is outside the 60-second freshness window" : null };
    console.info("WTI KALSHI INDEX:", JSON.stringify({ticker:SYMBOL, priceUsdPerBarrel:Number(price.toFixed(4)), sourceAgeMs, contractSize, multiplier, stale}));
    if (stale) console.warn("WTI reference price stale by " + sourceAgeMs + "ms");
  } catch (error) {
    state = { ...state, status:state.price ? "stale" : "error", error:String(error.message || error), attemptedAt:new Date().toISOString() };
    console.error("WTI FEED:", state.error);
  } finally { busy = false; }
}
app.use((req,res,next)=>{res.set("Cache-Control","no-store");next();});
// Do not let public/index.html (the XRP dashboard in this shared repository) shadow the WTI root route.
app.use(express.static(path.join(__dirname,"public"), { index: false }));
app.get("/",(req,res)=>res.sendFile(path.join(__dirname,"public","wti.html")));
app.get("/api/wti",(req,res)=>res.json({...state,pollMs:POLL_MS,paperOnly:true}));
app.get("/api/wti-history",(req,res)=>res.json({symbol:SYMBOL,interval:"kalshi-reference-samples",points:history,paperOnly:true}));
app.get("/healthz",(req,res)=>res.json({ok:true,service:"atlas-wti",feedStatus:state.status,updatedAt:state.receivedAt||null}));
app.listen(PORT,()=>console.log("Atlas WTI listening on "+PORT+" · "+SYMBOL));
refresh(); setInterval(refresh,POLL_MS);
