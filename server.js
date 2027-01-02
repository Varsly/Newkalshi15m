
const express = require("express");
const WebSocket = require("ws");
const fs = require("fs");
const crypto = require("crypto");
const path = require("path");
const { buildShadowForecast, scoreShadowForecasts } = require("./lib/shadow-models");
const { buildCfSettlementProjection, resolveCfSettlementOutcomes, scoreCfSettlementProjections } = require("./lib/cf-settlement-model");
const { shouldRefreshActiveMarket, marketRetryDelayMs } = require("./lib/market-refresh-policy");
const { inspectBinaryBook } = require("./lib/orderbook-guard");
const { normalizeOrderbookPriceKey } = require("./lib/orderbook-price-key");
const { isMaterialOrderbookSize } = require("./lib/orderbook-size");
const { summarizeOrderbookLevels, buildOrderbookMutationDiagnostic } = require("./lib/orderbook-diagnostics");
const { classifyOrderbookDelta, shouldAcceptOrderbookSnapshot } = require("./lib/orderbook-sequence");
const { createOrderbookSyncState } = require("./lib/orderbook-sync");
const { snapshotRetryDelay } = require("./lib/orderbook-recovery");
const { bufferOrderbookDelta, replayBufferedOrderbookDeltas } = require("./lib/orderbook-recovery-buffer");
const { createKalshiCvdEngine } = require("./lib/kalshi-cvd");
const { createKalshiContractIndicatorEngine } = require("./lib/kalshi-contract-indicators");
const { createXrpSpotMfiEngine } = require("./lib/xrp-spot-mfi");
const { calculateIndicatorAccuracy } = require("./lib/indicator-accuracy");
const { shouldRecoverCfFeed, buildCfRecoveryCommands, buildCfSubscribeCommands } = require("./lib/cf-feed-recovery");
const { buildPulseScalpSnapshot } = require("./lib/pulse-scalping");
const { buildPulseReplay } = require("./lib/pulse-replay");
const { buildPulseEdgeLab, buildSignalQuality, simulateMarkout } = require("./lib/pulse-edge-lab");
const { buildZoneAbSample, buildZoneAbReport } = require("./lib/pulse-zone-ab");
const { buildEntryExit } = require("./lib/atlas-entry-exit");
const { evaluateValue } = require("./lib/atlas-value");
const { buildAtlasHealth } = require("./lib/atlas-health");
const { resolveMarketStrike } = require("./lib/market-strike");
const { createCfSettlementTracker } = require("./lib/cf-settlement");
const { getMissingMarketChannels } = require("./lib/market-subscription");
const { canManagePaperExit } = require("./lib/paper-exit-market");
const { summarizeMarketEvents } = require("./lib/market-event-stats");
const { getNetLossStopBid, getNetRewardRiskRatio } = require("./lib/paper-risk");
const { getProfileSignal } = require("./lib/paper-profile-signal");
const { createSettlementCheckScheduler } = require("./lib/settlement-check-scheduler");
const { evaluateResearchChallenger } = require("./lib/research-challenger");
const { classifyRegime, modelTournament, indicatorCombinationTournament } = require("./lib/model-lab-intelligence");
const { technicalIndicatorAblation } = require("./lib/technical-indicator-ablation");
const { championChallenger } = require("./lib/champion-challenger");
const { regimeAdaptiveWeights } = require("./lib/regime-adaptive-weights");
const { extractDirectionalFeatures, trainLogistic, predictLogistic, scoreDirectional } = require("./lib/shadow-direction");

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
  res.sendFile(path.join(__dirname, "public", "terminal.html"));
});

