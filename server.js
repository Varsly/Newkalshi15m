
const express = require("express");
const WebSocket = require("ws");
const fs = require("fs");
const crypto = require("crypto");
const path = require("path");
const { buildShadowForecast, scoreShadowForecasts } = require("./lib/shadow-models");
const { inspectBinaryBook } = require("./lib/orderbook-guard");
const { resolveMarketStrike } = require("./lib/market-strike");
const { evaluateResearchChallenger } = require("./lib/research-challenger");

const app = express();

// Prevent mobile browsers/proxies from serving a stale dashboard HTML after deploy.
app.use((req, res, next) => {
  if (req.path === "/" || req.path.endsWith(".html")) {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
  }
  next();
});

app.use(express.static(path.join(__dirname, "public"), { setHeaders: (res, filePath) => {
  if (filePath.endsWith(".html")) {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
  }
}}));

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
let cf5hzSid = null;
let cf1hzSid = null;
let lastOrderbookSeq = null;
let orderbookNeedsSnapshot = true;
let lastSnapshotRequestAt = 0;
const SNAPSHOT_MIN_INTERVAL_MS = 15000;
const orderbookRecoveryStats = { crossEvents: 0, recoveredEvents: 0, persistentEvents: 0, snapshotRequests: 0, snapshotsReceived: 0, sequenceGaps: 0, lastCrossAt: null, lastRecoveryMs: null, maxRecoveryMs: 0, lastSnapshotAt: null, lastSequenceGapAt: null, recentEvents: [] };
const ORDERBOOK_EVENTS_FILE = path.join(__dirname, "data", "orderbook-events.json");
function recordOrderbookEvent(type, details = {}) {
  const event = { at: new Date().toISOString(), type, ticker: latest.marketTicker, ...details };
  orderbookRecoveryStats.recentEvents.unshift(event);
  orderbookRecoveryStats.recentEvents = orderbookRecoveryStats.recentEvents.slice(0, 100);
  try {
    fs.mkdirSync(path.dirname(ORDERBOOK_EVENTS_FILE), { recursive: true });
    fs.writeFileSync(ORDERBOOK_EVENTS_FILE, JSON.stringify({ stats: orderbookRecoveryStats, events: orderbookRecoveryStats.recentEvents }, null, 2));
  } catch (error) { console.error("ORDERBOOK JOURNAL WRITE FAILED:", error.message); }
  return event;
}
let activeCrossRecorded = false;
try {
  if (fs.existsSync(ORDERBOOK_EVENTS_FILE)) {
    const saved = JSON.parse(fs.readFileSync(ORDERBOOK_EVENTS_FILE, "utf8"));
    if (saved && saved.stats) Object.assign(orderbookRecoveryStats, saved.stats);
    if (saved && Array.isArray(saved.events)) orderbookRecoveryStats.recentEvents = saved.events.slice(0, 100);
  }
} catch (error) { console.error("ORDERBOOK JOURNAL LOAD FAILED:", error.message); }
let crossedBookSince = null;
let crossRecoveryTimer = null;
let lastTrustedBookAt = null;
let lastTrustedBookQuotes = null;
const orderbookHealth = { status: "awaiting_snapshot", combinedBid: null, excess: null, crossDurationMs: 0, lastTrustedAt: null, lastSnapshotRequestAt: null, note: "Waiting for a synchronized Kalshi orderbook snapshot." };
let refreshingMarket = false;

const orderBook = {
  yes: {},
  no: {}
};

const indexDiagnostics = {
  expectedIndexId: "XRPUSD_RTI",
  lastIndexMessageAt: null,
  lastRawIndexId: null,
  lastRawIndexValue: null,
  lastRawTimestamp: null,
  lastRawPayloadKeys: [],
  lastRejectedIndexReason: null,
  validIndexTickCount: 0,
  lastValidIndexAt: null,
  lastValidIndexPrice: null
};

const latest = {
  connected: false,
  cfPrice: null,
  cfTimestamp: null,
  indexDiagnostics,
  marketTicker: null,
  yesBid: null,
  yesAsk: null,
  noBid: null,
  noAsk: null,
  strike: null,
  strikeSource: null,
  strikeReason: null,
  strikeType: null,
  strikeUpdatedAt: null,
  marketCloseTime: null,
  marketStatus: null,
  lastMessage: null,
  errors: []
};

// Observable paper-trading loop status, exposed on dashboard/API.
const paperStatus = {
  enabled: true, entries: 0, lastEntryAt: null, lastSignal: "Waiting for live XRP ticks",
  lastReasonAt: 0, lastReasonCode: null
};

// PAPER-TRADING JOURNAL (simulation only; never submits real orders)
const PAPER_FILE = path.join(__dirname, "data", "paper-trades.json");
const HISTORY_FILE = path.join(__dirname, "data", "xrp-history.json");
const paperHistory = [];
const SHADOW_FILE = path.join(__dirname, "data", "shadow-models.json");
let shadowJournal = { predictions: [], updatedAt: null };
try {
  if (fs.existsSync(SHADOW_FILE)) {
    const saved = JSON.parse(fs.readFileSync(SHADOW_FILE, "utf8"));
    if (saved && Array.isArray(saved.predictions)) shadowJournal = saved;
  }
} catch (error) { console.error("Shadow model journal load failed:", error.message); }
function saveShadowJournal() {
  try {
    shadowJournal.updatedAt = new Date().toISOString();
    shadowJournal.predictions = shadowJournal.predictions.slice(-5000);
    fs.mkdirSync(path.dirname(SHADOW_FILE), { recursive: true });
    const temp = SHADOW_FILE + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(shadowJournal, null, 2));
    fs.renameSync(temp, SHADOW_FILE);
  } catch (error) { console.error("Shadow model journal save failed:", error.message); }
}
function evaluateShadowModels() {
  const ticker = latest.marketTicker;
  if (!ticker || !Number.isFinite(Number(latest.cfPrice)) || !Number.isFinite(Number(latest.strike))) return;
  const sampledAt = Number(latest.cfTimestamp);
  if (!Number.isFinite(sampledAt)) return;
  const bucket = Math.floor(sampledAt / 30000);
  if (shadowJournal.predictions.some(p => p.ticker === ticker && p.bucket === bucket)) return;
  const bookTrusted = !orderbookNeedsSnapshot && !(latest.errors || []).includes("Order book crossed or out of sync");
  const forecast = buildShadowForecast({
    history: paperHistory, price: Number(latest.cfPrice), strike: Number(latest.strike), timestamp: sampledAt,
    orderBook, quotes: { yesBid: latest.yesBid, yesAsk: latest.yesAsk }, bookTrusted
  });
  if (!forecast) return;
  const secondsLeft = Number.isFinite(Date.parse(latest.marketCloseTime))
    ? (Date.parse(latest.marketCloseTime) - sampledAt) / 1000 : NaN;
  forecast.challenger = evaluateResearchChallenger({
    price: Number(latest.cfPrice), strike: Number(latest.strike),
    return1mPct: forecast.features.return1mPct, return3mPct: forecast.features.return3mPct,
    orderBookImbalance: forecast.features.orderBookImbalance,
    yesBid: latest.yesBid, yesAsk: latest.yesAsk, secondsLeft, bookTrusted
  });
  shadowJournal.predictions.push({ ticker, bucket, sampledAt: new Date(sampledAt).toISOString(),
    price: Number(latest.cfPrice), strike: Number(latest.strike), result: null, ...forecast });
  saveShadowJournal();
}
function shadowModelStats() {
  return { ...scoreShadowForecasts(shadowJournal.predictions), modelVersion: "shadow-ensemble-v1",
    latest: shadowJournal.predictions[shadowJournal.predictions.length - 1] || null,
    note: "Research-only, untrained and uncalibrated model comparisons. No entries are generated from these forecasts." };
}
let lastHistorySaveAt = 0;
try {
  if (fs.existsSync(HISTORY_FILE)) {
    const saved = JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8"));
    if (Array.isArray(saved)) paperHistory.push(...saved.filter(p =>
      Number.isFinite(Number(p.time)) && Number.isFinite(Number(p.price)) && Number(p.price) > 0
    ).slice(-600));
  }
} catch (error) { console.error("XRP history load failed:", error.message); }
function saveXrpHistory(force = false) {
  if (!force && Date.now() - lastHistorySaveAt < 5000) return;
  try {
    fs.mkdirSync(path.dirname(HISTORY_FILE), { recursive: true });
    const temp = HISTORY_FILE + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(paperHistory.slice(-600)));
    fs.renameSync(temp, HISTORY_FILE);
    lastHistorySaveAt = Date.now();
  } catch (error) { console.error("XRP history save failed:", error.message); }
}
const PREDICTION_FILE = path.join(__dirname, "data", "prediction-log.json");
let predictionJournal = { predictions: [], updatedAt: null };
try {
  if (fs.existsSync(PREDICTION_FILE)) {
    const saved = JSON.parse(fs.readFileSync(PREDICTION_FILE, "utf8"));
    if (saved && Array.isArray(saved.predictions)) predictionJournal = saved;
  }
} catch (error) { console.error("Prediction journal load failed:", error.message); }
function savePredictionJournal() {
  try {
    predictionJournal.updatedAt = new Date().toISOString();
    fs.mkdirSync(path.dirname(PREDICTION_FILE), { recursive: true });
    const temp = PREDICTION_FILE + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(predictionJournal, null, 2));
    fs.renameSync(temp, PREDICTION_FILE);
  } catch (error) { console.error("Prediction journal save failed:", error.message); }
}
function predictionStats() {
  const resolved = predictionJournal.predictions.filter(p => p.result === "yes" || p.result === "no");
  const correct = resolved.filter(p => p.side === p.result).length;
  const brier = resolved.length ? resolved.reduce((sum, p) => {
    const prob = Math.max(0, Math.min(1, Number(p.yesProbability) / 100));
    return sum + Math.pow(prob - (p.result === "yes" ? 1 : 0), 2);
  }, 0) / resolved.length : null;
  // Confidence tiers are scored against official settlement, not assumed to be true probabilities.
  const tiers = [
    { label: "50–59%", min: 50, max: 60 },
    { label: "60–69%", min: 60, max: 70 },
    { label: "70–79%", min: 70, max: 80 },
    { label: "80–100%", min: 80, max: 101 }
  ].map(tier => {
    const samples = resolved.filter(p => {
      const confidence = Math.max(Number(p.yesProbability), 100 - Number(p.yesProbability));
      return confidence >= tier.min && confidence < tier.max;
    });
    const wins = samples.filter(p => p.side === p.result).length;
    return { label: tier.label, samples: samples.length, accuracy: samples.length ? wins / samples.length * 100 : null };
  });
  // Only expose a conservative empirical adjustment after a meaningful sample.
  // Until then, keep the raw model unchanged; avoid "learning" from a handful of wins.
  const eligible = resolved.length >= 30;
  const adaptive = eligible ? tiers.map(t => {
    const minSamples = 20;
    return { ...t, eligible: t.samples >= minSamples,
      suggestedConfidence: t.samples >= minSamples && t.accuracy !== null
        ? Math.max(50, Math.min(85, 50 + (t.accuracy - 50) * 0.5)) : null };
  }) : tiers.map(t => ({ ...t, eligible: false, suggestedConfidence: null }));
  return { total: predictionJournal.predictions.length, resolved: resolved.length,
    pending: predictionJournal.predictions.filter(p => !p.result).length,
    correct, directionalAccuracy: resolved.length ? correct / resolved.length * 100 : null,
    brierScore: brier, confidenceTiers: tiers, adaptiveCalibration: adaptive,
    adaptiveReady: eligible,
    note: "Historical outcomes can suggest conservative confidence adjustments only after 30 resolved samples overall and 20 per confidence tier. Not proof of edge; journal may be lost on Render free tier." };
}

