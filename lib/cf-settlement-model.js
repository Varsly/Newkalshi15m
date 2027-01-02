"use strict";

function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
function logistic(score) { return 100 / (1 + Math.exp(-clamp(score, -4, 4))); }

function buildCfSettlementProjection(input = {}) {
  const spot = Number(input.price), strike = Number(input.strike);
  const average = Number(input.settlementAverage);
  const averageAgeMs = Number(input.settlementAverageAgeMs);
  const windowSize = Number(input.settlementAverageWindowSize);
  const windowDurationMs = Number(input.settlementAverageWindowDurationMs);
  const secondsLeft = Number(input.secondsLeft);
  const perSecondRms = input.perSecondRmsPct == null ? NaN : Number(input.perSecondRmsPct);
  const waiting = reason => ({
    modelVersion: "cf-settlement-average-v1",
    status: "WAIT",
    yesProbability: null,
    direction: "NEUTRAL",
    reason,
    settlementAverageUsed: false
  });
  if (!(spot > 0) || !(strike > 0) || !(average > 0) ||
      !Number.isFinite(averageAgeMs) || !Number.isFinite(windowSize) ||
      !Number.isFinite(windowDurationMs) || windowDurationMs < 55000 ||
      averageAgeMs < -1000 || averageAgeMs > 5000 ||
      !Number.isFinite(perSecondRms) || perSecondRms < 0) {
    return waiting("Need a fresh CF rolling average covering at least 55 seconds, live spot, official strike and valid per-second volatility.");
  }
  if (!Number.isFinite(secondsLeft) || secondsLeft <= 0) return waiting("Market expiry is missing or has passed.");

  const averageDistancePct = (average / strike - 1) * 100;
  const spotVsAveragePct = (spot / average - 1) * 100;
  const momentum = (Number(input.return30sPct) || 0) * 0.65 +
    (Number(input.return90sPct) || 0) * 0.35;
  const horizonFactor = clamp(Math.sqrt(clamp(secondsLeft, 1, 900) / 30) * 0.35, 0, 2);
  const projectedMovePct = clamp(momentum * horizonFactor + spotVsAveragePct * 0.20, -0.50, 0.50);
  const projectedDistancePct = averageDistancePct + projectedMovePct;
  const horizonVolatilityPct = Math.max(
    perSecondRms * Math.sqrt(secondsLeft),
    0.003
  );
  const zScore = projectedDistancePct / horizonVolatilityPct;
  const probability = logistic(zScore * 1.4);
  const openingAverage = Number(input.openingAverage);
  // The opening CF average is a separate reference-quality check. The official
  // strike remains the settlement barrier; do not double-count the opening
  // average as another directional feature when it should normally anchor it.
  const openingAverageVsStrikePct = openingAverage > 0
    ? (openingAverage / strike - 1) * 100 : null;
  const rollingVsOpeningPct = openingAverage > 0
    ? (average / openingAverage - 1) * 100 : null;
  return {
    modelVersion: "cf-settlement-average-v1",
    status: "RESEARCH_ONLY_UNCALIBRATED",
    yesProbability: Number(probability.toFixed(2)),
    direction: probability >= 55 ? "YES" : probability <= 45 ? "NO" : "NEUTRAL",
    reason: "Separate CF-average challenger; not calibrated and not connected to paper-entry execution.",
    settlementAverageUsed: true,
    secondsLeft: Number(secondsLeft.toFixed(1)),
    rollingAverage: average,
    rollingAverageAgeMs: Math.max(0, Math.round(averageAgeMs)),
    rollingAverageWindowSize: windowSize,
    rollingAverageWindowDurationMs: windowDurationMs,
    strike,
    openingAverage: openingAverage > 0 ? openingAverage : null,
    openingAverageVsStrikePct: openingAverageVsStrikePct === null ? null : Number(openingAverageVsStrikePct.toFixed(5)),
    rollingVsOpeningPct: rollingVsOpeningPct === null ? null : Number(rollingVsOpeningPct.toFixed(5)),
    openingReferenceStatus: openingAverage > 0 ? "AVAILABLE · context and strike cross-check" : "MISSING · no opening value inferred",
    averageDistancePct: Number(averageDistancePct.toFixed(5)),
    spotVsAveragePct: Number(spotVsAveragePct.toFixed(5)),
    projectedMovePct: Number(projectedMovePct.toFixed(5)),
    projectedDistancePct: Number(projectedDistancePct.toFixed(5)),
    horizonVolatilityPct: Number(horizonVolatilityPct.toFixed(5)),
    volatilityScale: "per-second RMS × sqrt(seconds remaining)",
    zScore: Number(zScore.toFixed(4)),
    method: "CF rolling average vs official strike + spot premium/discount + damped 30s/90s drift; opening average shown as an independent reference check"
  };
}