// Keep the previous dashboard available as a rollback/fallback at /index.html.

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
let tradeSid = null;
const pendingMarketSubscriptionChannels = new Set();
const cvdEngine = createKalshiCvdEngine();
const cfSettlementTracker = createCfSettlementTracker();
let lastCfSettlementLogAt = 0;
let cf1hzPayloadLogged = false;
const contractIndicatorEngine = createKalshiContractIndicatorEngine();
const xrpSpotMfiEngine = createXrpSpotMfiEngine();
xrpSpotMfiEngine.connect(WebSocket);
let cf5hzSid = null;
let cf1hzSid = null;
let lastCfRecoveryAt = 0;
let cfSocketOpenedAt = 0;
let lastOrderbookSeq = null;
let lastOrderbookMutation = null;
let pendingOrderbookDeltas = [];
const orderbookSync = createOrderbookSyncState();
let orderbookNeedsSnapshot = true;
let lastSnapshotRequestAt = 0;
let snapshotRetryTimer = null;
let lastCrossLogAt = 0;
const SNAPSHOT_MIN_INTERVAL_MS = 15000;
const CROSS_LOG_INTERVAL_MS = 15000;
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
let marketRefreshFailureCount = 0;
let marketRefreshRetryAt = 0;
let lastMarketLookupDiagnostics = { attemptedAt: null, completedAt: null, durationMs: null, queryMode: null, returnedCount: 0, currentCandidateCount: 0, selectedTicker: null, selectedStatus: null, selectedCloseTime: null, lastError: null };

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
  cfSettlement: null,
  cfSettlementChallenger: null,
  marketOpenTime: null,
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
// Require at least $1 of maximum net settlement reward for each $1 of planned net stop risk.
// This is a maximum-payout filter, not an expected-return claim.
const MIN_PAPER_NET_REWARD_RISK_RATIO = 1.0;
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
const SHADOW_HISTORY_FILE = path.join(__dirname, "data", "shadow-xrp-history.json");
const shadowHistory = [];
try {
  if (fs.existsSync(SHADOW_HISTORY_FILE)) {
    const saved = JSON.parse(fs.readFileSync(SHADOW_HISTORY_FILE, "utf8"));
    if (Array.isArray(saved)) shadowHistory.push(...saved.filter(p =>
      Number.isFinite(Number(p.time)) && Number.isFinite(Number(p.price)) && Number(p.price) > 0 &&
      Number(p.time) <= Date.now() && Number(p.time) >= Date.now() - 14400000
    ).slice(-30000));
  }
} catch (error) { console.error("Shadow XRP history load failed:", error.message); }
function saveShadowXrpHistory() {
  try {
    fs.mkdirSync(path.dirname(SHADOW_HISTORY_FILE), { recursive: true });
    const temp = SHADOW_HISTORY_FILE + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(shadowHistory.slice(-30000)));
    fs.renameSync(temp, SHADOW_HISTORY_FILE);
  } catch (error) { console.error("Shadow XRP history save failed:", error.message); }
}
const shadowEngineStatus = {
  state: "starting", lastAttemptAt: null, lastForecastAt: null,
  reason: "Waiting for active market, strike and valid XRP benchmark data.", latestForecast: null,
  intervalMs: 5000, paperOnly: true, researchOnly: true
};
// Smooth the live display score lightly to suppress tick-to-tick flicker without
// contaminating the 30s research journal. Faster alpha on large moves limits lag.
let shadowLiveSmoother = { ticker: null, probability: null, sampledAt: null };
function smoothShadowLiveForecast(forecast, ticker, sampledAt) {
  const raw = Number(forecast.yesProbability);
  if (!Number.isFinite(raw)) return forecast;
  // Do not smooth across the strike-side boundary: stale EMA state can show YES
  // after the new expiry projection has already moved to NO (or vice versa).
  const prior = shadowLiveSmoother.ticker === ticker ? Number(shadowLiveSmoother.probability) : NaN;
  const sideChanged = Number.isFinite(prior) && (prior >= 50) !== (raw >= 50);
  const alpha = !Number.isFinite(prior) || sideChanged ? 1 : 0.75;
  const smoothed = Number.isFinite(prior) && !sideChanged ? prior + alpha * (raw - prior) : raw;
  shadowLiveSmoother = { ticker, probability: smoothed, sampledAt };
  return { ...forecast, rawYesProbability: raw, yesProbability: Number(smoothed.toFixed(2)),
    liveSmoothing: { method: sideChanged ? "side-change-reset" : "fast_display_ema", alpha, raw, smoothed: Number(smoothed.toFixed(2)),
      note: "Display smoothing resets immediately when the projected expiry side changes." } };
}
function resolveShadowDirectionalOutcomes() {
  let changed = false;
  const horizons = [{ key: "5m", ms: 300000 }, { key: "15m", ms: 900000 }, { key: "30m", ms: 1800000 }];
  for (const row of shadowJournal.predictions) {
    if (!(Number(row.price) > 0) || !Number.isFinite(Date.parse(row.sampledAt || ""))) continue;
    row.directionOutcomes = row.directionOutcomes || {};
    const sampled = Date.parse(row.sampledAt);
    for (const horizon of horizons) {
      if (row.directionOutcomes[horizon.key]) continue;
      const target = sampled + horizon.ms;
      const future = shadowHistory.find(p => Number(p.time) >= target && Number(p.price) > 0);
      if (!future) continue;
      const movePct = (Number(future.price) / Number(row.price) - 1) * 100;
      const label = Math.abs(movePct) <= 0.01 ? "FLAT" : movePct > 0 ? "UP" : "DOWN";
      row.directionOutcomes[horizon.key] = {
        targetAt: new Date(target).toISOString(), resolvedAt: new Date(Number(future.time)).toISOString(),
        futurePrice: Number(future.price), returnPct: Number(movePct.toFixed(6)), label, flatThresholdPct: 0.01
      };
      changed = true;
    }
  }
  if (changed) saveShadowJournal();
  return changed;
}
let shadowDirectionTraining = { trainedAt: 0, model: { status: "WARMING", samples: 0, minSamples: 40, probability: null, weights: null } };
function currentShadowDirectionModel(features) {
  const resolvedCount = shadowJournal.predictions.filter(p => p.directionOutcomes &&
    p.directionOutcomes["15m"] && ["UP", "DOWN"].includes(p.directionOutcomes["15m"].label) &&
    Array.isArray(p.directionFeatures)).length;
  if (Date.now() - shadowDirectionTraining.trainedAt >= 60000 ||
      resolvedCount !== Number(shadowDirectionTraining.model.samples || 0)) {
    shadowDirectionTraining.model = trainLogistic(shadowJournal.predictions);
    shadowDirectionTraining.trainedAt = Date.now();
  }
  return { ...shadowDirectionTraining.model, probability: predictLogistic(shadowDirectionTraining.model, features) };
}
function evaluateShadowModels() {
  shadowEngineStatus.lastAttemptAt = new Date().toISOString();
  const ticker = latest.marketTicker;
  const price = Number(latest.cfPrice), strike = Number(latest.strike);
  if (!ticker) { shadowEngineStatus.state = "waiting"; shadowEngineStatus.reason = "No active Kalshi XRP 15-minute ticker."; return; }
  if (!(price > 0)) { shadowEngineStatus.state = "waiting"; shadowEngineStatus.reason = "Waiting for valid live XRP benchmark price."; return; }
  const directionalOnly = !(strike > 0);
  const modelStrike = directionalOnly ? price : strike;
  const sourceTimestamp = Number(latest.cfTimestamp);
  if (!Number.isFinite(sourceTimestamp) || sourceTimestamp <= 0) { shadowEngineStatus.state = "waiting"; shadowEngineStatus.reason = "No timestamped benchmark tick received yet."; return; }
  // Validate freshness against the provider's source timestamp, but timestamp
  // our rolling model samples locally at receipt/evaluation time. CF source
  // timestamps can be sparse or repeat across payloads; using them as the
  // history clock can silently prevent the 30s/90s baseline from ever filling.
  const tickAgeMs = Date.now() - sourceTimestamp;
  if (tickAgeMs < -30000 || tickAgeMs > 30000) {
    shadowEngineStatus.state = "waiting";
    shadowEngineStatus.reason = "XRP benchmark tick stale (" + Math.max(0, Math.round(tickAgeMs / 1000)) + "s); waiting for live feed.";
    return;
  }
  const sampledAt = Date.now();
  // Shadow also samples independently when official strike metadata is missing.
  const lastShadowPoint = shadowHistory[shadowHistory.length - 1];
  if (!lastShadowPoint || sampledAt - Number(lastShadowPoint.time) >= 1000) {
    shadowHistory.push({ time: sampledAt, price });
    while (shadowHistory.length && sampledAt - Number(shadowHistory[0].time) > 14400000) shadowHistory.shift();
    saveShadowXrpHistory();
  }
  if (tickAgeMs < -30000 || tickAgeMs > 30000) {
    shadowEngineStatus.state = "waiting";
    shadowEngineStatus.reason = "XRP benchmark tick stale (" + Math.max(0, Math.round(tickAgeMs / 1000)) + "s); waiting for live feed.";
    return;
  }
  resolveShadowDirectionalOutcomes();
  const bucket = Math.floor(sampledAt / 30000);
  // Bucket dedupe applies to research journaling only. The live forecast must
  // still refresh every evaluation with the newest spot, book and quote inputs.
  const bucketAlreadyJournaled = shadowJournal.predictions.some(p => p.ticker === ticker && p.bucket === bucket);
  const bookTrusted = !orderbookNeedsSnapshot && !(latest.errors || []).includes("Order book crossed or out of sync");
  const secondsLeft = Number.isFinite(Date.parse(latest.marketCloseTime)) ? (Date.parse(latest.marketCloseTime) - sampledAt) / 1000 : NaN;
  const historyOldestAt = shadowHistory.length ? Number(shadowHistory[0].time) : null;
  const historyNewestAt = shadowHistory.length ? Number(shadowHistory[shadowHistory.length - 1].time) : null;
  const baseline30 = historyOldestAt !== null && sampledAt - historyOldestAt >= 30000 &&
    shadowHistory.some(p => Number(p.time) <= sampledAt - 30000);
  const baseline90 = historyOldestAt !== null && sampledAt - historyOldestAt >= 90000 &&
    shadowHistory.some(p => Number(p.time) <= sampledAt - 90000);
  shadowEngineStatus.diagnostics = {
    ticker, price: Number(latest.cfPrice), strike: Number(latest.strike) || null,
    directionalOnly, tickAgeMs: Math.round(tickAgeMs), historyCount: shadowHistory.length,
    oldestHistoryAgeMs: historyOldestAt === null ? null : Math.round(sampledAt - historyOldestAt),
    newestSampleAgeMs: historyNewestAt === null ? null : Math.round(sampledAt - historyNewestAt),
    has30sBaseline: baseline30, has90sBaseline: baseline90,
    lastSampleAt: historyNewestAt === null ? null : new Date(historyNewestAt).toISOString()
  };
  let forecast = buildShadowForecast({ history: shadowHistory, price: Number(latest.cfPrice), strike: modelStrike, timestamp: sampledAt, secondsLeft, orderBook, quotes: { yesBid: latest.yesBid, yesAsk: latest.yesAsk }, bookTrusted: directionalOnly ? false : bookTrusted, spotMfi: xrpSpotMfiEngine.snapshot(sampledAt) });
  const cfAverage = latest.cfSettlement && latest.cfSettlement.rolling60s;
  const cfOpeningAverage = latest.cfSettlement && latest.cfSettlement.opening60s;
  const cfSettlementProjection = buildCfSettlementProjection({
    price, strike,
    settlementAverage: cfAverage && cfAverage.value,
    settlementAverageAgeMs: cfAverage ? sampledAt - Number(cfAverage.windowEndExclusiveMs) : null,
    settlementAverageWindowSize: cfAverage && cfAverage.windowSize,
    settlementAverageWindowDurationMs: cfAverage && cfAverage.windowDurationMs,
    openingAverage: cfOpeningAverage && cfOpeningAverage.value,
    secondsLeft,
    return30sPct: forecast && forecast.features && forecast.features.return30sPct,
    return90sPct: forecast && forecast.features && forecast.features.return90sPct,
    perSecondRmsPct: forecast && forecast.features && forecast.features.volatility30sRmsPct
  });
  latest.cfSettlementChallenger = cfSettlementProjection;
  if (!forecast) {
    shadowEngineStatus.state = "warming";
    shadowEngineStatus.reason = !baseline30
      ? "Waiting for a valid 30-second XRP price baseline · samples=" + shadowHistory.length + " · oldestAge=" + (historyOldestAt === null ? "none" : Math.round((sampledAt - historyOldestAt)/1000) + "s")
      : "30-second baseline exists but forecast builder returned null; diagnostic timestamps/history included.";
    shadowEngineStatus.latestForecast = null;
    if (!shadowEngineStatus.lastDiagnosticLogAt || Date.now() - shadowEngineStatus.lastDiagnosticLogAt > 60000) {
      shadowEngineStatus.lastDiagnosticLogAt = Date.now();
      console.warn("SHADOW WARMING DIAGNOSTIC:", JSON.stringify(shadowEngineStatus.diagnostics), "reason:", shadowEngineStatus.reason);
    }
    return;
  }
  forecast.cfSettlementProjection = cfSettlementProjection;
  const rawForecast = forecast;
  const directional = extractDirectionalFeatures(shadowHistory, Number(latest.cfPrice), sampledAt);
  const directionModel = currentShadowDirectionModel(directional.features);
  directional.mlProbability = directionModel.probability;
  directional.mlStatus = directionModel.status;
  directional.mlSamples = directionModel.samples;
  directional.warmup = !(directional.returnsPct["300"] !== null && directional.returnsPct["900"] !== null);
  forecast.xrpDirectional = directional;
  forecast.directionProbability = directional.heuristicProbability;
  forecast.directionalModel = { name: "Multi-timeframe XRP-only heuristic", probability: directional.heuristicProbability, status: directional.warmup ? "PROVISIONAL · short history" : "RESEARCH BASELINE" };
  forecast.directionalChallenger = { name: "Logistic challenger trained on prior resolved forecasts", probability: directionModel.probability, status: directionModel.status, samples: directionModel.samples, autoPromotion: false };
  forecast = smoothShadowLiveForecast(forecast, ticker, sampledAt);
  if (directionalOnly) {
    forecast.forecastMode = "xrp_direction_only";
    forecast.direction = forecast.yesProbability >= 55 ? "UP" : forecast.yesProbability <= 45 ? "DOWN" : "NEUTRAL";
    forecast.warning = "XRP directional research proxy only: official Kalshi strike missing. Not a YES/NO contract forecast, not settlement-scored, untrained and uncalibrated.";
    shadowEngineStatus.latestForecast = { ticker, sampledAt: new Date(sampledAt).toISOString(), price: Number(latest.cfPrice), ...forecast };
    shadowEngineStatus.lastForecastAt = new Date().toISOString();
    shadowEngineStatus.state = "active";
    shadowEngineStatus.reason = "XRP directional-only research mode · live forecast refreshed; official Kalshi strike missing, contract forecast disabled.";
    return;
  }
  forecast.challenger = evaluateResearchChallenger({
    price: Number(latest.cfPrice), strike: Number(latest.strike),
    return1mPct: forecast.features.return1mPct, return3mPct: forecast.features.return3mPct,
    orderBookImbalance: forecast.features.orderBookImbalance,
    yesBid: latest.yesBid, yesAsk: latest.yesAsk, secondsLeft, bookTrusted
  });
  shadowEngineStatus.latestForecast = { ticker, sampledAt: new Date(sampledAt).toISOString(), price: Number(latest.cfPrice), ...forecast };
  shadowEngineStatus.lastForecastAt = new Date().toISOString();
  if (!bucketAlreadyJournaled) {
    const regimeSnapshot = classifyRegime(paperHistory, sampledAt);
    shadowJournal.predictions.push({ ticker, bucket, sampledAt: new Date(sampledAt).toISOString(),
      price: Number(latest.cfPrice), strike: Number(latest.strike), result: null,
      regime: regimeSnapshot.regime,
      ...rawForecast,
      directionProbability: directional.heuristicProbability,
      directionMlProbability: directionModel.probability,
      directionFeatures: directional.features,
      xrpDirectional: directional,
      directionOutcomes: {},
      challengerScoreYes: forecast.challenger && forecast.challenger.scoreYes !== null && forecast.challenger.scoreYes !== undefined && Number.isFinite(Number(forecast.challenger.scoreYes)) ? Number(forecast.challenger.scoreYes) : null,
      technicalScoreYes: forecast.technical && Number.isFinite(Number(forecast.technical.score)) ? Math.max(5,Math.min(95,50+Number(forecast.technical.score)*20)) : null });
    saveShadowJournal();
  }
  shadowEngineStatus.state = "active";
  shadowEngineStatus.reason = "Live forecast refreshed · " + (bucketAlreadyJournaled ? "research bucket already journaled" : "new research bucket logged") + " · research-only. History " + shadowHistory.length + " samples.";
}
function shadowModelStats() {
  resolveShadowDirectionalOutcomes();
  const directionResolved = shadowJournal.predictions.filter(p => p.directionOutcomes &&
    p.directionOutcomes["15m"] && ["UP", "DOWN"].includes(p.directionOutcomes["15m"].label) &&
    Array.isArray(p.directionFeatures)).length;
  const directionModel = trainLogistic(shadowJournal.predictions);
  return { engine: { ...shadowEngineStatus }, ...scoreShadowForecasts(shadowJournal.predictions),
    cfSettlementScorecard: scoreCfSettlementProjections(shadowJournal.predictions),
    directionalScorecard: scoreDirectional(shadowJournal.predictions),
    directionalTraining: { status: directionModel.status, samples: directionModel.samples, minSamples: directionModel.minSamples, inSampleAccuracy: directionModel.inSampleAccuracy, autoPromotion: false },
    directionalResolved15m: directionResolved, modelVersion: "shadow-ensemble-v2-direction",
    latest: shadowEngineStatus.latestForecast || shadowJournal.predictions[shadowJournal.predictions.length - 1] || null,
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
const PULSE_SCALP_FILE = path.join(__dirname, "data", "pulse-scalp-journal.json");
let pulseScalpJournal = { predictions: [], updatedAt: null };
try {
  if (fs.existsSync(PULSE_SCALP_FILE)) {
    const saved = JSON.parse(fs.readFileSync(PULSE_SCALP_FILE, "utf8"));
    if (saved && Array.isArray(saved.predictions)) pulseScalpJournal = saved;
  }
} catch (error) { console.error("Pulse scalp journal load failed:", error.message); }
function savePulseScalpJournal() {
  try {
    pulseScalpJournal.updatedAt = new Date().toISOString();
    pulseScalpJournal.predictions = pulseScalpJournal.predictions.slice(-5000);
    fs.mkdirSync(path.dirname(PULSE_SCALP_FILE), { recursive: true });
    const temp = PULSE_SCALP_FILE + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(pulseScalpJournal));
    fs.renameSync(temp, PULSE_SCALP_FILE);
  } catch (error) { console.error("Pulse scalp journal save failed:", error.message); }
}
function resolvePulseScalpOutcomes() {
  let changed = false;
  for (const row of pulseScalpJournal.predictions) {
    const sampled = Date.parse(row.sampledAt || "");
    if (!Number.isFinite(sampled) || !(Number(row.price) > 0)) continue;
    row.outcomes = row.outcomes || {};
    for (const horizon of [{ key: "15s", ms: 15000 }, { key: "60s", ms: 60000 }]) {
      if (row.outcomes[horizon.key]) continue;
      const future = shadowHistory.find(point => Number(point.time) >= sampled + horizon.ms);
      if (!future) continue;
      const movePct = (Number(future.price) / Number(row.price) - 1) * 100;
      const actual = Math.abs(movePct) < 0.008 ? "FLAT" : movePct > 0 ? "UP" : "DOWN";
      row.outcomes[horizon.key] = { actual, returnPct: Number(movePct.toFixed(6)),
        resolvedAt: new Date(Number(future.time)).toISOString(), futurePrice: Number(future.price) };
      changed = true;
    }
  }
  if (changed) savePulseScalpJournal();
}
function pulseScalpStats() {
  const now = Date.now();
  const contractMfiSnapshot = contractIndicatorEngine.snapshot(now);
  const spotMfiSnapshot = xrpSpotMfiEngine.snapshot(now);
  // Pulse direction must use the continuous CF benchmark history, not paperHistory,
  // which only advances when the paper engine has a valid strike and evaluates an entry.
  const snapshot = buildPulseScalpSnapshot(shadowHistory, now, latest.strike, latest.marketCloseTime, latest.cfPrice, spotMfiSnapshot);
  const ticker = latest.marketTicker || null;
  const last = pulseScalpJournal.predictions[pulseScalpJournal.predictions.length - 1];
  if (snapshot.status === "LIVE" && (!last || last.ticker !== ticker || now - Date.parse(last.sampledAt) >= 15000)) {
    pulseScalpJournal.predictions.push({ sampledAt: snapshot.sampledAt, ticker, price: snapshot.price,
      trend: snapshot.trend, setup: snapshot.setup, setupSide: snapshot.setupSide,
      direction15s: snapshot.horizons["15s"].direction, direction60s: snapshot.horizons["60s"].direction,
      momentum15sPct: snapshot.momentum15sPct, momentum60sPct: snapshot.momentum60sPct,
      rsi14: snapshot.rsi14,
      mfi15s: contractMfiSnapshot.sides.yes.timeframes["15s"].value,
      mfi1m: contractMfiSnapshot.sides.yes.timeframes["1m"].value,
      spotMfi15s: snapshot.mfi.timeframes["15s"].value,
      spotMfi1m: snapshot.mfi.timeframes["1m"].value,
      mfiSource: "kalshi-contract-yes-v1", spotMfiSource: "coinbase-spot-xrp-usd-v1", zoneAB: buildZoneAbSample(snapshot) });
    savePulseScalpJournal();
  }
  resolvePulseScalpOutcomes();
  const scorecard = {};
  for (const horizon of ["15s", "60s"]) {
    const rows = pulseScalpJournal.predictions.filter(row => row.outcomes && row.outcomes[horizon] &&
      ["UP", "DOWN"].includes(row["direction" + horizon]));
    const decisive = rows.filter(row => ["UP", "DOWN"].includes(row.outcomes[horizon].actual));
    const correct = decisive.filter(row => row["direction" + horizon] === row.outcomes[horizon].actual).length;
    scorecard[horizon] = { resolved: rows.length, decisive: decisive.length, correct,
      accuracyPct: decisive.length ? Number((correct / decisive.length * 100).toFixed(1)) : null,
      note: "Historical directional accuracy, not a probability forecast; flat outcomes excluded." };
  }
  const indicatorAccuracy = (horizon, field, source) => calculateIndicatorAccuracy(
    pulseScalpJournal.predictions, horizon, field, source);
  const indicatorComparison = {
    "15s": { rsi: indicatorAccuracy("15s", "rsi14"), mfi: indicatorAccuracy("15s", "spotMfi15s", "coinbase-spot-xrp-usd-v1") },
    "60s": { rsi: indicatorAccuracy("60s", "rsi14"), mfi: indicatorAccuracy("60s", "spotMfi1m", "coinbase-spot-xrp-usd-v1") },
    note: "Exploratory same-threshold comparison; RSI is legacy tick-sampled RSI while MFI uses Coinbase XRP-USD spot OHLCV bars. Only rows with explicit Coinbase spot-MFI provenance are included; flat outcomes excluded."
  };
  const contractIndicatorComparison = {
    "15s": indicatorAccuracy("15s", "mfi15s", "kalshi-contract-yes-v1"),
    "60s": indicatorAccuracy("60s", "mfi1m", "kalshi-contract-yes-v1"),
    note: "Kalshi YES-contract MFI is reported separately from Coinbase spot MFI and RSI; it measures contract-side pressure, not spot-wide volume."
  };
  const replay = buildPulseReplay(pulseScalpJournal.predictions, shadowHistory);
  return { snapshot, scorecard, indicatorComparison, contractIndicatorComparison, replay, spotMfi: spotMfiSnapshot, contractMfi: contractMfiSnapshot, journal: { total: pulseScalpJournal.predictions.length,
    pending: pulseScalpJournal.predictions.filter(row => !row.outcomes || !row.outcomes["15s"] || !row.outcomes["60s"]).length,
    updatedAt: pulseScalpJournal.updatedAt,
    persistence: "Local service file; may reset if the hosting instance is replaced without persistent storage." },
    paperOnly: true, note: "Scalp scores are heuristic setup-strength points, not calibrated win probabilities or trading instructions." };
}

function saveXrpHistory(force = false) {
  if (!force && Date.now() - lastHistorySaveAt < 5000) return;
  try {
    fs.mkdirSync(path.dirname(HISTORY_FILE), { recursive: true });
    const temp = HISTORY_FILE + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(paperHistory.slice(-20000)));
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
  // Keep legacy browser-side experimental snapshots out of the Shadow v2 scorecard.
  const scoredRows = predictionJournal.predictions.filter(p => p.forecastMode === "strike_expiry_projection");
  const resolved = scoredRows.filter(p => p.result === "yes" || p.result === "no");
  const decisive = resolved.filter(p => p.side === "yes" || p.side === "no");
  const correct = decisive.filter(p => p.side === p.result).length;
  const brier = resolved.length ? resolved.reduce((sum, p) => {
    const prob = Math.max(0, Math.min(1, Number(p.yesProbability) / 100));
    return sum + Math.pow(prob - (p.result === "yes" ? 1 : 0), 2);
  }, 0) / resolved.length : null;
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
    const directional = samples.filter(p => p.side === "yes" || p.side === "no");
    const wins = directional.filter(p => p.side === p.result).length;
    return { label: tier.label, samples: samples.length, decisiveSamples: directional.length,
      accuracy: directional.length ? wins / directional.length * 100 : null };
  });
  const eligible = resolved.length >= 100;
  const adaptive = eligible ? tiers.map(t => ({
    ...t, eligible: t.decisiveSamples >= 20,
    suggestedConfidence: t.decisiveSamples >= 20 && t.accuracy !== null
      ? Math.max(50, Math.min(85, 50 + (t.accuracy - 50) * 0.5)) : null
  })) : tiers.map(t => ({ ...t, eligible: false, suggestedConfidence: null }));
  const models = [...new Set(predictionJournal.predictions.map(p => p.model || "unknown"))];
  return {
    total: scoredRows.length, resolved: resolved.length,
    pending: scoredRows.filter(p => !p.result).length,
    legacyExcluded: predictionJournal.predictions.length - scoredRows.length,
    decisiveResolved: decisive.length, correct,
    directionalAccuracy: decisive.length ? correct / decisive.length * 100 : null,
    brierScore: brier, confidenceTiers: tiers, adaptiveCalibration: adaptive,
    adaptiveReady: eligible, models,
    resolutionSource: "Kalshi official finalized market result",
    note: "Brier score uses all official settlements; directional accuracy excludes neutral 45–55 scores. Calibration suggestions remain disabled until 100 official outcomes and 20 decisive samples per tier. Research only; no automatic model promotion. The current local-file journal may be lost when a Render instance is replaced."
  };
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
  const eventStats = summarizeMarketEvents(closed);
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
    excludedFromPerformance, performanceSample: closed.length, ...eventStats, wins, losses,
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
// AUTONOMOUS SELF-LEARNING LOOP (local outcome-based model; no external AI calls).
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
    const completedTrades = paperJournal.trades.filter(t =>
      (t.status === "settled" || t.status === "closed") &&
      !t.calibrationMode && !t.modeledFill && Number.isFinite(Number(t.pnl))
    );
    const completed = summarizeMarketEvents(completedTrades).independentMarketEvents;
    selfLearningState.model = model;
    selfLearningState.lastRunAt = new Date().toISOString();
    selfLearningState.lastTradeCount = paperJournal.trades.length;
    selfLearningState.completedSamples = completed;
    selfLearningState.completedTradeRecords = completedTrades.length;
    selfLearningState.cycles++;
    selfLearningState.status = completed < model.minimumSample
      ? "learning from paper outcomes; sample still small"
      : "adaptive model refreshed from completed paper outcomes";
    selfLearningState.error = null;
    if (completed !== selfLearningState.lastLoggedCompleted) {
      console.log("SELF-LEARNING CYCLE:", JSON.stringify({
        completedSamples: completed, completedMarketEvents: completed,
        completedTradeRecords: completedTrades.length, cycles: selfLearningState.cycles,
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
    // Never manage an older contract with the newly selected market's orderbook.
    if (!canManagePaperExit(trade.ticker, latest.marketTicker)) continue;
    const bid = Number(trade.side === "yes" ? latest.yesBid : latest.noBid);
    if (!Number.isFinite(bid) || bid <= 0 || bid >= 1) continue;
    const secondsLeft = Number.isFinite(Date.parse(latest.marketCloseTime))
      ? (Date.parse(latest.marketCloseTime) - now) / 1000 : NaN;
    if (!Number.isFinite(secondsLeft) || secondsLeft <= 30) continue;
    const entry = Number(trade.entryPrice);
    if (!Number.isFinite(entry) || entry <= 0) continue;
    trade.peakBid = Math.max(Number(trade.peakBid || trade.quotedAsk || entry), bid);
    // Stop against the all-in net loss target, including entry/exit fees and slippage.
    // A gap through the trigger can still produce a larger realized loss.
    const exitSlippage = 0.011, exitFee = 0.02;
    const maxNetLoss = Number.isFinite(Number(trade.maxNetLoss)) ? Number(trade.maxNetLoss) : 0.12;
    const netStopBid = Number.isFinite(Number(trade.stopTriggerBid)) ? Number(trade.stopTriggerBid) :
      getNetLossStopBid({ entryPrice:entry, entryFee:Number(trade.fee || 0), exitFee, exitSlippage, maxNetLoss });
    // Take profit remains +18c gross; trailing protection begins at +15c.
    const reason = bid >= entry + 0.18 ? "take-profit-18c" :
      bid <= netStopBid ? "protective-stop-net-12c" :
      trade.peakBid >= entry + 0.15 && bid <= trade.peakBid - 0.08 ? "trailing-stop-8c" : null;
    if (!reason) continue;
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
    const waitNow = Date.now();
    if (!paperStatus.lastReasonAt || waitNow - paperStatus.lastReasonAt > 30000 || paperStatus.lastReasonCode !== missing) {
      console.log("PAPER WAIT:", missing, JSON.stringify({ price, strike, time, ticker: latest.marketTicker }));
      paperStatus.lastReasonAt = waitNow;
      paperStatus.lastReasonCode = missing;
    }
    return;
  }
  const last = paperHistory[paperHistory.length - 1];
  if (!last || time > last.time) paperHistory.push({ time, price });
  while (paperHistory.length && time - paperHistory[0].time > 14400000) paperHistory.shift();
  saveXrpHistory();
  const ticker = latest.marketTicker;
  const reason = (code, detail = "") => {
    const now = Date.now();
    if (!paperStatus.lastReasonAt || now - paperStatus.lastReasonAt > 30000 || paperStatus.lastReasonCode !== code) {
      console.log("PAPER WAIT:", code, detail); paperStatus.lastReasonAt = now; paperStatus.lastReasonCode = code;
    }
  };
  paperStatus.lastEvaluationAt = new Date(time).toISOString();
  paperStatus.lastSignal = "Evaluating live paper signal";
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
  const tickAgeMs = Date.now() - time;
  if (!Number.isFinite(tickAgeMs) || tickAgeMs > 15000 || tickAgeMs < -30000) {
    paperStatus.lastSignal = "Waiting · XRP benchmark tick stale";
    reason("stale-index-tick", "tick age ms=" + Math.round(tickAgeMs)); return;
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
  // EXPERIMENTAL PAPER PROFILE: loosen directional thresholds to observe more
  // entries, while keeping hard data-quality and payout protections intact.
  // This changes simulated trade frequency only; never submits real orders.
  // Distinct 1m momentum thresholds make these three paper portfolios a useful
  // threshold experiment instead of three near-identical copies of every signal.
  // Thresholds are percentages: 0.02 = 0.02% over the preceding 60 seconds.
  const profiles = [
    { id:"conservative", label:"Conservative · 1m 0.020%", one:0.0200, gap:0.000080, maxSpread:0.120 },
    { id:"balanced", label:"Balanced · 1m 0.010%", one:0.0100, gap:0.000040, maxSpread:0.180 },
    { id:"aggressive", label:"Aggressive · 1m 0.003%", one:0.0030, gap:0.000015, maxSpread:0.250 }
  ];
  const learning = selfLearningState.model || adaptiveLearning();
  for (const profile of profiles) profile.one *= learning.profiles[profile.id].thresholdMultiplier;
  let entered = 0, evaluated = 0;
  for (const profile of profiles) {
    const already = paperJournal.trades.some(t => t.ticker === ticker && t.strategyId === profile.id);
    if (already) continue;
    evaluated++;
    const side = getProfileSignal({ price, strike, oneMinPct:oneMin, profile });
    // No fallback direction: each profile must meet its own momentum and strike-gap thresholds.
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
    const maxNetLoss = 0.12;
    const netRewardRiskRatio = getNetRewardRiskRatio({ entryPrice, entryFee:fee, maxNetLoss });
    if (netRewardRiskRatio === null || netRewardRiskRatio < MIN_PAPER_NET_REWARD_RISK_RATIO) {
      reason("insufficient-net-reward-risk", "maximum net settlement reward=" +
        Math.max(0, 1 - entryPrice - fee).toFixed(4) + "; planned net loss=" +
        maxNetLoss.toFixed(4) + "; reward/risk=" +
        (netRewardRiskRatio === null ? "invalid" : netRewardRiskRatio.toFixed(3)) +
        "; minimum=" + MIN_PAPER_NET_REWARD_RISK_RATIO.toFixed(2));
      continue;
    }
    const trade = {
      id:ticker + ":" + profile.id + ":" + Date.now(), ticker, marketEventId:ticker, side, contracts:1,
      strategyId:profile.id, strategy:profile.label + " · profile-threshold-v4",
      requiredOneMinPct:Number(profile.one.toFixed(5)),
      entryPrice:Number(entryPrice.toFixed(4)), quotedAsk:Number(quotedEntry.toFixed(4)), riskAdjustmentPct:10, calibrationMode, modeledFill,
      slippage, fee, maxNetLoss, maxNetRewardRiskRatio:Number(netRewardRiskRatio.toFixed(4)),
      stopTriggerBid:Number(getNetLossStopBid({ entryPrice, entryFee:fee, exitFee:0.02, exitSlippage:slippage, maxNetLoss }).toFixed(4)),
      enteredAt:new Date().toISOString(), benchmarkAtEntry:price, strike,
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
  paperStatus.lastSignal = entered ? "Paper entries: "+entered+" strategy profile(s) · normal filters" :
    "No entry this tick · "+(bookTrusted ? "momentum/strike-gap/quote-spread/entry-cost filters not met" : "orderbook integrity gate closed");
  if (!entered) reason(bookTrusted ? "no-edge" : "untrusted-book", "profiles evaluated="+evaluated+"; 1m momentum="+(oneMin===null?"warming":oneMin.toFixed(5)+"%")+"; 3m="+(threeMin===null?"warming":threeMin.toFixed(5)+"%")+"; secondsToClose="+Math.round(remaining)+"; bookTrusted="+bookTrusted+"; quotes="+JSON.stringify({yesBid:latest.yesBid,yesAsk:latest.yesAsk,noBid:latest.noBid,noAsk:latest.noAsk}));
}
const settlementCheckScheduler = createSettlementCheckScheduler({
  intervalMs: 60000,
  rateLimitMs: 120000
});

async function settlePaperTrades() {
  // One official market lookup settles every local record for that ticker.
  // The old loops queried once per paper profile, then again for each research
  // journal, multiplying REST traffic during a rate-limit event.
  const tickers = new Set([
    ...paperJournal.trades.filter(t => t.status === "pending").map(t => t.ticker),
    ...shadowJournal.predictions.filter(p => !p.result).map(p => p.ticker),
    ...predictionJournal.predictions.filter(p => !p.result).map(p => p.ticker)
  ].filter(ticker => typeof ticker === "string" && ticker.length));

  for (const ticker of tickers) {
    if (!settlementCheckScheduler.begin(ticker)) continue;
    let rateLimited = false;
    try {
      const response = await fetch(REST_BASE + "/markets/" + encodeURIComponent(ticker));
      if (!response.ok) {
        rateLimited = response.status === 429;
        if (rateLimited) console.warn("SETTLEMENT LOOKUP RATE LIMITED:", ticker, "cooldownMs=120000");
        continue;
      }

      const body = await response.json();
      const market = body.market || body;
      const result = String(market.result || "").toLowerCase();
      if (![ "finalized", "settled" ].includes(String(market.status || "").toLowerCase()) ||
          (result !== "yes" && result !== "no")) continue;

      let paperChanged = false;
      for (const trade of paperJournal.trades) {
        if (trade.ticker !== ticker || trade.status !== "pending") continue;
        const won = trade.side === result;
        trade.result = result;
        trade.status = "settled";
        trade.settledAt = new Date().toISOString();
        trade.grossPnl = Number((won ? 1 - trade.entryPrice : -trade.entryPrice).toFixed(4));
        trade.pnl = Number((trade.grossPnl - Number(trade.fee || 0)).toFixed(4));
        trade.lifecycle = [...(trade.lifecycle || []), { stage:"settlement", at:trade.settledAt,
          detail:"Official Kalshi result=" + result + " · net simulated P/L after fee" }];
        console.log("PAPER SETTLED:", ticker, trade.strategyId, trade.side, result, trade.pnl);
        paperChanged = true;
      }
      if (paperChanged) savePaperJournal();

      let shadowChanged = false;
      for (const prediction of shadowJournal.predictions) {
        if (prediction.ticker === ticker && !prediction.result) {
          prediction.result = result;
          prediction.resolvedAt = new Date().toISOString();
          shadowChanged = true;
        }
      }
      if (shadowChanged) saveShadowJournal();

      let predictionChanged = false;
      for (const prediction of predictionJournal.predictions) {
        if (prediction.ticker === ticker && !prediction.result) {
          prediction.result = result;
          prediction.resultSource = "kalshi_official_finalized";
          prediction.resolvedAt = new Date().toISOString();
          predictionChanged = true;
        }
      }
      if (predictionChanged) savePredictionJournal();
    } catch (error) {
      console.error("Market settlement lookup failed:", ticker, error.message);
    } finally {
      settlementCheckScheduler.finish(ticker, { rateLimited });
    }
  }
}


// BROADCAST DASHBOARD UPDATES

// Coalesce high-frequency market updates before broadcasting. Kalshi orderbook
// deltas can arrive far faster than a browser needs to redraw; sending every
// delta can build an unbounded ws send queue for a slow or backgrounded client.
const BROADCAST_INTERVAL_MS = 100;
const MAX_CLIENT_BUFFERED_BYTES = 256 * 1024;
let broadcastTimer = null;
let broadcastSkippedBackpressure = 0;
let broadcastSent = 0;

function flushBroadcast() {
  broadcastTimer = null;
  const payload = JSON.stringify({
    type: "snapshot",
    data: latest
  });

  for (const client of clients) {
    if (client.readyState !== WebSocket.OPEN) continue;
    // A snapshot is replaceable by the next one. Drop this update instead of
    // queueing more data behind a client that cannot keep up.
    if (Number(client.bufferedAmount || 0) > MAX_CLIENT_BUFFERED_BYTES) {
      broadcastSkippedBackpressure++;
      continue;
    }
    try {
      client.send(payload, error => {
        if (error) {
          console.warn("DASHBOARD WS SEND ERROR:", String(error.message || error).slice(0, 160));
        }
      });
      broadcastSent++;
    } catch (error) {
      console.warn("DASHBOARD WS SEND FAILED:", String(error.message || error).slice(0, 160));
    }
  }
}

function broadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(flushBroadcast, BROADCAST_INTERVAL_MS);
  if (broadcastTimer.unref) broadcastTimer.unref();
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
  const startedAt = Date.now();
  const baseUrl = REST_BASE + "/markets?series_ticker=KXXRP15M";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  if (typeof timeout.unref === "function") timeout.unref();

  async function readMarkets(url, mode) {
    const response = await fetch(url, {
      headers: { "Accept": "application/json" },
      signal: controller.signal
    });
    if (!response.ok) {
      const retryHeader = response.headers && response.headers.get("retry-after");
      const retrySeconds = Number(retryHeader);
      const retryDate = retryHeader && !Number.isFinite(retrySeconds) ? Date.parse(retryHeader) : NaN;
      const retryAfterMs = Number.isFinite(retrySeconds) ? retrySeconds * 1000 :
        Number.isFinite(retryDate) ? Math.max(0, retryDate - Date.now()) : null;
      const error = new Error("Kalshi market REST HTTP " + response.status + " (" + mode + ")");
      if (retryAfterMs !== null) error.retryAfterMs = retryAfterMs;
      throw error;
    }
    const body = await response.json();
    return Array.isArray(body.markets) ? body.markets : [];
  }

  try {
    const markets = await readMarkets(baseUrl + "&status=open&limit=100", "status=open");
    const queryMode = "status=open";
    const now = Date.now();
    const isCurrent = m => {
      if (!m || typeof m.ticker !== "string" || !m.ticker.startsWith("KXXRP15M-")) return false;
      const open = m.open_time ? Date.parse(m.open_time) : NaN;
      const close = m.close_time ? Date.parse(m.close_time) : NaN;
      const status = String(m.status || "").toLowerCase();
      return ["active", "open"].includes(status) &&
        (!Number.isFinite(open) || open <= now) &&
        Number.isFinite(close) && close > now;
    };
    const live = markets.filter(isCurrent);

    live.sort((a, b) => (Date.parse(b.open_time || b.created_time || 0) || 0) -
      (Date.parse(a.open_time || a.created_time || 0) || 0));
    const market = live[0] || null;
    lastMarketLookupDiagnostics = {
      attemptedAt: new Date(startedAt).toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      queryMode,
      returnedCount: markets.length,
      currentCandidateCount: live.length,
      selectedTicker: market?.ticker || null,
      selectedStatus: market?.status || null,
      selectedCloseTime: market?.close_time || null,
      lastError: null
    };
    if (!market) throw new Error("No current active KXXRP15M market; returned=" + markets.length + "; query=" + queryMode);
    return market;
  } catch (error) {
    lastMarketLookupDiagnostics = {
      ...lastMarketLookupDiagnostics,
      attemptedAt: new Date(startedAt).toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      selectedTicker: null,
      lastError: error.name === "AbortError" ? "Kalshi market lookup timed out after 8000ms" : error.message
    };
    const wrapped = new Error(lastMarketLookupDiagnostics.lastError);
    if (Number.isFinite(Number(error.retryAfterMs))) wrapped.retryAfterMs = Number(error.retryAfterMs);
    throw wrapped;
  } finally {
    clearTimeout(timeout);
  }
}


// REQUEST ORDERBOOK SNAPSHOT

function scheduleOrderbookSnapshotRetry(delayMs) {
  if (snapshotRetryTimer) return;
  snapshotRetryTimer = setTimeout(() => {
    snapshotRetryTimer = null;
    if (orderbookNeedsSnapshot) requestOrderbookSnapshot();
  }, Math.max(1, delayMs));
  if (snapshotRetryTimer && typeof snapshotRetryTimer.unref === "function") snapshotRetryTimer.unref();
}

function cancelOrderbookSnapshotRetry() {
  if (snapshotRetryTimer) clearTimeout(snapshotRetryTimer);
  snapshotRetryTimer = null;
}

function requestOrderbookSnapshot() {
  if (
    !ws ||
    ws.readyState !== WebSocket.OPEN ||
    !orderbookSid ||
    !latest.marketTicker
  ) {
    return;
  }

  // Avoid flooding Kalshi, but do not lose a retry merely because a prior
  // request is still inside the cooldown window.
  const now = Date.now();
  const retryDelay = snapshotRetryDelay(now, lastSnapshotRequestAt, SNAPSHOT_MIN_INTERVAL_MS);
  if (retryDelay > 0) {
    scheduleOrderbookSnapshotRetry(retryDelay);
    return;
  }
  cancelOrderbookSnapshotRetry();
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
  orderbookSync.reset();
  orderBook.yes = {};
  orderBook.no = {};

  latest.yesBid = null;
  latest.yesAsk = null;
  latest.noBid = null;
  latest.noAsk = null;
  latest.orderbookTrusted = false;
  latest.orderbookHealthStatus = "awaiting_snapshot";
}


// UPDATE ORDERBOOK QUOTES

function updateOrderbookQuotes() {
  const yesPrices = Object.keys(orderBook.yes)
    .filter(price => isMaterialOrderbookSize(orderBook.yes[price]))
    .map(Number).filter(Number.isFinite);
  const noPrices = Object.keys(orderBook.no)
    .filter(price => isMaterialOrderbookSize(orderBook.no[price]))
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
      recordOrderbookEvent("cross_detected", { severity: assessment.status, yesBid: bestYes, noBid: bestNo, combinedBid: assessment.combinedBid, excess: assessment.excess, lastMutation: lastOrderbookMutation, yesLevels: summarizeOrderbookLevels(orderBook.yes, 5), noLevels: summarizeOrderbookLevels(orderBook.no, 5), lastSeq: lastOrderbookSeq });
      console.warn("ORDERBOOK CROSS CAUSE:", JSON.stringify({ ticker: latest.marketTicker, seq: lastOrderbookSeq, mutation: lastOrderbookMutation, yesLevels: summarizeOrderbookLevels(orderBook.yes, 5), noLevels: summarizeOrderbookLevels(orderBook.no, 5), combinedBid: assessment.combinedBid }));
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
      // A crossed book can produce many updates per second. Keep the entry
      // gate closed on every update, but emit diagnostics at most once per
      // cooldown window so logs remain useful and do not amplify the storm.
      if (now - lastCrossLogAt >= CROSS_LOG_INTERVAL_MS) {
        lastCrossLogAt = now;
        console.warn("ORDERBOOK CROSS (throttled):", JSON.stringify({
          status: assessment.status, yesBid: bestYes, noBid: bestNo,
          combinedBid: assessment.combinedBid, excess: assessment.excess,
          durationMs: duration, action: "entries blocked; snapshot requested when cooldown permits"
        }));
      }
    }
  } else if (assessment.status === "clean" && orderbookSync.isReady()) {
    cancelOrderbookSnapshotRetry();
    if (activeCrossRecorded && crossedBookSince !== null) {
      const recoveredMs = now - crossedBookSince;
      orderbookRecoveryStats.recoveredEvents++;
      orderbookRecoveryStats.lastRecoveryMs = recoveredMs;
      orderbookRecoveryStats.maxRecoveryMs = Math.max(orderbookRecoveryStats.maxRecoveryMs, recoveredMs);
      recordOrderbookEvent("cross_recovered", { recoveryMs: recoveredMs, yesBid: bestYes, noBid: bestNo, combinedBid: assessment.combinedBid });
      activeCrossRecorded = false;
    }
    crossedBookSince = null;
    lastOrderbookMutation = null;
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
  } else if (assessment.status === "clean") {
    orderbookHealth.status = "awaiting_snapshot";
    orderbookHealth.crossDurationMs = 0;
    orderbookHealth.note = "Quotes are clean, but sequence recovery is incomplete; waiting for a synchronized snapshot.";
    orderbookNeedsSnapshot = true;
  } else {
    orderbookHealth.status = "incomplete";
    orderbookHealth.crossDurationMs = 0;
    orderbookHealth.note = "Both sides need valid positive depth before paper entries can be considered.";
    orderbookNeedsSnapshot = true;
  }

  orderbookHealth.lastTrustedAt = lastTrustedBookAt ? new Date(lastTrustedBookAt).toISOString() : null;
  orderbookHealth.lastTrustedQuotes = lastTrustedBookQuotes;
  // Publish the actual sequence/snapshot trust gate with every feed snapshot.
  // Clean-looking quotes are not trusted until the sequence is synchronized.
  latest.orderbookTrusted = !orderbookNeedsSnapshot && orderbookHealth.status === "trusted";
  latest.orderbookHealthStatus = orderbookHealth.status;
  broadcast();
}

// Subscribe any market channels that are not active yet. This is also used by
// market refresh so a REST 429 during startup cannot permanently skip the book.
function subscribeMissingMarketChannels(ticker) {
  if (!ws || ws.readyState !== WebSocket.OPEN || !ticker) return;
  const channelSids = { ticker: tickerSid, orderbook_delta: orderbookSid, trade: tradeSid };
  const channels = getMissingMarketChannels(channelSids, pendingMarketSubscriptionChannels);
  if (!channels.length) return;
  for (const channel of channels) pendingMarketSubscriptionChannels.add(channel);
  console.info("MARKET CHANNEL SUBSCRIBE REQUESTED:", JSON.stringify({ ticker, channels }));
  ws.send(JSON.stringify({
    id: subId++,
    cmd: "subscribe",
    params: { channels, market_tickers: [ticker] }
  }));
}

// CHECK FOR NEW XRP MARKET

async function refreshActiveMarket() {
  const now = Date.now();
  if (refreshingMarket || now < marketRefreshRetryAt ||
      !shouldRefreshActiveMarket({ ticker: latest.marketTicker, closeTime: latest.marketCloseTime, now })) {
    return;
  }

  refreshingMarket = true;

  try {
    const market = await getActiveMarket();
    marketRefreshFailureCount = 0;
    marketRefreshRetryAt = 0;

    const oldTicker = latest.marketTicker;
    const newTicker = market.ticker;

    if (oldTicker === newTicker) {
      // A reconnect may retain the market ticker while all WebSocket SIDs were
      // reset. Re-establish any missing subscriptions even without a rollover.
      subscribeMissingMarketChannels(newTicker);
      latest.marketStatus = market.status;
      const strikeResolution = resolveMarketStrike(market);
      latest.strike = strikeResolution.strike;
      latest.strikeSource = strikeResolution.source;
      latest.strikeReason = strikeResolution.reason;
      latest.strikeType = market.strike_type ?? null;
      latest.strikeUpdatedAt = Date.now();
      latest.marketCloseTime = market.close_time ?? null;
      latest.marketOpenTime = market.open_time ?? null;
      cfSettlementTracker.setMarket({ ticker: newTicker, openTime: market.open_time, strike: latest.strike });
      latest.cfSettlement = cfSettlementTracker.snapshot();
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
    latest.cfSettlementChallenger = null;
    cvdEngine.setMarket(newTicker);
    contractIndicatorEngine.setMarket(newTicker);
    latest.marketStatus = market.status;
    const strikeResolution = resolveMarketStrike(market);

    latest.strike = strikeResolution.strike;

    latest.strikeSource = strikeResolution.source;

    latest.strikeReason = strikeResolution.reason;
    latest.strikeType = market.strike_type ?? null;
    latest.strikeUpdatedAt = Date.now();
    latest.marketCloseTime = market.close_time ?? null;
    latest.marketOpenTime = market.open_time ?? null;
    cfSettlementTracker.setMarket({ ticker: newTicker, openTime: market.open_time, strike: latest.strike });
    latest.cfSettlement = cfSettlementTracker.snapshot();
    clearOrderbook();

    // Keep the subscription-wide sequence watermark, but discard buffered
    // deltas from the previous market; the new market needs its own snapshot.
    pendingOrderbookDeltas = [];
    orderbookNeedsSnapshot = true;

    // ADD NEW TICKER MARKET

    // The public strike feed remains available when WS is offline.
    if (ws && ws.readyState === WebSocket.OPEN) {
      const activeSids = [tickerSid, orderbookSid, tradeSid].filter(sid => sid !== null);
      for (const sid of activeSids) {
        ws.send(JSON.stringify({
          id: subId++,
          cmd: "update_subscription",
          params: { sids: [sid], market_tickers: [newTicker], action: "add_markets" }
        }));
      }
      subscribeMissingMarketChannels(newTicker);
      if (orderbookSid) requestOrderbookSnapshot();
      if (oldTicker) {
        for (const sid of activeSids) {
          ws.send(JSON.stringify({
            id: subId++,
            cmd: "update_subscription",
            params: { sids: [sid], market_tickers: [oldTicker], action: "delete_markets" }
          }));
        }
      }
    }

    broadcast();

  } catch (error) {
    marketRefreshFailureCount = Math.min(6, marketRefreshFailureCount + 1);
    const backoffMs = marketRetryDelayMs(marketRefreshFailureCount, error.retryAfterMs);
    marketRefreshRetryAt = Date.now() + backoffMs;
    console.error("MARKET REFRESH FAILED:", error.message, "retryInMs=" + backoffMs, "failureCount=" + marketRefreshFailureCount);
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
      cfSocketOpenedAt = Date.now();
      console.info("KALSHI WS OPEN: benchmark subscription watchdog armed", JSON.stringify({ initialGraceMs: 20000 }));
      latest.connected = true;
      latest.errors = [];

      tickerSid = null;
      orderbookSid = null;
      tradeSid = null;
      pendingMarketSubscriptionChannels.clear();
      cf5hzSid = null;
      cf1hzSid = null;

      lastOrderbookSeq = null;
      pendingOrderbookDeltas = [];
      orderbookNeedsSnapshot = true;

      clearOrderbook();
      broadcast();
      // Reuse the cached active ticker after reconnect; do not spend a REST lookup
      // just to restore WebSocket subscriptions while the contract is still open.
      if (latest.marketTicker) subscribeMissingMarketChannels(latest.marketTicker);

      // Route initial market discovery through the same in-flight guard and
      // exponential backoff used by periodic refresh. A direct getActiveMarket()
      // here bypassed that gate on every WebSocket reconnect.
      refreshActiveMarket();

      // Benchmark subscriptions are independent of market REST availability.
      // A Kalshi HTTP 429 must not prevent the XRP spot feed from reconnecting.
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
      console.info("CF SUBSCRIBE REQUESTED: XRPUSD_RTI on 5Hz and 1Hz channels");

      // Market channels are added by refreshActiveMarket when a ticker is known.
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
            pendingMarketSubscriptionChannels.delete("orderbook_delta");
            console.log("ORDERBOOK SID:", orderbookSid);
            // The initial snapshot must be requested after the server assigns the SID.
            requestOrderbookSnapshot();
          }

          if (message.msg.channel === "ticker") { tickerSid = message.msg.sid; pendingMarketSubscriptionChannels.delete("ticker"); console.log("TICKER SID:", tickerSid); }
          if (message.msg.channel === "trade") { tradeSid = message.msg.sid; pendingMarketSubscriptionChannels.delete("trade"); console.log("TRADE SID:", tradeSid); }
          if (message.msg.channel === "cfbenchmarks_value_5hz") { cf5hzSid = message.msg.sid; console.log("CF 5HZ SUBSCRIBED:", cf5hzSid, "requested XRPUSD_RTI; requesting indexlist"); ws.send(JSON.stringify({ id: subId++, cmd: "update_subscription", params: { sid: cf5hzSid, action: "indexlist" } })); }
          if (message.msg.channel === "cfbenchmarks_value") { cf1hzSid = message.msg.sid; console.log("CF 1HZ SUBSCRIBED:", cf1hzSid, "requested XRPUSD_RTI; requesting indexlist"); ws.send(JSON.stringify({ id: subId++, cmd: "update_subscription", params: { sid: cf1hzSid, action: "indexlist" } })); }
        }

        if (message.type === "cfbenchmarks_value_5hz_indexlist" || message.type === "cfbenchmarks_value_indexlist") console.log("CF INDEXLIST RESPONSE:", JSON.stringify({ type: message.type, sid: message.sid, indexIds: data.index_ids || data.indexIds || null }));

        if (message.type === "subscribed" && message.msg && (message.msg.channel === "cfbenchmarks_value_5hz" || message.msg.channel === "cfbenchmarks_value")) console.log("CF SUBSCRIPTION ACK:", JSON.stringify({ channel: message.msg.channel, sid: message.msg.sid, indexIds: message.msg.index_ids || message.msg.indexIds || null }));

        // WEBSOCKET ERRORS

        if (message.type === "error") {
          console.warn("KALSHI WS MESSAGE ERROR:", JSON.stringify(data));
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
          if (message.type === "cfbenchmarks_value" && !cf1hzPayloadLogged) {
            cf1hzPayloadLogged = true;
            console.info("CF 1HZ PAYLOAD SHAPE:", JSON.stringify({
              messageKeys: Object.keys(message || {}),
              dataKeys: Object.keys(data || {}),
              payloadKeys: Object.keys(cf || {}),
              indexId,
              hasRollingAverage: !!(cf.avg_60s_data || data.avg_60s_data),
              hasFinalMinuteAverage: !!(cf.last_60s_windowed_average_15min || data.last_60s_windowed_average_15min)
            }));
          }
          // The 1Hz CF channel carries settlement averages that are absent from the 5Hz tick channel.
          // Track them independently so a slightly older 1Hz timestamp cannot be discarded by the 5Hz spot watermark.
          const cfSettlementPayload = data && typeof data === "object" ? { ...data, ...(cf && typeof cf === "object" ? cf : {}), index_id: indexId } : { index_id: indexId };
          const cfSettlementChanged = cfSettlementTracker.ingest(cfSettlementPayload);
          if (cfSettlementChanged) {
            latest.cfSettlement = cfSettlementTracker.snapshot();
            const resolvedCfRows = resolveCfSettlementOutcomes(shadowJournal.predictions, latest.marketTicker, latest.cfSettlement);
            if (resolvedCfRows) saveShadowJournal();
            if (Date.now() - lastCfSettlementLogAt >= 60000) {
              lastCfSettlementLogAt = Date.now();
              console.info("CF SETTLEMENT FEED:", JSON.stringify({
                ticker: latest.marketTicker,
                status: latest.cfSettlement.status,
                rolling60s: latest.cfSettlement.rolling60s,
                openingCaptured: latest.cfSettlement.openingCaptured,
                finalMinute15m: latest.cfSettlement.finalMinute15m,
                resolvedForecastRows: resolvedCfRows
              }));
            }
          }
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
            if (cfSettlementChanged) broadcast();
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

        // Kalshi public trade prints: bid takers are aggressive YES buyers; ask takers are sellers.
        if (message.type === "trade" && message.sid === tradeSid) {
          if (data.market_ticker === latest.marketTicker) {
            const cvdAccepted = cvdEngine.recordTrade(data);
            const indicatorAccepted = contractIndicatorEngine.recordTrade(data);
            if (cvdAccepted || indicatorAccepted) broadcast();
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
            if (!shouldAcceptOrderbookSnapshot(message.seq, lastOrderbookSeq)) {
              console.warn("STALE ORDERBOOK SNAPSHOT IGNORED:", JSON.stringify({
                incomingSeq: message.seq, lastSeq: lastOrderbookSeq, ticker,
                bufferedDeltas: pendingOrderbookDeltas.length
              }));
              orderbookNeedsSnapshot = true;
              requestOrderbookSnapshot();
              return;
            }
            if (ticker === latest.marketTicker) {
              orderbookRecoveryStats.snapshotsReceived++;
              orderBook.yes = {};
              orderBook.no = {};
              lastOrderbookMutation = null;

              for (const level of (data.yes_dollars_fp || [])) {
                const price = normalizeOrderbookPriceKey(level[0]);
                const size = Number(level[1]);
                if (price !== null && isMaterialOrderbookSize(size)) orderBook.yes[price] = size;
              }

              for (const level of (data.no_dollars_fp || [])) {
                const price = normalizeOrderbookPriceKey(level[0]);
                const size = Number(level[1]);
                if (price !== null && isMaterialOrderbookSize(size)) orderBook.no[price] = size;
              }

              // Deltas can arrive while get_snapshot is in flight. Replay the
              // contiguous tail after the snapshot instead of advancing the
              // watermark while silently discarding those updates.
              const replay = replayBufferedOrderbookDeltas(message.seq, pendingOrderbookDeltas);
              for (const deltaMessage of replay.applied) {
                const deltaData = deltaMessage.data || {};
                if (deltaMessage.ticker !== latest.marketTicker) continue;
                const side = deltaData.side;
                const price = normalizeOrderbookPriceKey(deltaData.price_dollars);
                const delta = Number(deltaData.delta_fp);
                if ((side === "yes" || side === "no") && price !== null && Number.isFinite(delta)) {
                  const book = orderBook[side];
                  const previousSize = Number(book[price] || 0);
                  const newSize = previousSize + delta;
                  if (!isMaterialOrderbookSize(newSize)) delete book[price];
                  else book[price] = newSize;
                  lastOrderbookMutation = buildOrderbookMutationDiagnostic({
                    ticker: deltaMessage.ticker, seq: deltaMessage.seq, side, price, delta, previousSize,
                    resultingSize: Math.max(0, newSize), yesBook: orderBook.yes, noBook: orderBook.no
                  });
                }
              }

              pendingOrderbookDeltas = replay.remaining;
              lastOrderbookSeq = replay.lastSeq;
              if (replay.complete) {
                orderbookSync.snapshotApplied();
                orderbookNeedsSnapshot = false;
                cancelOrderbookSnapshotRetry();
              } else {
                orderbookSync.reset();
                orderbookNeedsSnapshot = true;
                recordOrderbookEvent("snapshot_replay_gap", {
                  snapshotSeq: message.seq,
                  lastContiguousSeq: replay.lastSeq,
                  missingSeq: replay.missingSeq,
                  bufferedDeltas: pendingOrderbookDeltas.length
                });
              }

              const snapshotDiagnostics = { ticker, snapshotSeq: message.seq, lastSeq: lastOrderbookSeq, replayed: replay.applied.length, recovered: replay.complete, yesLevels: summarizeOrderbookLevels(orderBook.yes, 5), noLevels: summarizeOrderbookLevels(orderBook.no, 5) };
              console.log("ORDERBOOK SNAPSHOT RECEIVED:", JSON.stringify(snapshotDiagnostics));
              recordOrderbookEvent("snapshot_applied", snapshotDiagnostics);

              updateOrderbookQuotes();
              if (!replay.complete) {
                orderbookNeedsSnapshot = true;
                orderbookHealth.status = "sequence_recovery_pending";
                orderbookHealth.note = "Replacement snapshot still left a sequence hole; another snapshot is required.";
                requestOrderbookSnapshot();
              }
              evaluatePaperEntry();
            } else {
              // Snapshots for the prior market still advance the subscription-wide
              // sequence watermark, but never replace the active market's book.
              lastOrderbookSeq = message.seq;
            }
          }

          // ORDERBOOK DELTA

          else {
            const incomingSeq = Number(message.seq);
            if (!orderbookSync.canApplyDelta()) {
              if (lastOrderbookSeq === null || incomingSeq > lastOrderbookSeq) {
                pendingOrderbookDeltas = bufferOrderbookDelta(pendingOrderbookDeltas, {
                  seq: incomingSeq, ticker, data
                });
              }
              return;
            }

            const sequenceState = classifyOrderbookDelta(incomingSeq, lastOrderbookSeq);
            if (sequenceState === "stale") {
              console.warn("STALE ORDERBOOK DELTA IGNORED:", JSON.stringify({
                incomingSeq, lastSeq: lastOrderbookSeq, ticker
              }));
              return;
            }

            if (sequenceState !== "next") {
              console.warn("ORDERBOOK SEQUENCE GAP:", lastOrderbookSeq, "->", incomingSeq, "state:", sequenceState);
              const previousSeq = lastOrderbookSeq;
              pendingOrderbookDeltas = bufferOrderbookDelta(pendingOrderbookDeltas, {
                seq: incomingSeq, ticker, data
              });
              orderbookNeedsSnapshot = true;
              orderbookRecoveryStats.sequenceGaps++;
              orderbookRecoveryStats.lastSequenceGapAt = new Date().toISOString();
              recordOrderbookEvent("sequence_gap", {
                previousSeq, receivedSeq: incomingSeq, sequenceState,
                bufferedDeltas: pendingOrderbookDeltas.length
              });
              clearOrderbook();
              requestOrderbookSnapshot();
              return;
            }

            lastOrderbookSeq = incomingSeq;
            if (ticker === latest.marketTicker) {
              const side = data.side;
              const price = normalizeOrderbookPriceKey(data.price_dollars);
              const delta = Number(data.delta_fp);
              if ((side === "yes" || side === "no") && price !== null && Number.isFinite(delta)) {
                const book = orderBook[side];
                const previousSize = Number(book[price] || 0);
                const newSize = previousSize + delta;
                if (newSize <= 0) delete book[price];
                else book[price] = newSize;
                lastOrderbookMutation = buildOrderbookMutationDiagnostic({
                  ticker, seq: incomingSeq, side, price, delta, previousSize,
                  resultingSize: Math.max(0, newSize), yesBook: orderBook.yes, noBook: orderBook.no
                });
                updateOrderbookQuotes();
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

    ws.on("close", (code, reason) => {
      console.warn("KALSHI WS CLOSED:", JSON.stringify({ code, reason: reason ? reason.toString() : "" }));
      cfSocketOpenedAt = 0;
      cancelOrderbookSnapshotRetry();
      latest.connected = false;

      tickerSid = null;
      orderbookSid = null;
      tradeSid = null;
      pendingMarketSubscriptionChannels.clear();
      cf5hzSid = null;
      cf1hzSid = null;

      lastOrderbookSeq = null;
      pendingOrderbookDeltas = [];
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



// ATLAS LOCAL AUTONOMOUS DECISION ENGINE (no external AI provider).
// Uses the local shadow ensemble + research challenger. It does not create a second
// paper-entry stream: the existing guarded 3-profile paper engine remains the sole executor.
const ATLAS_ENGINE_INTERVAL_MS = 30000;
const atlasEngineState = {
  status: "starting", provider: "local", modelVersion: "shadow-ensemble-v1",
  lastEvaluatedAt: null, ticker: null, direction: "NEUTRAL",
  yesScore: null, edgePts: null,
  reason: "Waiting for a complete local model snapshot.", paperOnly: true
};
function evaluateAtlasDecision() {
  const snapshot = shadowJournal.predictions[shadowJournal.predictions.length - 1] || null;
  const now = Date.now();
  atlasEngineState.lastEvaluatedAt = new Date(now).toISOString();
  atlasEngineState.ticker = latest.marketTicker || null;
  atlasEngineState.paperOnly = true;
  atlasEngineState.provider = "local";
  atlasEngineState.modelVersion = snapshot?.modelVersion || "shadow-ensemble-v1";
  if (!snapshot || snapshot.ticker !== latest.marketTicker ||
      now - Date.parse(snapshot.sampledAt || "") > 90000) {
    atlasEngineState.status = "waiting for fresh local model snapshot";
    atlasEngineState.direction = "NEUTRAL";
    atlasEngineState.yesScore = null;
    atlasEngineState.edgePts = null;
    atlasEngineState.reason = "No fresh shadow-ensemble snapshot for the active market.";
    return atlasEngineState;
  }
  const score = Number(snapshot.yesProbability);
  const challenger = snapshot.challenger || {};
  const candidate = ["YES", "NO"].includes(challenger.direction) ? challenger.direction :
    score >= 58 ? "YES" : score <= 42 ? "NO" : "NEUTRAL";
  const bookTrusted = snapshot.features?.bookTrusted === true &&
    !orderbookNeedsSnapshot && !(latest.errors || []).includes("Order book crossed or out of sync");
  atlasEngineState.direction = bookTrusted ? candidate : "NEUTRAL";
  atlasEngineState.yesScore = Number.isFinite(score) ? Number(score.toFixed(2)) : null;
  atlasEngineState.edgePts = Number.isFinite(Number(challenger.edgePts)) ? Number(challenger.edgePts) : null;
  atlasEngineState.status = !bookTrusted ? "research only · orderbook not trusted" :
    candidate === "NEUTRAL" ? "watching · no sufficiently strong local consensus" :
    "candidate detected · existing paper-engine filters remain authoritative";
  atlasEngineState.reason = bookTrusted
    ? (challenger.reason || snapshot.warning || "Local ensemble consensus; uncalibrated research score.")
    : "Orderbook integrity gate closed. No candidate can be acted on.";
  return atlasEngineState;
}
function atlasEngineStats() {
  const stats = shadowModelStats();
  return {
    ...atlasEngineState, latestForecast: stats.latest,
    forecastCount: stats.total || 0, resolvedForecasts: stats.resolved || 0,
    directionalAccuracy: stats.accuracy ?? null, brierScore: stats.brierScore ?? null,
    learning: adaptiveLearning(), paper: paperStats(),
    note: "Local rules/ensemble only; forecast scores are uncalibrated. Existing 3-profile paper engine is the only paper-entry executor. No live orders."
  };
}
app.get("/api/atlas-status", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(atlasEngineStats());
});
evaluateAtlasDecision();
setInterval(evaluateAtlasDecision, ATLAS_ENGINE_INTERVAL_MS);

// Detailed live-feed diagnostics. Read-only; never changes paper-trading state.
app.get("/api/diagnostics", (req, res) => {
  res.set("Cache-Control", "no-store");
  const now = Date.now();
  const quoteValues = [latest.yesBid, latest.yesAsk, latest.noBid, latest.noAsk].map(Number);
  const quotesPresent = quoteValues.every(Number.isFinite) && quoteValues.every(v => v >= 0 && v < 1);
  const quotesOrdered = quotesPresent && Number(latest.yesBid) < Number(latest.yesAsk) &&
    Number(latest.noBid) < Number(latest.noAsk);
  const health = buildAtlasHealth({
    connected: latest.connected,
    lastMessageAt: latest.lastMessage ? Date.parse(latest.lastMessage) : null,
    tickAt: latest.cfTimestamp,
    cf5hzSubscribed: cf5hzSid !== null,
    cf1hzSubscribed: cf1hzSid !== null,
    marketTicker: latest.marketTicker,
    strike: latest.strike,
    strikeAt: latest.strikeUpdatedAt,
    orderbookSubscribed: orderbookSid !== null,
    bookTrusted: !orderbookNeedsSnapshot && !(latest.errors || []).includes("Order book crossed or out of sync"),
    orderbookStatus: orderbookHealth.status,
    orderbookAt: lastTrustedBookAt,
    orderbookNote: orderbookHealth.note,
    yesBid: latest.yesBid, yesAsk: latest.yesAsk, noBid: latest.noBid, noAsk: latest.noAsk,
    tradeSubscribed: tradeSid !== null
  }, now);
  const checks = health.checks.concat([
    { id: "paper_engine", label: "Paper engine", status: paperStatus.enabled ? "ok" : "warning",
      detail: paperStatus.enabled ? "Enabled · simulated only" : "Disabled" },
    { id: "atlas_engine", label: "Atlas local decision engine", status: atlasEngineState.lastEvaluatedAt ? "ok" : "waiting",
      detail: atlasEngineState.status }
  ]);
  const blockers = checks.filter(x => x.status === "blocked").map(x => x.id);
  const warnings = checks.filter(x => x.status === "warning" || x.status === "waiting").map(x => x.id);
  const overall = blockers.length ? "blocked" : warnings.length ? "degraded" : "healthy";
  const closeAt = Date.parse(latest.marketCloseTime || "");
  res.json({ ...health, overall, checks, blockers, warnings,
    entriesAllowed: blockers.length === 0 && Number.isFinite(closeAt) && closeAt - now > 0,
    secondsToClose: Number.isFinite(closeAt) ? (closeAt - now) / 1000 : null,
    indexDiagnostics: { ...indexDiagnostics },
    orderbook: { ...orderbookHealth, entriesBlocked: orderbookNeedsSnapshot },
    subscriptions: { cf5hz: cf5hzSid !== null, cf1hz: cf1hzSid !== null,
      ticker: tickerSid !== null, orderbook: orderbookSid !== null, trade: tradeSid !== null },
    paperOnly: true
  });
});

// DASHBOARD STATUS ENDPOINT

app.get("/api/xrp-history", (req, res) => {
  res.set("Cache-Control", "no-store");
  const cutoff = Date.now() - 4 * 60 * 60 * 1000;
  // The chart needs the continuous one-second benchmark sampler, not paperHistory.
  // paperHistory is only appended during paper-engine evaluations and can remain
  // near 60 points even while the live XRP feed and shadow sampler are healthy.
  const chartSource = shadowHistory.length ? shadowHistory : paperHistory;
  const points = chartSource
    .filter(p => Number(p.time) >= cutoff && Number.isFinite(Number(p.price)) && Number(p.price) > 0)
    .map(p => ({ time: Number(p.time), price: Number(p.price) }));
  res.json({
    window: "4h",
    available: points.length >= 2,
    source: chartSource === shadowHistory ? "live_one_second_shadow_sampler" : "paper_history_fallback",
    points,
    firstTime: points[0]?.time || null,
    lastTime: points[points.length - 1]?.time || null,
    sampleCount: points.length
  });
});

app.get("/api/cf-feed-health", (req, res) => {
  res.set("Cache-Control", "no-store");
  const now = Date.now();
  const tickAt = Number(latest.cfTimestamp || 0);
  res.json({
    socketState: ws ? ws.readyState : "not_created",
    socketOpen: Boolean(ws && ws.readyState === WebSocket.OPEN),
    socketOpenedAt: cfSocketOpenedAt ? new Date(cfSocketOpenedAt).toISOString() : null,
    benchmarkTickAt: tickAt ? new Date(tickAt).toISOString() : null,
    benchmarkTickAgeMs: tickAt ? now - tickAt : null,
    validTickCount: indexDiagnostics.validIndexTickCount,
    lastRawMessageAt: indexDiagnostics.lastIndexMessageAt,
    lastRejectedReason: indexDiagnostics.lastRejectedIndexReason,
    lastRawIndexId: indexDiagnostics.lastRawIndexId,
    lastRawPayloadKeys: indexDiagnostics.lastRawPayloadKeys,
    subscriptions: { cf5hzSid, cf1hzSid },
    lastRecoveryAt: lastCfRecoveryAt ? new Date(lastCfRecoveryAt).toISOString() : null
  });
});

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
    lastEvaluationAt: paperStatus.lastEvaluationAt || null,
    lastReasonCode: paperStatus.lastReasonCode || null,
    lastReasonAt: paperStatus.lastReasonAt ? new Date(paperStatus.lastReasonAt).toISOString() : null,
    bookTrusted: !orderbookNeedsSnapshot,
    bookHealth: orderbookHealth.status,
    quoteSnapshot: { yesBid:latest.yesBid,yesAsk:latest.yesAsk,noBid:latest.noBid,noAsk:latest.noAsk },
    secondsToClose: Number.isFinite(Date.parse(latest.marketCloseTime)) ? Math.round((Date.parse(latest.marketCloseTime)-Date.now())/1000) : null
  });
});
app.get("/api/paper-learning", (req, res) => { res.set("Cache-Control", "no-store"); res.json(adaptiveLearning()); });
app.get("/api/self-learning", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    ...selfLearningState,
    intervalMs: SELF_LEARNING_INTERVAL_MS,
    paperOnly: true,
    requiresExternalAI: false,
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

app.get("/api/pulse-edge-lab", (req, res) => {
  res.set("Cache-Control", "no-store");
  const stats = pulseScalpStats();
  const bookTrusted = !orderbookNeedsSnapshot && !(latest.errors || []).includes("Order book crossed or out of sync");
  const quoteValues = [latest.yesBid, latest.yesAsk, latest.noBid, latest.noAsk].map(Number);
  const quotesValid = quoteValues.every(Number.isFinite) && quoteValues.every(v => v > 0 && v < 1) &&
    Number(latest.yesBid) < Number(latest.yesAsk) && Number(latest.noBid) < Number(latest.noAsk);
  res.json({ edgeLab: buildPulseEdgeLab(pulseScalpJournal.predictions),
    qualityGate: buildSignalQuality(stats.snapshot, { bookTrusted, quotesValid }),
    paperMarkout: simulateMarkout(pulseScalpJournal.predictions, paperHistory),
    paperOnly: true, updatedAt: new Date().toISOString() });
});
app.get("/api/atlas-entry-exit", (req, res) => {
  res.set("Cache-Control", "no-store");
  const now = Date.now(), stats = pulseScalpStats(), tickAt = Number(latest.cfTimestamp || 0);
  const tickAgeMs = tickAt ? now - tickAt : null;
  const closeAt = Date.parse(latest.marketCloseTime || "");
  const secondsToClose = Number.isFinite(closeAt) ? (closeAt - now) / 1000 : null;
  const bookTrusted = !orderbookNeedsSnapshot && !(latest.errors || []).includes("Order book crossed or out of sync");
  const values = [latest.yesBid, latest.yesAsk, latest.noBid, latest.noAsk].map(Number);
  const quotesValid = values.every(Number.isFinite) && values.every(v => v > 0 && v < 1) &&
    Number(latest.yesBid) < Number(latest.yesAsk) && Number(latest.noBid) < Number(latest.noAsk);
  const market = { tickAgeMs, secondsToClose, bookTrusted, quotesValid, ticker: latest.marketTicker,
    yesBid: latest.yesBid, yesAsk: latest.yesAsk, noBid: latest.noBid, noAsk: latest.noAsk,
    feeType: "quadratic", feeMultiplier: 1 };
  const forecast = shadowEngineStatus.latestForecast;
  const flow = cvdEngine.snapshot(now);
  const valueDecision = evaluateValue({ forecast, market, calibration: predictionStats(), flow, snapshot: stats.snapshot, now });
  res.json({ ...buildEntryExit(stats.snapshot, market, forecast, now, flow), valueDecision });
});

app.get("/api/contract-mfi", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(contractIndicatorEngine.snapshot());
});

// Backwards-compatible alias; this endpoint has always returned contract-side MFI.
app.get("/api/spot-mfi", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(contractIndicatorEngine.snapshot());
});

app.get("/api/xrp-spot-mfi", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(xrpSpotMfiEngine.snapshot());
});

app.get("/api/cvd", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(cvdEngine.snapshot());
});

app.get("/api/pulse-scalp", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(pulseScalpStats());
});

app.get("/api/pulse-zone-ab", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ ...buildZoneAbReport(pulseScalpJournal.predictions), updatedAt: pulseScalpJournal.updatedAt });
});