let paperJournal = { trades: [], updatedAt: null };
try {
  fs.mkdirSync(path.dirname(PAPER_FILE), { recursive: true });
  if (fs.existsSync(PAPER_FILE)) {
    const saved = JSON.parse(fs.readFileSync(PAPER_FILE, "utf8"));
    if (saved && Array.isArray(saved.trades)) paperJournal = saved;
  }
} catch (error) {
  console.error("Paper journal load failed:", error.message);
}
function savePaperJournal() {
  try {
    paperJournal.updatedAt = new Date().toISOString();
    fs.mkdirSync(path.dirname(PAPER_FILE), { recursive: true });
    const temp = PAPER_FILE + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(paperJournal, null, 2));
    fs.renameSync(temp, PAPER_FILE);
  } catch (error) {
    console.error("Paper journal save failed:", error.message);
  }
}
function paperStats() {
  // Headline performance excludes calibration and modeled/synthetic fills.
  // Those records remain in the journal for auditability.
  const allClosed = paperJournal.trades.filter(t => t.status === "settled" || t.status === "closed");
  const excludedFromPerformance = allClosed.filter(t => t.calibrationMode || t.modeledFill).length;
  const closed = allClosed.filter(t => !t.calibrationMode && !t.modeledFill);
  const wins = closed.filter(t => t.pnl > 0).length;
  const losses = closed.filter(t => t.pnl < 0).length;
  const pnl = closed.reduce((sum, t) => sum + Number(t.pnl || 0), 0);
  const strategyBreakdown = ["conservative","balanced","aggressive"].map(id => { const rows=closed.filter(t=>t.strategyId===id); const wins=rows.filter(t=>t.pnl>0).length; return { id, trades:paperJournal.trades.filter(t=>t.strategyId===id).length, completed:rows.length, settled:rows.filter(t=>t.status==="settled").length, closedEarly:rows.filter(t=>t.status==="closed").length, wins, losses:rows.filter(t=>t.pnl<0).length, winRate:rows.length?wins/rows.length*100:null, netPnl:Number(rows.reduce((sum,t)=>sum+Number(t.pnl||0),0).toFixed(4)) }; });
  let equity=0, peak=0, maxDrawdown=0;
  const chronological = [...closed].sort((a,b) => {
    const atA = Date.parse(a.settledAt || a.exitAt || a.enteredAt || "");
    const atB = Date.parse(b.settledAt || b.exitAt || b.enteredAt || "");
    return (Number.isFinite(atA) ? atA : 0) - (Number.isFinite(atB) ? atB : 0);
  });
  for (const t of chronological) {
    equity += Number(t.pnl || 0);
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }
  const daily = {};
  for (const trade of closed) {
    const day = (trade.settledAt || trade.exitAt || trade.enteredAt || "").slice(0, 10);
    if (!day) continue;
    if (!daily[day]) daily[day] = { date: day, wins: 0, losses: 0, pnl: 0 };
    if (trade.pnl > 0) daily[day].wins++;
    else if (trade.pnl < 0) daily[day].losses++;
    daily[day].pnl += Number(trade.pnl || 0);
  }
  const outcomeRows = closed.filter(t => Number.isFinite(Number(t.oneMinChangePct)) && t.pnl !== null && t.pnl !== undefined);
  const signalOutcome = ["weak","medium","strong"].map(bucket => {
    const rows = outcomeRows.filter(t => {
      const magnitude = Math.abs(Number(t.oneMinChangePct));
      return bucket === "weak" ? magnitude < 0.005 : bucket === "medium" ? magnitude >= 0.005 && magnitude < 0.02 : magnitude >= 0.02;
    });
    const wins = rows.filter(t => Number(t.pnl) > 0).length;
    return { bucket, sample: rows.length, wins, winRate: rows.length ? Number((wins / rows.length * 100).toFixed(1)) : null,
      netPnl: Number(rows.reduce((sum,t) => sum + Number(t.pnl || 0),0).toFixed(4)),
      avgPnl: rows.length ? Number((rows.reduce((sum,t) => sum + Number(t.pnl || 0),0) / rows.length).toFixed(4)) : null };
  });
  return {
    strategy: "3-profile-momentum-v2", mode: "paper-only",
    total: paperJournal.trades.length,
    pending: paperJournal.trades.filter(t => t.status === "pending").length,
    settled: closed.filter(t => t.status === "settled").length,
    closedEarly: closed.filter(t => t.status === "closed").length,
    excludedFromPerformance, performanceSample: closed.length, wins, losses,
    winRate: closed.length ? wins / closed.length * 100 : null,
    grossPnl: Number(pnl.toFixed(4)),
    feeNote: "Net simulated P/L includes modeled 1¢ slippage and 2¢ fee per contract; market impact not modeled.",
    updatedAt: paperJournal.updatedAt, strategyBreakdown, maxDrawdown:Number(maxDrawdown.toFixed(4)),
    daily: Object.values(daily).sort((a, b) => a.date.localeCompare(b.date)).slice(-14)
  };
}
// SELF-LEARNING PAPER STRATEGY: update only from officially settled, non-calibration outcomes.
// Bayesian shrinkage + recent sample; minimum sample prevents one lucky/unlucky trade steering the bot.
function adaptiveLearning() {
  const profiles = ["conservative", "balanced", "aggressive"];
  const report = {};
  for (const id of profiles) {
    const rows = paperJournal.trades.filter(t => t.strategyId === id &&
      (t.status === "settled" || t.status === "closed") &&
      !t.calibrationMode && !t.modeledFill && t.pnl !== null && t.pnl !== undefined && Number.isFinite(Number(t.pnl)))
      .sort((a,b) => Date.parse(a.settledAt || a.exitAt || a.enteredAt) - Date.parse(b.settledAt || b.exitAt || b.enteredAt))
      .slice(-40);
    // Learn from realized net profitability, including early exits, rather than
    // counting every winning direction as a win regardless of entry price.
    const wins = rows.filter(t => Number(t.pnl) > 0).length;
    const posteriorWinRate = (wins + 5) / (rows.length + 10);
    const ready = rows.length >= 12;
    // Poor evidence tightens required momentum; good evidence may loosen it modestly.
    // Hard bounds keep adaptation from changing the strategy into a reckless one.
    const multiplier = !ready ? 1 : Math.max(0.80, Math.min(1.25,
      1 + (0.52 - posteriorWinRate) * 1.8));
    report[id] = { settledSample: rows.length, wins, losses: rows.length - wins,
      posteriorWinRate: Number((posteriorWinRate * 100).toFixed(1)),
      learningActive: ready, thresholdMultiplier: Number(multiplier.toFixed(3)),
      state: !ready ? "collecting outcomes" : multiplier > 1.05 ? "tightening after weak results" :
        multiplier < 0.95 ? "carefully loosening after positive results" : "near baseline" };
  }
  return { enabled: true, method: "settlement-feedback-v1", minimumSample: 12,
    window: "up to 40 most recent completed trades (settled or early closed) per profile", profiles: report,
    note: "Learning uses net-profitable completed trades (including early exits), excluding calibration and modeled fills. Small samples are shrunk toward 50%; thresholds are bounded ±20–25%. Paper-only; no automatic real-money orders." };
}
// AUTONOMOUS SELF-LEARNING LOOP (local outcome-based model; no Groq/API calls).
// Runs inside the existing service process, refreshes the adaptive profile model on a timer,
// and makes the latest bounded model available to entry evaluation + dashboard diagnostics.
const SELF_LEARNING_INTERVAL_MS = 60000;
const selfLearningState = {
  status: "starting",
  startedAt: new Date().toISOString(),
  lastRunAt: null,
  lastTradeCount: 0,
  completedSamples: 0,
  cycles: 0,
  error: null,
  model: null
};
function runSelfLearningCycle() {
  try {
    const model = adaptiveLearning();
    const completed = paperJournal.trades.filter(t =>
      (t.status === "settled" || t.status === "closed") &&
      !t.calibrationMode && !t.modeledFill && Number.isFinite(Number(t.pnl))
    ).length;
    selfLearningState.model = model;
    selfLearningState.lastRunAt = new Date().toISOString();
    selfLearningState.lastTradeCount = paperJournal.trades.length;
    selfLearningState.completedSamples = completed;
    selfLearningState.cycles++;
    selfLearningState.status = completed < model.minimumSample
      ? "learning from paper outcomes; sample still small"
      : "adaptive model refreshed from completed paper outcomes";
    selfLearningState.error = null;
    if (completed !== selfLearningState.lastLoggedCompleted) {
      console.log("SELF-LEARNING CYCLE:", JSON.stringify({
        completedSamples: completed, cycles: selfLearningState.cycles,
        profiles: model.profiles, paperOnly: true
      }));
      selfLearningState.lastLoggedCompleted = completed;
    }
  } catch (error) {
    selfLearningState.status = "cycle failed";
    selfLearningState.error = String(error.message || error).slice(0, 240);
    console.error("SELF-LEARNING CYCLE FAILED:", selfLearningState.error);
  }
}
// PAPER POSITION EXIT MANAGER: uses current trusted Kalshi-derived bid, never sends live orders.
function managePaperExits() {
  // Only simulate exits against a synchronized, trusted Kalshi bid; never send live orders.
  if (orderbookNeedsSnapshot || latest.errors.includes("Order book crossed or out of sync")) return;
  const now = Date.now();
  for (const trade of paperJournal.trades.filter(t => t.status === "pending")) {
    const bid = Number(trade.side === "yes" ? latest.yesBid : latest.noBid);
    if (!Number.isFinite(bid) || bid <= 0 || bid >= 1) continue;
    const secondsLeft = Number.isFinite(Date.parse(latest.marketCloseTime))
      ? (Date.parse(latest.marketCloseTime) - now) / 1000 : NaN;
    if (!Number.isFinite(secondsLeft) || secondsLeft <= 30) continue;
    const entry = Number(trade.entryPrice);
    if (!Number.isFinite(entry) || entry <= 0) continue;
    trade.peakBid = Math.max(Number(trade.peakBid || trade.quotedAsk || entry), bid);
    // Simple, auditable contract-price exits: +18¢ take profit, -12¢ stop,
    // and an 8¢ trailing giveback after the position first reaches +15¢.
    const reason = bid >= entry + 0.18 ? "take-profit-18c" :
      bid <= entry - 0.12 ? "protective-stop-12c" :
      trade.peakBid >= entry + 0.15 && bid <= trade.peakBid - 0.08 ? "trailing-stop-8c" : null;
    if (!reason) continue;
    const exitSlippage = 0.011, exitFee = 0.02;
    const exitPrice = Math.max(0.01, bid - exitSlippage);
    trade.status = "closed";
    trade.exitAt = new Date().toISOString();
    trade.exitBid = Number(bid.toFixed(4));
    trade.exitPrice = Number(exitPrice.toFixed(4));
    trade.exitSlippage = exitSlippage;
    trade.exitFee = exitFee;
    trade.exitReason = reason;
    trade.grossPnl = Number((exitPrice - entry).toFixed(4));
    trade.pnl = Number((trade.grossPnl - Number(trade.fee || 0) - exitFee).toFixed(4));
    trade.lifecycle = [...(trade.lifecycle || []), { stage:"exit", at:trade.exitAt,
      detail:"Paper close at live bid minus 1.1¢ slippage and 2¢ exit fee · " + reason }];
    console.log("PAPER EXIT:", JSON.stringify({ ticker:trade.ticker, strategyId:trade.strategyId,
      side:trade.side, bid, peakBid:trade.peakBid, exitPrice, reason, pnl:trade.pnl }));
    savePaperJournal();
  }
}
function evaluatePaperEntry() {
  managePaperExits();
  const price = Number(latest.cfPrice), strike = Number(latest.strike), time = Number(latest.cfTimestamp);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(strike) || strike <= 0 || !Number.isFinite(time) || !latest.marketTicker) {
    const missing = !Number.isFinite(price) || price <= 0 ? "missing-or-invalid-index-price" :
      !Number.isFinite(strike) || strike <= 0 ? "missing-or-invalid-strike" :
      !Number.isFinite(time) ? "missing-index-timestamp" : "missing-market-ticker";
    paperStatus.lastSignal = "Waiting for valid market inputs · " + missing;
    paperStatus.lastReasonCode = missing;
    paperStatus.lastReasonAt = Date.now();
    console.log("PAPER WAIT:", missing, JSON.stringify({ price, strike, time, ticker: latest.marketTicker }));
    return;
  }
  const last = paperHistory[paperHistory.length - 1];
  if (!last || time > last.time) paperHistory.push({ time, price });
  while (paperHistory.length && time - paperHistory[0].time > 600000) paperHistory.shift();
  saveXrpHistory();
  const ticker = latest.marketTicker;
  const reason = (code, detail = "") => {
    const now = Date.now();
    if (!paperStatus.lastReasonAt || now - paperStatus.lastReasonAt > 30000 || paperStatus.lastReasonCode !== code) {
      console.log("PAPER WAIT:", code, detail); paperStatus.lastReasonAt = now; paperStatus.lastReasonCode = code;
    }
  };
  const baseline = seconds => {
    const point = [...paperHistory].reverse().find(p => p.time <= time - seconds * 1000);
    return point ? (price / point.price - 1) * 100 : null;
  };
  const oneMin = baseline(60), threeMin = baseline(180);
  paperStatus.lastSignal = "Research strategies evaluating live 1m tick signal";
  // Entry window: allow the 1-minute signal from market minute 1 through
  // minute 13 of a 15-minute contract (2 minutes remaining at cutoff).
  // This intentionally does not require a 3-minute baseline; keep that value
  // as optional audit telemetry when available, not as a startup blocker.
  if (oneMin === null) {
    paperStatus.lastSignal = "Warming up 1m history";
    reason("warming-history", "waiting for 60 seconds of timestamped XRP ticks"); return;
  }
  const closeAt = latest.marketCloseTime ? Date.parse(latest.marketCloseTime) : NaN;
  const remaining = Number.isFinite(closeAt) ? (closeAt - Date.now()) / 1000 : NaN;
  if (!Number.isFinite(remaining) || remaining < 120 || remaining > 840) {
    paperStatus.lastSignal = "Outside 1m entry window · trade allowed from minute 1 through minute 13";
    reason("time-window", "seconds left=" + Math.round(remaining) + "; allowed 120-840"); return;
  }
  const bookTrusted = !orderbookNeedsSnapshot && !latest.errors.includes("Order book crossed or out of sync");
  // Calibration/synthetic entries are disabled while we collect a clean sample.
  const calibrationMode = false;
  const profiles = [
    { id:"conservative", label:"Conservative", one:0.0108, three:0.0225, gap:0.000072, maxSpread:0.088 },
    { id:"balanced", label:"Balanced", one:0.0030, three:0.0060, gap:0.000025, maxSpread:0.180 },
    { id:"aggressive", label:"Aggressive", one:0.0008, three:0.0015, gap:0.000008, maxSpread:0.250 }
  ];
  const learning = selfLearningState.model || adaptiveLearning();
  for (const profile of profiles) { const m = learning.profiles[profile.id].thresholdMultiplier; profile.one *= m; profile.three *= m; }
  let entered = 0, evaluated = 0;
  for (const profile of profiles) {
    const already = paperJournal.trades.some(t => t.ticker === ticker && t.strategyId === profile.id);
    if (already) continue;
    evaluated++;
    let side = null;
    const strikeGap = Math.abs(price - strike) / strike;
    if (price > strike && oneMin >= profile.one && strikeGap >= profile.gap) side = "yes";
    if (price < strike && oneMin <= -profile.one && strikeGap >= profile.gap) side = "no";
    // No fallback direction: entries require the configured momentum conditions.
    if (!side) continue;
    const liveAsk = side === "yes" ? Number(latest.yesAsk) : Number(latest.noAsk);
    const liveBid = side === "yes" ? Number(latest.yesBid) : Number(latest.noBid);
    const quoteValid = Number.isFinite(liveAsk) && Number.isFinite(liveBid) &&
      liveAsk > 0.01 && liveAsk < 0.99 && liveBid > 0 && liveBid < liveAsk &&
      liveAsk - liveBid <= profile.maxSpread;
    // Only trusted, valid live-derived quotes may create simulated fills.
    if (!bookTrusted || !quoteValid) continue;
    const modeledFill = false;
    const slippage = 0.011, fee = 0.02;
    const quotedEntry = liveAsk;
    const entryPrice = quotedEntry + slippage;
    const allInEntryCost = entryPrice + fee;
    // A YES/NO contract pays at most $1. Reject fills that consume the full payout.
    if (allInEntryCost >= 1) {
      reason("entry-cost-at-or-above-payout", "ask + slippage + fee=" + allInEntryCost.toFixed(4));
      continue;
    }
    const trade = {
      id:ticker + ":" + profile.id + ":" + Date.now(), ticker, side, contracts:1,
      strategyId:profile.id, strategy:profile.label + " · 1m momentum-v3",
      entryPrice:Number(entryPrice.toFixed(4)), quotedAsk:Number(quotedEntry.toFixed(4)), riskAdjustmentPct:10, calibrationMode, modeledFill,
      slippage, fee, enteredAt:new Date().toISOString(), benchmarkAtEntry:price, strike,
      fillSource:modeledFill ? "calibration-synthetic-50c+slippage" : "kalshi-derived-ask+1c-slippage", bookTrustedAtEntry:bookTrusted,
      oneMinChangePct:Number(oneMin.toFixed(5)), threeMinChangePct:threeMin === null ? null : Number(threeMin.toFixed(5)),
      secondsToCloseAtEntry:Math.round(remaining), status:"pending", pnl:null, grossPnl:null, result:null,
      lifecycle:[{stage:"signal",at:new Date().toISOString(),detail:side.toUpperCase()+" · "+profile.label+" · 1m signal"},
        {stage:"entry",at:new Date().toISOString(),detail:modeledFill ? "Calibration-mode synthetic 50¢ fill + 1.1¢ slippage; fee 2¢ (not live quote)" : "Simulated ask fill + 1.1¢ slippage; fee 2¢"}]
    };
    paperJournal.trades.push(trade); paperJournal.trades = paperJournal.trades.slice(-5000);
    savePaperJournal(); paperStatus.entries++; paperStatus.lastEntryAt=trade.enteredAt; entered++;
    console.log("PAPER ENTRY:",JSON.stringify(trade));
  }
  paperStatus.lastSignal = entered ? "Paper entries: "+entered+" strategy profile(s)"+(calibrationMode ? " · temporary calibration mode" : " · normal filters") :
    "No valid entry · "+(bookTrusted ? "strategy conditions or spread filters not met" : "book untrusted");
  if (!entered) reason(bookTrusted ? "no-edge" : "untrusted-book", "profile candidates="+evaluated+"; filters deliberately prevent weak or unrealistic fills");
}
async function settlePaperTrades() {
  const pending = paperJournal.trades.filter(t => t.status === "pending");
  for (const trade of pending) {
    try {
      const response = await fetch(REST_BASE + "/markets/" + encodeURIComponent(trade.ticker));
      if (!response.ok) continue;
      const body = await response.json();
      const market = body.market || body;
      const result = String(market.result || "").toLowerCase();
      if (!["finalized", "settled"].includes(String(market.status || "").toLowerCase()) ||
          (result !== "yes" && result !== "no")) continue;
      const won = trade.side === result;
      trade.result = result;
      trade.status = "settled";
      trade.settledAt = new Date().toISOString();
      trade.grossPnl = Number((won ? 1 - trade.entryPrice : -trade.entryPrice).toFixed(4));
      trade.pnl = Number((trade.grossPnl - Number(trade.fee || 0)).toFixed(4));
      trade.lifecycle = [...(trade.lifecycle || []), { stage:"settlement", at:trade.settledAt,
        detail:"Official Kalshi result="+result+" · net simulated P/L after fee" }];
      console.log("PAPER SETTLED:", trade.ticker, trade.strategyId, trade.side, result, trade.pnl);
      savePaperJournal();
    } catch (error) { console.error("Paper settlement check failed:", error.message); }
  }
  // Resolve Groq shadow forecasts against official Kalshi settlement.
  const groqUnresolved = [...new Set(groqJournal.predictions.filter(p=>!p.result).map(p=>p.ticker))];
  for (const ticker of groqUnresolved) {
    try {
      const response=await fetch(REST_BASE+"/markets/"+encodeURIComponent(ticker));
      if (!response.ok) continue;
      const body=await response.json(), market=body.market||body;
      const result=String(market.result||"").toLowerCase();
      if (["finalized","settled"].includes(String(market.status||"").toLowerCase()) && (result==="yes"||result==="no")) {
        for (const prediction of groqJournal.predictions) if (prediction.ticker===ticker && !prediction.result) {
          prediction.result=result; prediction.resolvedAt=new Date().toISOString();
        }
        saveGroqJournal();
      }
    } catch(error) { console.error("Groq forecast settlement check failed:",ticker,error.message); }
  }
  // Resolve research-only shadow model forecasts against official Kalshi settlement.
  const shadowUnresolved = [...new Set(shadowJournal.predictions.filter(p => !p.result).map(p => p.ticker))];
  for (const ticker of shadowUnresolved) {
    try {
      const response = await fetch(REST_BASE + "/markets/" + encodeURIComponent(ticker));
      if (!response.ok) continue;
      const body = await response.json(), market = body.market || body;
      const result = String(market.result || "").toLowerCase();
      if (["finalized", "settled"].includes(String(market.status || "").toLowerCase()) && (result === "yes" || result === "no")) {
        for (const prediction of shadowJournal.predictions) {
          if (prediction.ticker === ticker && !prediction.result) { prediction.result = result; prediction.resolvedAt = new Date().toISOString(); }
        }
        saveShadowJournal();
      }
    } catch (error) { console.error("Shadow model settlement check failed:", ticker, error.message); }
  }
  // Resolve forecasts even if the paper trader did not enter that contract.
  const unresolved = [...new Set(predictionJournal.predictions.filter(p => !p.result).map(p => p.ticker))];
  for (const ticker of unresolved) {
    try {
      const response = await fetch(REST_BASE + "/markets/" + encodeURIComponent(ticker));
      if (!response.ok) continue;
      const body = await response.json(), market = body.market || body;
      const result = String(market.result || "").toLowerCase();
      if (["finalized", "settled"].includes(String(market.status || "").toLowerCase()) &&
          (result === "yes" || result === "no")) {
        for (const prediction of predictionJournal.predictions) {
          if (prediction.ticker === ticker && !prediction.result) {
            prediction.result = result;
            prediction.resolvedAt = new Date().toISOString();
          }
        }
        savePredictionJournal();
      }
    } catch (error) { console.error("Prediction settlement check failed:", ticker, error.message); }
  }
}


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
  if (now - lastSnapshotRequestAt < SNAPSHOT_MIN_INTERVAL_MS) return;
  lastSnapshotRequestAt = now;
  orderbookRecoveryStats.snapshotRequests++;
  orderbookRecoveryStats.lastSnapshotAt = new Date(now).toISOString();
  orderbookHealth.lastSnapshotRequestAt = orderbookRecoveryStats.lastSnapshotAt;
  recordOrderbookEvent("snapshot_requested", { reason: orderbookHealth.status, cooldownMs: SNAPSHOT_MIN_INTERVAL_MS });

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
    .map(Number).filter(Number.isFinite);
  const noPrices = Object.keys(orderBook.no)
    .filter(price => Number(orderBook.no[price]) > 0)
    .map(Number).filter(Number.isFinite);
  const bestYes = yesPrices.length ? Math.max(...yesPrices) : null;
  const bestNo = noPrices.length ? Math.max(...noPrices) : null;

  // Display raw derived quotes for diagnosis, but never use a crossed or
  // incomplete book as an entry price.
  latest.yesBid = bestYes;
  latest.noBid = bestNo;
  latest.yesAsk = bestNo === null ? null : 1 - bestNo;
  latest.noAsk = bestYes === null ? null : 1 - bestYes;

  const assessment = inspectBinaryBook(bestYes, bestNo);
  const now = Date.now();
  orderbookHealth.combinedBid = assessment.combinedBid;
  orderbookHealth.excess = assessment.excess;

  if (assessment.status === "crossed_minor" || assessment.status === "crossed_severe") {
    if (crossedBookSince === null) crossedBookSince = now;
    const duration = now - crossedBookSince;
    orderbookHealth.status = duration < 750 ? "crossed_recovering" : assessment.status;
    orderbookHealth.crossDurationMs = duration;
    orderbookHealth.note = duration < 750
      ? "Brief cross detected; waiting for the next ordered update before requesting a resnapshot."
      : "Cross persisted; paper entries blocked and a fresh snapshot requested.";
    orderbookNeedsSnapshot = true;
    if (!activeCrossRecorded) {
      activeCrossRecorded = true;
      orderbookRecoveryStats.crossEvents++;
      orderbookRecoveryStats.lastCrossAt = new Date(now).toISOString();
      recordOrderbookEvent("cross_detected", { severity: assessment.status, yesBid: bestYes, noBid: bestNo, combinedBid: assessment.combinedBid, excess: assessment.excess });
    }
    const warning = "Order book crossed or out of sync";
    if (!latest.errors.includes(warning)) latest.errors = [warning, ...latest.errors].slice(0, 4);
    // Give a single transient update 750ms to self-correct. Persistent crosses
    // trigger a rate-limited snapshot request. The trade gate stays closed throughout.
    if (duration < 750 && !crossRecoveryTimer) {
      const observedSince = crossedBookSince;
      crossRecoveryTimer = setTimeout(() => {
        crossRecoveryTimer = null;
        if (crossedBookSince === observedSince && orderbookNeedsSnapshot) {
          orderbookHealth.status = "crossed_persistent";
          orderbookRecoveryStats.persistentEvents++;
          recordOrderbookEvent("cross_persisted", { durationMs: Date.now() - observedSince, combinedBid: orderbookHealth.combinedBid, excess: orderbookHealth.excess });
          orderbookHealth.note = "Cross did not self-correct within 750ms; requesting a rate-limited fresh snapshot.";
          requestOrderbookSnapshot();
          broadcast();
        }
      }, 800);
    }
    if (duration >= 750) {
      requestOrderbookSnapshot();
      console.log("ORDERBOOK CROSS:", JSON.stringify({
        status: assessment.status, yesBid: bestYes, noBid: bestNo,
        combinedBid: assessment.combinedBid, excess: assessment.excess,
        durationMs: duration, action: "entries blocked; snapshot requested"
      }));
    }
  } else if (assessment.status === "clean") {
    if (activeCrossRecorded && crossedBookSince !== null) {
      const recoveredMs = now - crossedBookSince;
      orderbookRecoveryStats.recoveredEvents++;
      orderbookRecoveryStats.lastRecoveryMs = recoveredMs;
      orderbookRecoveryStats.maxRecoveryMs = Math.max(orderbookRecoveryStats.maxRecoveryMs, recoveredMs);
      recordOrderbookEvent("cross_recovered", { recoveryMs: recoveredMs, yesBid: bestYes, noBid: bestNo, combinedBid: assessment.combinedBid });
      activeCrossRecorded = false;
    }
    crossedBookSince = null;
    if (crossRecoveryTimer) { clearTimeout(crossRecoveryTimer); crossRecoveryTimer = null; }
    orderbookHealth.status = "trusted";
    orderbookHealth.crossDurationMs = 0;
    orderbookHealth.lastTrustedAt = new Date(now).toISOString();
    orderbookHealth.note = "Current sequence is consistent and binary quotes are not crossed.";
    lastTrustedBookAt = now;
    lastTrustedBookQuotes = { yesBid: bestYes, noBid: bestNo, yesAsk: 1 - bestNo, noAsk: 1 - bestYes };
    orderbookHealth.lastTrustedAt = new Date(now).toISOString();
    clearError("Order book crossed or out of sync");
    orderbookNeedsSnapshot = false;
  } else {
    orderbookHealth.status = "incomplete";
    orderbookHealth.crossDurationMs = 0;
    orderbookHealth.note = "Both sides need valid positive depth before paper entries can be considered.";
    orderbookNeedsSnapshot = true;
  }

  orderbookHealth.lastTrustedAt = lastTrustedBookAt ? new Date(lastTrustedBookAt).toISOString() : null;
  orderbookHealth.lastTrustedQuotes = lastTrustedBookQuotes;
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
      const strikeResolution = resolveMarketStrike(market);
      latest.strike = strikeResolution.strike;
      latest.strikeSource = strikeResolution.source;
      latest.strikeReason = strikeResolution.reason;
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
    const strikeResolution = resolveMarketStrike(market);

    latest.strike = strikeResolution.strike;

    latest.strikeSource = strikeResolution.source;

    latest.strikeReason = strikeResolution.reason;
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

        const strikeResolution = resolveMarketStrike(market);


        latest.strike = strikeResolution.strike;


        latest.strikeSource = strikeResolution.source;


        latest.strikeReason = strikeResolution.reason;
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

          if (message.msg.channel === "ticker") { tickerSid = message.msg.sid; console.log("TICKER SID:", tickerSid); }
          if (message.msg.channel === "cfbenchmarks_value_5hz") { cf5hzSid = message.msg.sid; console.log("CF 5HZ SUBSCRIBED:", cf5hzSid, "requested XRPUSD_RTI; requesting indexlist"); ws.send(JSON.stringify({ id: subId++, cmd: "update_subscription", params: { sid: cf5hzSid, action: "indexlist" } })); }
          if (message.msg.channel === "cfbenchmarks_value") { cf1hzSid = message.msg.sid; console.log("CF 1HZ SUBSCRIBED:", cf1hzSid, "requested XRPUSD_RTI; requesting indexlist"); ws.send(JSON.stringify({ id: subId++, cmd: "update_subscription", params: { sid: cf1hzSid, action: "indexlist" } })); }
        }

        if (message.type === "cfbenchmarks_value_5hz_indexlist" || message.type === "cfbenchmarks_value_indexlist") console.log("CF INDEXLIST RESPONSE:", JSON.stringify({ type: message.type, sid: message.sid, indexIds: data.index_ids || data.indexIds || null }));

        if (message.type === "subscribed" && message.msg && (message.msg.channel === "cfbenchmarks_value_5hz" || message.msg.channel === "cfbenchmarks_value")) console.log("CF SUBSCRIPTION ACK:", JSON.stringify({ channel: message.msg.channel, sid: message.msg.sid, indexIds: message.msg.index_ids || message.msg.indexIds || null }));

        // WEBSOCKET ERRORS

        if (message.type === "error") {
          setError(
            "Kalshi WebSocket error: " +
            JSON.stringify(data)
          );
        }


        // XRP CF BENCHMARKS PRICE — record every payload and explain rejected ticks.
        if (
          message.type === "cfbenchmarks_value" ||
          message.type === "cfbenchmarks_value_5hz"
        ) {
          let cf = data;
          try {
            if (typeof data.data === "string") cf = JSON.parse(data.data);
            else if (data.data && typeof data.data === "object") cf = data.data;
          } catch (parseError) {
            indexDiagnostics.lastIndexMessageAt = new Date().toISOString();
            indexDiagnostics.lastRejectedIndexReason = "nested-data-json-parse-failed";
            console.warn("CF INDEX REJECT:", indexDiagnostics.lastRejectedIndexReason);
            broadcast();
            return;
          }
          const indexId = data.index_id || data.indexId || cf.index_id || cf.indexId || cf.id || cf.index;
          const value = data.value_usd ?? data.value ?? data.index_value ?? data.price ??
            data.cfbenchmarks_value ?? cf.value_usd ?? cf.value ?? cf.index_value ??
            cf.price ?? cf.cfbenchmarks_value ?? cf.data?.value ?? cf.data?.price;
          const rawTimestamp = data.source_ts_ms ?? data.timestamp_ms ?? data.ts_ms ??
            data.timestamp ?? data.received_at ?? cf.source_ts_ms ?? cf.timestamp_ms ??
            cf.ts_ms ?? cf.time ?? cf.timestamp;
          let sourceTimestamp = typeof rawTimestamp === "string" &&
            !/^\d+(\.\d+)?$/.test(rawTimestamp) ? Date.parse(rawTimestamp) : Number(rawTimestamp);
          if (Number.isFinite(sourceTimestamp) && sourceTimestamp > 0 && sourceTimestamp < 1e12) sourceTimestamp *= 1000;

          indexDiagnostics.lastIndexMessageAt = new Date().toISOString();
          indexDiagnostics.lastRawIndexId = indexId ?? null;
          indexDiagnostics.lastRawIndexValue = value ?? null;
          indexDiagnostics.lastRawTimestamp = rawTimestamp ?? null;
          indexDiagnostics.lastRawPayloadKeys = Object.keys(cf || {}).slice(0, 30);
          if (indexDiagnostics.validIndexTickCount === 0) console.log("CF INDEX RAW:", JSON.stringify({ type: message.type, sid: message.sid, seq: message.seq, payloadKeys: Object.keys(data || {}).slice(0, 30), indexId, value, rawTimestamp }));
          let reject = null;
          if (indexId && indexId !== "XRPUSD_RTI") reject = "unexpected-index-id";
          else if (!Number.isFinite(Number(value)) || Number(value) <= 0) reject = "missing-or-invalid-price-field";
          else if (!Number.isFinite(sourceTimestamp) || sourceTimestamp <= 0) reject = "invalid-feed-timestamp";
          else if (sourceTimestamp < Date.now() - 120000) reject = "stale-feed-timestamp";
          else if (sourceTimestamp > Date.now() + 30000) reject = "future-feed-timestamp";
          else if (sourceTimestamp < Number(latest.cfTimestamp || 0)) reject = "older-tick-would-overwrite-newer";
          if (reject) {
            indexDiagnostics.lastRejectedIndexReason = reject;
            if (indexDiagnostics.validIndexTickCount === 0 || reject !== "older-tick-would-overwrite-newer") {
              console.warn("CF INDEX REJECT:", reject, JSON.stringify({
                indexId, value, rawTimestamp, keys: indexDiagnostics.lastRawPayloadKeys
              }));
            }
          } else {
            indexDiagnostics.lastRejectedIndexReason = null;
            indexDiagnostics.validIndexTickCount++;
            indexDiagnostics.lastValidIndexAt = new Date().toISOString();
            indexDiagnostics.lastValidIndexPrice = Number(value);
            latest.cfPrice = Number(value);
            latest.cfTimestamp = sourceTimestamp;
            // Push each accepted benchmark update to connected dashboard clients.
            // Without this, /live only sends its initial snapshot and the chart
            // stays stuck at "waiting for ticks" despite a healthy server feed.
            broadcast();
            evaluatePaperEntry();
          evaluateShadowModels();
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
              orderbookRecoveryStats.snapshotsReceived++;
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

              const previousSeq = lastOrderbookSeq;
              lastOrderbookSeq = message.seq;
              orderbookNeedsSnapshot = true;
              orderbookRecoveryStats.sequenceGaps++;
              orderbookRecoveryStats.lastSequenceGapAt = new Date().toISOString();
              recordOrderbookEvent("sequence_gap", { previousSeq, receivedSeq: message.seq, expectedSeq });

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



// GROQ AUTONOMOUS HEAD OF PAPER TRADING (simulation only; never sends live orders).
const GROQ_MODEL = "openai/gpt-oss-120b";
const GROQ_INTERVAL_MS = 30000;
const GROQ_MAX_CALLS_PER_UTC_DAY = 90;
const GROQ_MIN_CONFIDENCE = 68;
const GROQ_FILE = path.join(__dirname, "data", "groq-forecasts.json");
let groqJournal = { predictions: [], calls: [] };
try {
  if (fs.existsSync(GROQ_FILE)) {
    const saved = JSON.parse(fs.readFileSync(GROQ_FILE, "utf8"));
    if (saved && Array.isArray(saved.predictions)) groqJournal = { predictions:saved.predictions, calls:Array.isArray(saved.calls)?saved.calls:[] };
  }
} catch (error) { console.error("Groq journal load failed:", error.message); }
function saveGroqJournal() {
  try {
    fs.mkdirSync(path.dirname(GROQ_FILE), { recursive:true });
    groqJournal.predictions = groqJournal.predictions.slice(-3000);
    groqJournal.calls = groqJournal.calls.filter(x => x.day >= new Date(Date.now()-3*86400000).toISOString().slice(0,10)).slice(-500);
    const tmp = GROQ_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(groqJournal, null, 2));
    fs.renameSync(tmp, GROQ_FILE);
  } catch (error) { console.error("Groq journal save failed:", error.message); }
}
let groqStatus = { status:"Waiting for GROQ_API_KEY", lastAttemptAt:null, lastSuccessAt:null, lastError:null, model:GROQ_MODEL };
let groqBusy = false, groqLastAttemptAt = 0, groqBackoffUntil = 0;
function groqStats() {
  const resolved = groqJournal.predictions.filter(p => p.result === "yes" || p.result === "no");
  const directional = resolved.filter(p => p.direction === "YES" || p.direction === "NO");
  const correct = directional.filter(p => p.direction.toLowerCase() === p.result).length;
  const brier = resolved.length ? resolved.reduce((sum,p) => sum + Math.pow(Number(p.yesProbability)/100 - (p.result === "yes" ? 1 : 0),2),0)/resolved.length : null;
  return { model:GROQ_MODEL, total:groqJournal.predictions.length, resolved:resolved.length,
    pending:groqJournal.predictions.filter(p => !p.result).length, correct,
    accuracy:directional.length ? correct/directional.length*100 : null, directionalCount:directional.length, brierScore:brier,
    callsToday:groqJournal.calls.filter(x => x.day === new Date().toISOString().slice(0,10)).length,
    dailyCallCap:GROQ_MAX_CALLS_PER_UTC_DAY, minConfidence:GROQ_MIN_CONFIDENCE,
    note:"Groq autonomous paper trader; one simulated contract maximum per market. No live orders. Small samples are not evidence of a durable edge." };
}
app.get("/api/groq-status", (req,res) => {
  res.set("Cache-Control","no-store");
  const latestForecast = groqJournal.predictions[groqJournal.predictions.length-1] || null;
  res.json({ ...groqStatus, configured:!!process.env.GROQ_API_KEY, latestForecast });
});

app.get("/api/groq-stats", (req,res) => { res.set("Cache-Control","no-store"); res.json(groqStats()); });

function parseGroqDecision(content) {
  if (typeof content !== "string" || !content.trim()) throw new Error("Groq returned an empty response");
  const cleaned = content.replace(/\`\`\`(?:json)?/gi, "").trim();
  let parsed;
  try { parsed = JSON.parse(cleaned); }
  catch {
    const start = cleaned.indexOf("{"), end = cleaned.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("Groq response did not contain a JSON object");
    try { parsed = JSON.parse(cleaned.slice(start, end + 1)); }
    catch { throw new Error("Groq returned malformed JSON"); }
  }
  const probability = Number(parsed.yesProbability);
  const confidence = Number(parsed.confidence);
  const direction = String(parsed.direction || "").toUpperCase();
  if (!Number.isFinite(probability) || probability < 0 || probability > 100 ||
      !Number.isFinite(confidence) || confidence < 0 || confidence > 100 ||
      !["YES", "NO", "NEUTRAL"].includes(direction)) {
    throw new Error("Groq JSON missing valid yesProbability, confidence, or direction");
  }
  return { ...parsed, yesProbability: probability, confidence, direction };
}

async function runGroqPaperDecision() {
  if (!process.env.GROQ_API_KEY) { groqStatus.status="Waiting for GROQ_API_KEY"; return; }
  if (groqBusy || Date.now()-groqLastAttemptAt < GROQ_INTERVAL_MS || Date.now() < groqBackoffUntil) return;
  const ticker=latest.marketTicker, price=Number(latest.cfPrice), strike=Number(latest.strike), tickAt=Number(latest.cfTimestamp);
  if (!ticker || !Number.isFinite(price) || price<=0 || !Number.isFinite(strike) || strike<=0 ||
      !Number.isFinite(tickAt) || Date.now()-tickAt>15000 || paperHistory.length<20) return;
  // Re-evaluate the same active contract as the live chart evolves; forecasts are versioned snapshots.
  // Paper entry remains capped at one contract per market below.
  const day=new Date().toISOString().slice(0,10);
  if (groqJournal.calls.filter(x=>x.day===day).length>=GROQ_MAX_CALLS_PER_UTC_DAY) {
    groqStatus.status="Daily free-tier safety cap reached"; return;
  }
  const bookTrusted=!orderbookNeedsSnapshot && !(latest.errors||[]).includes("Order book crossed or out of sync");
  // Forecasting can use live XRP price and official strike without a trusted book.
  // Keep the separate paper-entry gate strict: no simulated fill without trusted quotes.
  const closeAt=Date.parse(latest.marketCloseTime), secondsToClose=Number.isFinite(closeAt)?(closeAt-Date.now())/1000:null;
  const previousDecision=[...groqJournal.predictions].reverse().find(p=>p.ticker===ticker);
  const chartTicks=paperHistory.filter(p=>p.time>=Date.now()-60000).slice(-360);
  const firstChartPrice=chartTicks[0]?.price, lastChartPrice=chartTicks[chartTicks.length-1]?.price;
  const chartMovePct=firstChartPrice>0&&lastChartPrice>0?(lastChartPrice/firstChartPrice-1)*100:null;
  const recent30=chartTicks.filter(p=>p.time>=Date.now()-30000);
  const move30Pct=recent30.length>1?(recent30[recent30.length-1].price/recent30[0].price-1)*100:null;
  const snapshot={ticker,xrpIndexPrice:price,strike,secondsToClose,
    chartMovement:{windowSeconds:60,move60sPct:chartMovePct,move30sPct:move30Pct,
      previousGroqDecision:previousDecision?{direction:previousDecision.direction,yesProbability:previousDecision.yesProbability,confidence:previousDecision.confidence,price:previousDecision.xrpPrice}:null,
      priceChangeSincePreviousDecisionPct:previousDecision&&previousDecision.xrpPrice>0?(price/previousDecision.xrpPrice-1)*100:null},
    orderbook:bookTrusted?{yesBid:latest.yesBid,yesAsk:latest.yesAsk,noBid:latest.noBid,noAsk:latest.noAsk}:null,
    orderbookTrusted:bookTrusted,
    recentTicks:chartTicks.map(p=>({time:p.time,price:p.price})),
    mainBotSignal:paperStatus.lastSignal,
    instruction:"You are the autonomous head paper trader. Decide whether XRP index settles above the strike (YES), below it (NO), or edge unclear (NEUTRAL). Use only supplied data. Be conservative; do not invent missing data. Return JSON with yesProbability (0-100), direction (YES/NO/NEUTRAL), confidence (0-100 subjective), rationale (max 220 chars), dataWarning (max 140 chars). Confidence is not a calibrated probability. No guarantees."};
  groqBusy=true; groqLastAttemptAt=Date.now(); groqStatus={...groqStatus,status:"Groq analyzing live market",lastAttemptAt:new Date().toISOString(),lastError:null};
  try {
    const response=await fetch("https://api.groq.com/openai/v1/chat/completions",{
      method:"POST",headers:{"Authorization":"Bearer "+process.env.GROQ_API_KEY,"Content-Type":"application/json"},
      // Avoid Groq's constrained JSON mode: this model intermittently returns
      // failed_generation validation errors before a completion is produced.
      // Parse and validate the plain-text JSON ourselves instead.
      body:JSON.stringify({model:GROQ_MODEL,temperature:0.1,max_tokens:450,
        messages:[
          {role:"system",content:"You are a conservative analyst for a simulated XRP 15-minute Kalshi paper-trading research system. Return exactly one valid JSON object and nothing else. Required keys: yesProbability (number 0 to 100), direction (exactly YES, NO, or NEUTRAL), confidence (number 0 to 100), rationale (short string), dataWarning (short string). No markdown, no code fences, no extra keys. Confidence is subjective, not calibrated. Use only supplied data. Compare the latest price and 30s/60s chart movement against the previous Groq decision; update direction/probability/confidence if momentum, reversals, strike distance, or orderbook evidence changed. Avoid flip-flopping on tiny noise; explain material changes briefly. If evidence is weak, choose NEUTRAL. Never claim certainty or suggest real-money execution."},
          {role:"user",content:JSON.stringify(snapshot)}
        ]})
    });
    const data=await response.json();
    if(!response.ok) {
      const err=new Error(data.error?.message||"Groq API HTTP "+response.status); err.status=response.status; throw err;
    }
    const raw=data.choices?.[0]?.message?.content||"";
    const parsed=parseGroqDecision(raw);
    const probability=Number(parsed.yesProbability);
    if (!Number.isFinite(probability) || probability < 0 || probability > 100) throw new Error("Groq returned invalid yesProbability");

    const direction=["YES","NO","NEUTRAL"].includes(String(parsed.direction||"").toUpperCase())?String(parsed.direction).toUpperCase():(probability>=55?"YES":probability<=45?"NO":"NEUTRAL");
    const confidence=Math.max(0,Math.min(100,Number(parsed.confidence)||0));
    const clean=v=>String(v||"").replace(/[<>]/g,"").slice(0,240);
    const forecast={ticker,model:GROQ_MODEL,createdAt:new Date().toISOString(),decisionNumber:groqJournal.predictions.filter(p=>p.ticker===ticker).length+1,decisionType:previousDecision?"chart-update":"initial",xrpPrice:price,strike,
      yesProbability:Number(probability.toFixed(1)),direction,confidence,
      rationale:clean(parsed.rationale),dataWarning:clean(parsed.dataWarning),orderbookTrusted:bookTrusted,
      result:null,tradeStatus:"No paper trade opened"};
    // Strict execution gates: trusted live book, one contract, one entry per market, 68% confidence.
    if(direction!=="NEUTRAL" && confidence>=GROQ_MIN_CONFIDENCE) {
      const alreadyTraded=paperJournal.trades.some(t=>t.ticker===ticker && t.strategyId==="groq-ai");
      const side=direction.toLowerCase(), ask=Number(side==="yes"?latest.yesAsk:latest.noAsk), bid=Number(side==="yes"?latest.yesBid:latest.noBid);
      if(alreadyTraded) forecast.tradeStatus="No trade: Groq already traded this market";
      else if(!bookTrusted || !Number.isFinite(secondsToClose) || secondsToClose<90 || secondsToClose>840) forecast.tradeStatus="No trade: untrusted book or outside entry window";
      else if(!(ask>0.02 && ask<0.95 && bid>0 && bid<ask && ask-bid<=0.12)) forecast.tradeStatus="No trade: invalid quote or spread too wide";
      else {
        const slippage=0.011, fee=0.02;
        const entryPrice=ask+slippage;
        const allInEntryCost=entryPrice+fee;
        const estimatedWinProbability=side==="yes" ? probability/100 : 1-probability/100;
        if (allInEntryCost>=1) forecast.tradeStatus="No trade: modeled entry cost plus fee reaches $1 maximum payout";
        else if (estimatedWinProbability<=allInEntryCost) forecast.tradeStatus="No trade: model probability does not exceed all-in entry cost";
        else {
        const trade={id:ticker+":groq-ai:"+Date.now(),ticker,side,contracts:1,strategyId:"groq-ai",strategy:"Groq GPT-OSS 120B",
          aiConfidence:confidence,aiRationale:forecast.rationale,entryPrice:Number(entryPrice.toFixed(4)),quotedAsk:Number(ask.toFixed(4)),
          riskAdjustmentPct:10,calibrationMode:false,modeledFill:false,slippage,fee,enteredAt:forecast.createdAt,
          benchmarkAtEntry:price,strike,fillSource:"trusted-kalshi-orderbook-ask+1.1c-slippage",bookTrustedAtEntry:true,
          secondsToCloseAtEntry:Math.round(secondsToClose),status:"pending",pnl:null,grossPnl:null,result:null,
          lifecycle:[{stage:"signal",at:forecast.createdAt,detail:"Groq "+direction+" · "+confidence+"% subjective confidence"},
            {stage:"entry",at:forecast.createdAt,detail:"Paper simulated ask fill + 1.1¢ slippage and 2¢ fee"}]};
        paperJournal.trades.push(trade); paperJournal.trades=paperJournal.trades.slice(-5000); savePaperJournal();
        forecast.tradeStatus="PAPER TRADE OPENED: "+direction+" · 1 contract · "+confidence+"% confidence";
        console.log("GROQ PAPER ENTRY:",JSON.stringify({ticker,side,confidence,entryPrice,estimatedWinProbability,allInEntryCost}));
        }
      }
    } else forecast.tradeStatus=direction==="NEUTRAL"?"No trade: Groq selected NEUTRAL":"No trade: confidence below "+GROQ_MIN_CONFIDENCE+"%";
    groqJournal.predictions.push(forecast);
    groqJournal.calls.push({day,at:forecast.createdAt,ticker});
    saveGroqJournal();
    groqBackoffUntil=0;
    groqStatus={status:"Decision recorded",lastAttemptAt:forecast.createdAt,lastSuccessAt:forecast.createdAt,lastError:null,model:GROQ_MODEL,tradeStatus:forecast.tradeStatus};
    console.log("GROQ PAPER DECISION:",JSON.stringify({ticker,direction,yesProbability:forecast.yesProbability,confidence,tradeStatus:forecast.tradeStatus}));
  } catch(error) {
    const status=Number(error.status)||0;
    const delay=status===429?30*60*1000:status>=500?10*60*1000:5*60*1000;
    groqBackoffUntil=Date.now()+delay;
    groqStatus={...groqStatus,status:"Temporarily unavailable",lastError:String(error.message).slice(0,220),retryAfter:new Date(groqBackoffUntil).toISOString()};
    console.warn("GROQ PAPER TRADER:",groqStatus.lastError);
  } finally { groqBusy=false; }
}
setInterval(runGroqPaperDecision,GROQ_INTERVAL_MS);

// Combined live-feed and paper-engine diagnostics. Read-only: this endpoint never changes trade state.
app.get("/api/diagnostics", (req, res) => {
  res.set("Cache-Control", "no-store");
  const now = Date.now();
  const tickAt = Number(latest.cfTimestamp || 0);
  const tickAgeMs = tickAt > 0 ? now - tickAt : null;
  const closeAt = Date.parse(latest.marketCloseTime || "");
  const secondsToClose = Number.isFinite(closeAt) ? (closeAt - now) / 1000 : null;
  const bookTrusted = !orderbookNeedsSnapshot && !(latest.errors || []).includes("Order book crossed or out of sync");
  const quoteValues = [latest.yesBid, latest.yesAsk, latest.noBid, latest.noAsk].map(Number);
  const quotesValid = quoteValues.every(Number.isFinite) && quoteValues.every(v => v > 0 && v < 1) &&
    Number(latest.yesBid) < Number(latest.yesAsk) && Number(latest.noBid) < Number(latest.noAsk);
  const groqSuccessAt = Date.parse(groqStatus.lastSuccessAt || "");
  const groqAgeMs = Number.isFinite(groqSuccessAt) ? now - groqSuccessAt : null;
  const checks = [
    { id: "websocket", label: "Kalshi websocket", status: latest.connected ? "ok" : "warning", detail: latest.connected ? "Connected" : "Disconnected / reconnecting" },
    { id: "xrp_tick", label: "XRP benchmark freshness", status: tickAgeMs !== null && tickAgeMs >= -30000 && tickAgeMs <= 15000 ? "ok" : "warning", ageMs: tickAgeMs, detail: tickAgeMs === null ? "No valid tick received yet" : "Last valid tick " + Math.max(0, Math.round(tickAgeMs / 1000)) + "s ago" },
    { id: "strike", label: "Market strike", status: Number(latest.strike) > 0 && latest.marketTicker ? "ok" : "warning", detail: latest.marketTicker ? latest.marketTicker + " · strike " + latest.strike : "No active contract strike" },
    { id: "orderbook", label: "Orderbook integrity", status: bookTrusted && quotesValid ? "ok" : "blocked", detail: bookTrusted && quotesValid ? "Trusted synchronized quotes" : orderbookHealth.note || "Untrusted or invalid quotes" },
    { id: "paper_engine", label: "Paper engine", status: paperStatus.enabled ? "ok" : "warning", detail: paperStatus.enabled ? "Enabled · simulated only" : "Disabled" },
    { id: "groq", label: "Groq forecast", status: !process.env.GROQ_API_KEY ? "off" : groqStatus.lastError ? "warning" : groqAgeMs !== null && groqAgeMs <= 120000 ? "ok" : "waiting", ageMs: groqAgeMs, detail: !process.env.GROQ_API_KEY ? "API key not configured" : groqStatus.lastError || (groqAgeMs === null ? "Waiting for first successful forecast" : "Last success " + Math.max(0, Math.round(groqAgeMs / 1000)) + "s ago") }
  ];
  const blockers = checks.filter(x => x.status === "blocked").map(x => x.id);
  const warnings = checks.filter(x => x.status === "warning" || x.status === "waiting").map(x => x.id);
  res.json({ at: new Date(now).toISOString(), overall: blockers.length ? "blocked" : warnings.length ? "degraded" : "healthy",
    paperOnly: true, entriesAllowed: bookTrusted && quotesValid && tickAgeMs !== null && tickAgeMs <= 15000 && tickAgeMs >= -30000,
    secondsToClose, checks, blockers, warnings });
});

// DASHBOARD STATUS ENDPOINT

app.get("/api/status", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(latest);
});

// Paper-trading performance and journal endpoints.
app.get("/api/paper-status", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    ...paperStatus,
    tradesRecorded: paperJournal.trades.length,
    strategies: ["conservative","balanced","aggressive"],
    lifecycle: "signal→entry→early paper exit or official settlement",
    open: paperJournal.trades.filter(t => t.status === "pending").length,
    closedEarly: paperJournal.trades.filter(t => t.status === "closed").length,
    pending: paperJournal.trades.filter(t => t.status === "pending").length,
    settled: paperJournal.trades.filter(t => t.status === "settled").length,
    historyPoints: paperHistory.length,
    lastXrpTickAt: latest.cfTimestamp ? new Date(Number(latest.cfTimestamp)).toISOString() : null,
    ticker: latest.marketTicker,
    bookTrusted: !orderbookNeedsSnapshot
  });
});
app.get("/api/paper-learning", (req, res) => { res.set("Cache-Control", "no-store"); res.json(adaptiveLearning()); });
app.get("/api/self-learning", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    ...selfLearningState,
    intervalMs: SELF_LEARNING_INTERVAL_MS,
    paperOnly: true,
    requiresGroq: false,
    note: "Outcome-feedback learner runs inside the web service process. Render Free may sleep when idle; this is not a separate always-on paid worker. Model is empirical, sample-limited, and not a guarantee of edge."
  });
});
app.get("/api/paper-stats", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(paperStats());
});
app.get("/api/paper-trades", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ trades: paperJournal.trades.slice(-100).reverse(), updatedAt: paperJournal.updatedAt });
});

// Research-only model lab: shadow forecasts are never connected to paper entry decisions.
app.get("/api/orderbook-recovery", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ stats: orderbookRecoveryStats, cooldownMs: SNAPSHOT_MIN_INTERVAL_MS, events: orderbookRecoveryStats.recentEvents });
});

app.get("/api/orderbook-health", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ ...orderbookHealth, lastSnapshotRequestAt: lastSnapshotRequestAt ? new Date(lastSnapshotRequestAt).toISOString() : null, entriesBlocked: orderbookNeedsSnapshot });
});

app.get("/api/shadow-models", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(shadowModelStats());
});

// Prediction snapshots are logged by the browser, then scored against Kalshi settlement.
app.post("/api/predictions", express.json({ limit: "32kb" }), (req, res) => {
  const p = req.body || {};
  const probability = Number(p.yesProbability);
  const price = Number(p.price);
  const strike = Number(p.strike);
  const ticker = typeof p.ticker === "string" ? p.ticker.trim() : "";
  const sampledAt = String(p.sampledAt || new Date().toISOString());
  const sampledMs = Date.parse(sampledAt);

  // Reject malformed/out-of-range samples instead of silently coercing them
  // into the scorecard. The dashboard sends a timestamped live snapshot.
  if (!ticker || ticker.length > 120 ||
      !Number.isFinite(probability) || probability < 0 || probability > 100 ||
      !Number.isFinite(price) || price <= 0 ||
      !Number.isFinite(strike) || strike <= 0 ||
      !Number.isFinite(sampledMs) ||
      sampledMs > Date.now() + 5 * 60 * 1000 ||
      sampledMs < Date.now() - 60 * 60 * 1000) {
    return res.status(400).json({
      error: "ticker, valid timestamp, probability 0-100, and positive price/strike required"
    });
  }

  // Store at most one snapshot per ticker per 30-second bucket to prevent noisy duplicates.
  const bucket = Math.floor(sampledMs / 30000);
  const exists = predictionJournal.predictions.some(x => x.ticker === ticker && x.bucket === bucket);
  if (!exists) {
    predictionJournal.predictions.push({
      ticker, bucket, sampledAt: new Date(sampledMs).toISOString(),
      price, strike, yesProbability: probability,
      side: probability >= 50 ? "yes" : "no",
      model: "experimental-volatility-momentum-v1", result: null
    });
    predictionJournal.predictions = predictionJournal.predictions.slice(-5000);
    savePredictionJournal();
  }
  res.json({ ok: true, recorded: !exists });
});
app.get("/api/prediction-stats", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(predictionStats());
});
app.get("/api/predictions", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ predictions: predictionJournal.predictions.slice(-100).reverse(), updatedAt: predictionJournal.updatedAt });
});

// Dedicated official Kalshi contract strike endpoint.
app.get("/api/strike", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    source: "Kalshi Trade API v2",
    seriesTicker: "KXXRP15M",
    marketTicker: latest.marketTicker,
    strike: latest.strike,
    strikeSource: latest.strikeSource,
    strikeReason: latest.strikeReason,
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
runSelfLearningCycle();
setInterval(runSelfLearningCycle, SELF_LEARNING_INTERVAL_MS);
setInterval(refreshActiveMarket, 2000);
setInterval(settlePaperTrades, 15000);


// START KALSHI CONNECTION

connect();

// Feed watchdog: a socket can stay OPEN while benchmark messages stop arriving.
// Recycle stale sessions automatically so the dashboard doesn't sit in a false-live state.
setInterval(() => {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const lastTick = Number(latest.cfTimestamp || 0);
  if (lastTick && Date.now() - lastTick > 30000) {
    console.warn("FEED WATCHDOG: benchmark tick stale >30s; recycling Kalshi websocket");
    try { ws.terminate(); } catch (_) {}
  }
}, 10000);