function resolveCfSettlementOutcomes(rows, ticker, settlement) {
  if (!Array.isArray(rows) || !ticker || !settlement ||
      settlement.finalMinuteComplete !== true ||
      !Number.isFinite(Number(settlement.finalVsStrike))) return 0;
  const result = Number(settlement.finalVsStrike) >= 0 ? "yes" : "no";
  let changed = 0;
  for (const row of rows) {
    if (row.ticker !== ticker || (row.result === "yes" || row.result === "no")) continue;
    row.result = result;
    row.settlement = {
      source: "Kalshi CF Benchmarks XRPUSD_RTI final-minute average vs official strike",
      finalMinuteAverage: settlement.finalMinute15m && settlement.finalMinute15m.value,
      strike: settlement.strike,
      finalVsStrike: Number(settlement.finalVsStrike),
      tieRule: "YES",
      resolvedAt: new Date().toISOString()
    };
    changed += 1;
  }
  return changed;
}

function scoreCfSettlementProjections(rows, targetSeconds = 300, toleranceSeconds = 30) {
  const resolved = (Array.isArray(rows) ? rows : []).filter(x => x.result === "yes" || x.result === "no");
  const bestByTicker = new Map();
  for (const row of resolved) {
    const projection = row.cfSettlementProjection;
    const seconds = Number(projection && projection.secondsLeft);
    const probability = Number(projection && projection.yesProbability);
    if (!row.ticker || !Number.isFinite(seconds) || Math.abs(seconds - targetSeconds) > toleranceSeconds ||
        !Number.isFinite(probability) || probability < 0 || probability > 100) continue;
    const prior = bestByTicker.get(row.ticker);
    if (!prior || Math.abs(seconds - targetSeconds) < Math.abs(Number(prior.cfSettlementProjection.secondsLeft) - targetSeconds)) {
      bestByTicker.set(row.ticker, row);
    }
  }
  const samples = Array.from(bestByTicker.values());
  const resolvedMarkets = new Set(resolved.map(x => x.ticker).filter(Boolean)).size;
  if (!samples.length) return {
    targetSeconds, toleranceSeconds, resolvedMarkets, sampledMarkets: 0,
    coveragePct: 0, brierScore: null, accuracyPct: null,
    note: "One forecast per resolved ticker is selected nearest five minutes to close; forecasts outside the ±30s window are excluded."
  };
  const brier = samples.reduce((sum, row) => {
    const p = clamp(Number(row.cfSettlementProjection.yesProbability) / 100, 0, 1);
    return sum + (p - (row.result === "yes" ? 1 : 0)) ** 2;
  }, 0) / samples.length;
  const directional = samples.filter(row => ["YES", "NO"].includes(row.cfSettlementProjection.direction));
  const correct = directional.filter(row => row.cfSettlementProjection.direction.toLowerCase() === row.result).length;
  return {
    targetSeconds, toleranceSeconds, resolvedMarkets, sampledMarkets: samples.length,
    coveragePct: resolvedMarkets ? Number((samples.length / resolvedMarkets * 100).toFixed(2)) : 0,
    brierScore: Number(brier.toFixed(5)),
    accuracyPct: directional.length ? Number((correct / directional.length * 100).toFixed(2)) : null,
    note: "One forecast per resolved ticker nearest five minutes to close; ±30s tolerance. Markets, not repeated 30s snapshots, are the scoring unit."
  };
}

module.exports = { buildCfSettlementProjection, resolveCfSettlementOutcomes, scoreCfSettlementProjections };