app.get("/api/shadow-models", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(shadowModelStats());
});

// Atlas Model Lab: regime context + settled per-component tournament, research-only.
app.get("/api/model-lab-intelligence", (req, res) => {
  res.set("Cache-Control", "no-store");
  const now = Number(latest.cfTimestamp) || Date.now();
  const regime = classifyRegime(paperHistory, now);
  const tournament = modelTournament(shadowJournal.predictions);
  const combinationTournament = indicatorCombinationTournament(shadowJournal.predictions);
  const technicalAblation = technicalIndicatorAblation(shadowJournal.predictions);
  const comparison = championChallenger(shadowJournal.predictions);
  const adaptiveWeights = regimeAdaptiveWeights(shadowJournal.predictions);
  res.json({ regime, tournament, combinationTournament, technicalAblation, comparison, adaptiveWeights, currentPrice: latest.cfPrice, strike: latest.strike,
    sampleCount: paperHistory.length, resolvedForecasts: shadowJournal.predictions.filter(p => (p.result === "yes" || p.result === "no") && p.settlement && p.settlement.ruleVersion === "cf-opening-average-v2").length,
    paperOnly: true, autoPromotion: false, autoWeighting: false, updatedAt: new Date().toISOString() });
});

// Prediction snapshots are logged by the browser, then scored against Kalshi settlement.
// Prediction snapshots are sourced server-side from Shadow's active strike-expiry forecast,
// then resolved only against Kalshi's official finalized YES/NO result.
app.post("/api/predictions", express.json({ limit: "32kb" }), (req, res) => {
  const requestedTicker = typeof req.body?.ticker === "string" ? req.body.ticker.trim() : "";
  const forecast = shadowEngineStatus.latestForecast;
  const ticker = String(forecast?.ticker || "");
  const probability = Number(forecast?.yesProbability);
  const price = Number(forecast?.price);
  const strike = Number(latest.strike);
  const sampledMs = Date.parse(forecast?.sampledAt || "");
  const forecastAgeMs = Date.now() - sampledMs;

  // Never score the old browser-side experimental estimate or a forecast from another market.
  if (!requestedTicker || requestedTicker !== latest.marketTicker ||
      ticker !== latest.marketTicker ||
      forecast?.forecastMode !== "strike_expiry_projection" ||
      !Number.isFinite(probability) || probability < 0 || probability > 100 ||
      !(price > 0) || !(strike > 0) ||
      !Number.isFinite(sampledMs) || forecastAgeMs < -30000 || forecastAgeMs > 45000 ||
      !Number.isFinite(Date.parse(latest.marketCloseTime || ""))) {
    return res.status(409).json({
      error: "No fresh Shadow strike-expiry forecast for the active Kalshi contract; snapshot not recorded."
    });
  }

  const bucket = Math.floor(sampledMs / 30000);
  const exists = predictionJournal.predictions.some(x => x.ticker === ticker && x.bucket === bucket);
  if (!exists) {
    predictionJournal.predictions.push({
      ticker, bucket, sampledAt: new Date(sampledMs).toISOString(),
      expiryAt: latest.marketCloseTime,
      price, strike, yesProbability: probability,
      side: probability >= 55 ? "yes" : probability <= 45 ? "no" : "neutral",
      model: forecast.modelVersion || "shadow-expiry-projection-v2",
      forecastMode: forecast.forecastMode,
      expiryProjection: forecast.expiryProjection || null,
      result: null, resultSource: null
    });
    predictionJournal.predictions = predictionJournal.predictions.slice(-5000);
    savePredictionJournal();
  }
  res.json({ ok: true, recorded: !exists, model: forecast.modelVersion, forecastMode: forecast.forecastMode });
});
app.get("/api/prediction-stats", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(predictionStats());
});
app.get("/api/predictions", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ predictions: predictionJournal.predictions.slice(-100).reverse(), updatedAt: predictionJournal.updatedAt });
});

