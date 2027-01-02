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
  const openingAverage = Number(input.openingAverage);
  const perSecondRms = input.perSecondRmsPct == null ? NaN : Number(input.perSecondRmsPct);
  const waiting = reason => ({
    modelVersion: "cf-opening-to-close-v2",
    status: "WAIT",
    yesProbability: null,
    direction: "NEUTRAL",
    reason,
    settlementAverageUsed: false
  });
  if (!(spot > 0) || !(strike > 0) || !(average > 0) || !(openingAverage > 0) ||
      !Number.isFinite(averageAgeMs) || !Number.isFinite(windowSize) ||
      !Number.isFinite(windowDurationMs) || windowDurationMs < 55000 ||
      averageAgeMs < -1000 || averageAgeMs > 5000 ||
      !Number.isFinite(perSecondRms) || perSecondRms < 0) {
    return waiting("Need a fresh CF rolling average covering at least 55 seconds, captured opening 60-second CF average, live spot, official strike and valid per-second volatility.");
  }
  if (!Number.isFinite(secondsLeft) || secondsLeft <= 0) return waiting("Market expiry is missing or has passed.");

  // Kalshi's XRP 15m rule compares the final-minute CF average with the
  // opening-minute CF average. Strike remains a separate metadata cross-check.
  const averageDistancePct = (average / openingAverage - 1) * 100;
  const strikeDistancePct = (average / strike - 1) * 100;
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
  // Report whether the market metadata strike agrees with the official CF
  // opening reference; it does not replace the contract's opening-average rule.
  const openingAverageVsStrikePct = (openingAverage / strike - 1) * 100;
  const rollingVsOpeningPct = (average / openingAverage - 1) * 100;
  return {
    modelVersion: "cf-opening-to-close-v2",
    status: "RESEARCH_ONLY_UNCALIBRATED",
    yesProbability: Number(probability.toFixed(2)),
    direction: probability >= 55 ? "YES" : probability <= 45 ? "NO" : "NEUTRAL",
    reason: "Opening-to-closing CF average challenger; not calibrated and not connected to paper-entry execution.",
    settlementAverageUsed: true,
    secondsLeft: Number(secondsLeft.toFixed(1)),
    rollingAverage: average,
    rollingAverageAgeMs: Math.max(0, Math.round(averageAgeMs)),
    rollingAverageWindowSize: windowSize,
    rollingAverageWindowDurationMs: windowDurationMs,
    strike,
    openingAverage: openingAverage > 0 ? openingAverage : null,
    openingAverageVsStrikePct: Number(openingAverageVsStrikePct.toFixed(5)),
    rollingVsOpeningPct: Number(rollingVsOpeningPct.toFixed(5)),
    strikeDistancePct: Number(strikeDistancePct.toFixed(5)),
    openingReferenceStatus: "AVAILABLE · primary settlement anchor",
    averageDistancePct: Number(averageDistancePct.toFixed(5)),
    spotVsAveragePct: Number(spotVsAveragePct.toFixed(5)),
    projectedMovePct: Number(projectedMovePct.toFixed(5)),
    projectedDistancePct: Number(projectedDistancePct.toFixed(5)),
    horizonVolatilityPct: Number(horizonVolatilityPct.toFixed(5)),
    volatilityScale: "per-second RMS × sqrt(seconds remaining)",
    zScore: Number(zScore.toFixed(4)),
    method: "CF rolling average vs opening 60s average + spot premium/discount + damped 30s/90s drift; Kalshi strike is a separate cross-check"
  };
}

function resolveCfSettlementOutcomes(rows, ticker, settlement) {
  if (!Array.isArray(rows) || !ticker || !settlement ||
      settlement.finalMinuteComplete !== true ||
      !Number.isFinite(Number(settlement.finalVsOpening))) return 0;
  const result = Number(settlement.finalVsOpening) >= 0 ? "yes" : "no";
  let changed = 0;
  for (const row of rows) {
    if (row.ticker !== ticker || (row.result === "yes" || row.result === "no")) continue;
    row.result = result;
    row.settlement = {
      ruleVersion: "cf-opening-average-v2",
      source: "Kalshi XRP 15m rule: final-minute CF average vs opening-minute CF average",
      finalMinuteAverage: settlement.finalMinute15m && settlement.finalMinute15m.value,
      openingAverage: settlement.opening60s && settlement.opening60s.value,
      strike: settlement.strike,
      finalVsOpening: Number(settlement.finalVsOpening),
      openingVsStrike: settlement.openingVsStrike == null ? null : Number(settlement.openingVsStrike),
      finalVsStrike: settlement.finalVsStrike == null ? null : Number(settlement.finalVsStrike),
      tieRule: "YES",
      resolvedAt: new Date().toISOString()
    };
    changed += 1;
  }
  return changed;
}

function scoreCfSettlementProjections(rows, targetSeconds = 300, toleranceSeconds = 30) {
  // Exclude outcomes graded under the old strike-only rule. Mixing those
  // labels into this scorecard would contaminate the new opening-average model.
  const resolved = (Array.isArray(rows) ? rows : []).filter(x =>
    (x.result === "yes" || x.result === "no") &&
    x.settlement && x.settlement.ruleVersion === "cf-opening-average-v2");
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
    note: "Only opening-average-rule outcomes are eligible; one forecast per resolved ticker nearest five minutes to close, ±30s tolerance."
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
    note: "Only outcomes graded against final-minute CF average vs opening-minute CF average are eligible; one forecast per ticker nearest five minutes to close, ±30s tolerance."
  };
}

module.exports = { buildCfSettlementProjection, resolveCfSettlementOutcomes, scoreCfSettlementProjections };
