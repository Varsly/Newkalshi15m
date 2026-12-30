// Shadow research models for XRP/Kalshi. These are untrained research baselines,
// not validated probabilities and never authorize paper or live orders.
"use strict";

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
function logistic(score) {
  return 100 / (1 + Math.exp(-clamp(score, -4, 4)));
}
function pctChange(now, before) {
  return before > 0 ? (now / before - 1) * 100 : null;
}
function pointAtOrBefore(history, time) {
  for (let i = history.length - 1; i >= 0; i--) {
    if (Number(history[i].time) <= time) return Number(history[i].price);
  }
  return null;
}
function topDepth(book, side, count = 5) {
  return Object.entries(book?.[side] || {})
    .map(([price, size]) => ({ price: Number(price), size: Number(size) }))
    .filter(x => Number.isFinite(x.price) && Number.isFinite(x.size) && x.size > 0)
    .sort((a, b) => b.price - a.price)
    .slice(0, count)
    .reduce((sum, x) => sum + x.size, 0);
}
function buildShadowForecast(input) {
  const { history = [], price, strike, timestamp, orderBook, quotes, bookTrusted } = input || {};
  const now = Number(timestamp), spot = Number(price), barrier = Number(strike);
  if (!Number.isFinite(now) || !Number.isFinite(spot) || spot <= 0 ||
      !Number.isFinite(barrier) || barrier <= 0 || !Array.isArray(history)) return null;

  const p60 = pointAtOrBefore(history, now - 60000);
  const p180 = pointAtOrBefore(history, now - 180000);
  if (!(p60 > 0) || !(p180 > 0)) return null;

  const r60 = pctChange(spot, p60);
  const r180 = pctChange(spot, p180);
  const distancePct = (spot / barrier - 1) * 100;
  const recent = history.filter(p => Number(p.time) >= now - 60000 && Number(p.time) <= now);
  const returns = [];
  for (let i = 1; i < recent.length; i++) {
    const a = Number(recent[i - 1].price), b = Number(recent[i].price);
    if (a > 0 && b > 0) returns.push((b / a - 1) * 100);
  }
  const volatility1m = returns.length
    ? Math.sqrt(returns.reduce((sum, x) => sum + x * x, 0) / returns.length) : null;

  // Model A: short-horizon momentum, signed by direction relative to strike.
  const momentumScore = (r60 * 0.42 + r180 * 0.58) * 34 + distancePct * 2.2;
  const momentum = logistic(momentumScore);

  // Model B: conservative pull toward the strike after unusually extended moves.
  const meanReversionScore = distancePct * -3.2 + (r60 * -0.22);
  const meanReversion = logistic(meanReversionScore);

  // Model C: top-five-level bid-depth imbalance. Missing/untrusted book => unavailable.
  let orderFlow = null, yesDepth = null, noDepth = null, imbalance = null;
  if (bookTrusted && orderBook) {
    yesDepth = topDepth(orderBook, "yes");
    noDepth = topDepth(orderBook, "no");
    const total = yesDepth + noDepth;
    if (total > 0) {
      imbalance = (yesDepth - noDepth) / total;
      orderFlow = logistic(imbalance * 2.0 + distancePct * 1.0);
    }
  }

  // Market-implied YES midpoint is a benchmark, not an independent alpha model.
  let marketImplied = null;
  const yesBid = Number(quotes?.yesBid), yesAsk = Number(quotes?.yesAsk);
  if (bookTrusted && Number.isFinite(yesBid) && Number.isFinite(yesAsk) &&
      yesBid > 0 && yesAsk < 1 && yesAsk >= yesBid) {
    marketImplied = (yesBid + yesAsk) * 50;
  }

  const components = [
    { name: "momentum", probability: momentum, weight: 0.35 },
    { name: "meanReversion", probability: meanReversion, weight: 0.20 }
  ];
  if (orderFlow !== null) components.push({ name: "orderFlow", probability: orderFlow, weight: 0.25 });
  if (marketImplied !== null) components.push({ name: "marketImplied", probability: marketImplied, weight: 0.20 });
  const weight = components.reduce((sum, x) => sum + x.weight, 0);
  const consensus = components.reduce((sum, x) => sum + x.probability * x.weight, 0) / weight;

  return {
    modelVersion: "shadow-ensemble-v1",
    status: "research_only_unvalidated",
    yesProbability: Number(consensus.toFixed(2)),
    direction: consensus >= 55 ? "YES" : consensus <= 45 ? "NO" : "NEUTRAL",
    components: Object.fromEntries(components.map(x => [x.name, Number(x.probability.toFixed(2))])),
    features: {
      return1mPct: Number(r60.toFixed(5)),
      return3mPct: Number(r180.toFixed(5)),
      distanceToStrikePct: Number(distancePct.toFixed(5)),
      volatility1mRmsPct: volatility1m === null ? null : Number(volatility1m.toFixed(6)),
      yesBidDepthTop5: yesDepth,
      noBidDepthTop5: noDepth,
      orderBookImbalance: imbalance === null ? null : Number(imbalance.toFixed(5)),
      bookTrusted: !!bookTrusted
    },
    componentsUsed: components.map(x => x.name),
    warning: "Untrained, uncalibrated shadow research score; not a trading signal or proven probability."
  };
}
function scoreShadowForecasts(rows) {
  const resolved = (Array.isArray(rows) ? rows : []).filter(x =>
    (x.result === "yes" || x.result === "no") && Number.isFinite(Number(x.yesProbability)));
  if (!resolved.length) return { total: (rows || []).length, resolved: 0, brierScore: null, accuracy: null };
  const brierScore = resolved.reduce((sum, x) => {
    const p = clamp(Number(x.yesProbability) / 100, 0, 1);
    return sum + (p - (x.result === "yes" ? 1 : 0)) ** 2;
  }, 0) / resolved.length;
  const directional = resolved.filter(x => x.direction === "YES" || x.direction === "NO");
  const correct = directional.filter(x => x.direction.toLowerCase() === x.result).length;
  return {
    total: (rows || []).length, resolved: resolved.length,
    brierScore: Number(brierScore.toFixed(5)),
    accuracy: directional.length ? Number((correct / directional.length * 100).toFixed(2)) : null,
    directionalCount: directional.length,
    calibrationEligible: resolved.length >= 100
  };
}
module.exports = { buildShadowForecast, scoreShadowForecasts };