// Read-only market bootstrap diagnostics; never substitutes or invents a contract.
app.get("/api/market-health", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    lookup: { ...lastMarketLookupDiagnostics },
    activeMarket: {
      ticker: latest.marketTicker,
      status: latest.marketStatus,
      strike: latest.strike,
      strikeSource: latest.strikeSource,
      strikeReason: latest.strikeReason,
      strikeType: latest.strikeType,
      closeTime: latest.marketCloseTime
    },
    paperOnly: true
  });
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
setInterval(refreshActiveMarket, 5000); // Backoff gate prevents REST polling during rate-limit cooldowns.
setInterval(settlePaperTrades, 15000);


// START KALSHI CONNECTION

connect();

// Shadow has its own clocked sampler instead of relying on websocket callback cadence.
// The websocket handler updates latest.cfPrice; this timer builds a continuous local
// history from that latest value, provided the benchmark source timestamp is fresh.
// This separates sample accumulation from feed message frequency and market-book events.
let shadowHistoryRehydrated = false;
let lastShadowSamplerLogAt = 0;
function sampleShadowHistory() {
  // Rehydrate once from the main live XRP history at process startup. Shadow's
  // own file may be ephemeral on Render, while paperHistory is loaded/maintained
  // by the primary feed engine. Keep only finite, recent timestamped points.
  if (!shadowHistoryRehydrated) {
    shadowHistoryRehydrated = true;
    const cutoff = Date.now() - 14400000;
    if (Array.isArray(paperHistory) && paperHistory.length) {
      const merged = shadowHistory.concat(paperHistory.filter(p => {
        const t = Number(p.time), v = Number(p.price);
        return Number.isFinite(t) && t >= cutoff && t <= Date.now() && Number.isFinite(v) && v > 0;
      }).map(p => ({ time: Number(p.time), price: Number(p.price) })));
      merged.sort((a, b) => a.time - b.time);
      const deduped = [];
      for (const point of merged) {
        const last = deduped[deduped.length - 1];
        if (!last || point.time > last.time) deduped.push(point);
        else if (point.time === last.time) deduped[deduped.length - 1] = point;
      }
      shadowHistory.splice(0, shadowHistory.length, ...deduped.slice(-30000));
      console.info("SHADOW HISTORY REHYDRATED:", JSON.stringify({ sharedHistoryCount: paperHistory.length, usableCount: shadowHistory.length, oldestAgeMs: shadowHistory.length ? Date.now() - shadowHistory[0].time : null }));
    }
  }
  const price = Number(latest.cfPrice);
  const sourceTimestamp = Number(latest.cfTimestamp);
  const now = Date.now();
  const age = sourceTimestamp > 0 ? now - sourceTimestamp : Infinity;
  if (!(price > 0) || !Number.isFinite(sourceTimestamp) || age < -30000 || age > 30000) {
    shadowEngineStatus.lastSamplerAt = new Date(now).toISOString();
    shadowEngineStatus.samplerStatus = "blocked_stale_or_missing_benchmark";
    if (now - lastShadowSamplerLogAt >= 30000) {
      lastShadowSamplerLogAt = now;
      console.warn("SHADOW SAMPLER BLOCKED:", JSON.stringify({ price, sourceTimestamp, sourceAgeMs: Number.isFinite(age) ? Math.round(age) : null, historyCount: shadowHistory.length, state: shadowEngineStatus.state, reason: shadowEngineStatus.reason }));
    }
    return;
  }
  const last = shadowHistory[shadowHistory.length - 1];
  if (!last || now - Number(last.time) >= 1000) {
    shadowHistory.push({ time: now, price });
    while (shadowHistory.length && now - Number(shadowHistory[0].time) > 14400000) shadowHistory.shift();
    saveShadowXrpHistory();
  }
  shadowEngineStatus.lastSamplerAt = new Date(now).toISOString();
  shadowEngineStatus.samplerStatus = "sampling";
  shadowEngineStatus.samplerDiagnostics = {
    count: shadowHistory.length,
    oldestAgeMs: shadowHistory.length ? now - Number(shadowHistory[0].time) : null,
    newestAgeMs: shadowHistory.length ? now - Number(shadowHistory[shadowHistory.length - 1].time) : null,
    sourceTickAgeMs: Math.round(age),
    latestPrice: price,
    cfSettlementStatus: latest.cfSettlement?.status || "UNAVAILABLE",
    cfRollingAverageAgeMs: latest.cfSettlement?.rolling60s?.ageMs ?? null,
    cfRollingAverageWindowSize: latest.cfSettlement?.rolling60s?.windowSize ?? null,
    cfOpeningAverageCaptured: !!latest.cfSettlement?.openingCaptured,
    cfFinalAverage: latest.cfSettlement?.finalMinute15m?.value ?? null,
    cfChallengerStatus: latest.cfSettlementChallenger?.status || "WAIT",
    cfChallengerYesProbability: latest.cfSettlementChallenger?.yesProbability ?? null
  };
  if (now - lastShadowSamplerLogAt >= 30000) {
    lastShadowSamplerLogAt = now;
    console.info("SHADOW SAMPLER HEALTH:", JSON.stringify({ ...shadowEngineStatus.samplerDiagnostics, status: shadowEngineStatus.samplerStatus, state: shadowEngineStatus.state, reason: shadowEngineStatus.reason, lastForecastAt: shadowEngineStatus.lastForecastAt }));
  }
}
app.get("/api/shadow-diagnostics", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    state: shadowEngineStatus.state, reason: shadowEngineStatus.reason,
    lastAttemptAt: shadowEngineStatus.lastAttemptAt,
    lastForecastAt: shadowEngineStatus.lastForecastAt,
    samplerStatus: shadowEngineStatus.samplerStatus,
    lastSamplerAt: shadowEngineStatus.lastSamplerAt,
    samplerDiagnostics: shadowEngineStatus.samplerDiagnostics || null,
    forecastDiagnostics: shadowEngineStatus.diagnostics || null,
    forecast: shadowEngineStatus.latestForecast || shadowJournal.predictions[shadowJournal.predictions.length - 1] || null,
    paperOnly: true, researchOnly: true
  });
});
// Run immediately and every second, independently of the websocket tick callback.
// Forecast evaluation remains on its own cadence and on fresh feed updates.
sampleShadowHistory();
evaluateShadowModels();
setInterval(sampleShadowHistory, 1000);
setInterval(evaluateShadowModels, shadowEngineStatus.intervalMs);

// CF feed watchdog: recover only the benchmark index subscriptions.
// Do not tear down the shared Kalshi socket: doing so also interrupts ticker,
// orderbook and trade streams, creating extra gaps in the dashboard.
setInterval(() => {
  const now = Date.now();
  const ready = ws && ws.readyState === WebSocket.OPEN;
  if (!shouldRecoverCfFeed({
    readyState: ready ? WebSocket.OPEN : -1,
    openState: WebSocket.OPEN,
    lastTickAt: latest.cfTimestamp,
    connectedAt: cfSocketOpenedAt,
    now,
    lastRecoveryAt: lastCfRecoveryAt,
    // Recover before the paper engine's 15s freshness gate starts blocking entries.
    staleAfterMs: 12000,
    initialGraceMs: 20000,
    cooldownMs: 60000
  })) return;

  // If Kalshi never acknowledged the CF subscriptions, retry the missing
  // channel subscriptions. If SIDs exist, refresh only their XRP index filters.
  const missingChannels = [];
  if (!cf5hzSid) missingChannels.push("cfbenchmarks_value_5hz");
  if (!cf1hzSid) missingChannels.push("cfbenchmarks_value");
  const commands = missingChannels.length
    ? buildCfSubscribeCommands(missingChannels, subId)
    : buildCfRecoveryCommands([cf5hzSid, cf1hzSid], subId);
  if (!commands.length) return;
  try {
    for (const command of commands) {
      ws.send(JSON.stringify(command));
      subId = Math.max(subId, command.id + 1);
    }
    lastCfRecoveryAt = now;
    console.warn("CF FEED RECOVERY:", JSON.stringify({
      mode: missingChannels.length ? "retry_missing_subscription_ack" : "refresh_index_filter",
      missingChannels, cf5hzSid, cf1hzSid,
      lastValidTickAt: latest.cfTimestamp || null
    }));
  } catch (error) {
    console.warn("CF FEED RECOVERY FAILED:", error.message);
  }
}, 10000);
