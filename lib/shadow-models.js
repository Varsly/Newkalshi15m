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
function calculateMacd(history, now, currentPrice) {
  // Normalize irregular live ticks to 1-second closes before calculating MACD.
  const bySecond = new Map();
  for (const p of history) {
    const t = Number(p.time), v = Number(p.price);
    if (Number.isFinite(t) && t <= now && v > 0) bySecond.set(Math.floor(t / 1000), v);
  }
  bySecond.set(Math.floor(now / 1000), currentPrice);
  const closes = [...bySecond.entries()].sort((a,b)=>a[0]-b[0]).map(x=>x[1]).slice(-120);
  if (closes.length < 20) return null;
  const a12=2/7, a26=2/14; let e12=closes[0], e26=closes[0]; const series=[];
  for (const v of closes) { e12=v*a12+e12*(1-a12); e26=v*a26+e26*(1-a26); series.push(e12-e26); }
  const macd=series[series.length-1], a5=2/6;
  let signal=series[0]; for(let i=1;i<series.length;i++) signal=series[i]*a5+signal*(1-a5);
  const histogram=macd-signal;
  return {macd,signal,histogram,histogramPct:histogram/currentPrice*100};
}
function topDepth(book, side, count = 3) {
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

  const p30 = pointAtOrBefore(history, now - 30000);
  const p90 = pointAtOrBefore(history, now - 90000);
  if (!(p30 > 0) || !(p90 > 0)) return null;

  const r30 = pctChange(spot, p30);
  const r90 = pctChange(spot, p90);
  const distancePct = (spot / barrier - 1) * 100;
  const recent = history.filter(p => Number(p.time) >= now - 30000 && Number(p.time) <= now);
  const returns = [];
  for (let i = 1; i < recent.length; i++) {
    const a = Number(recent[i - 1].price), b = Number(recent[i].price);
    if (a > 0 && b > 0) returns.push((b / a - 1) * 100);
  }
  const volatility1m = returns.length
    ? Math.sqrt(returns.reduce((sum, x) => sum + x * x, 0) / returns.length) : null;

  // Model A: short-horizon momentum, signed by direction relative to strike.
  const momentumScore = (r30 * 0.65 + r90 * 0.35) * 38 + distancePct * 2.0;
  const momentum = logistic(momentumScore);
  const macd = calculateMacd(history, now, spot);
  const macdProbability = macd ? logistic(macd.histogramPct * 220) : null;

  // Fast MACD 6/13 EMA with 5-period signal; positive histogram favors YES.\n\n  // Model B: conservative pull toward the strike after unusually extended moves.
  const meanReversionScore = distancePct * -3.2 + (r30 * -0.30);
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
    { name: "momentumFast", probability: momentum, weight: 0.25 },
    { name: "meanReversionFast", probability: meanReversion, weight: 0.15 }
  ];
  if (macdProbability !== null) components.push({ name: "macdFast", probability: macdProbability, weight: 0.25 });
  if (orderFlow !== null) components.push({ name: "orderFlowFast", probability: orderFlow, weight: 0.20 });
  if (marketImplied !== null) components.push({ name: "marketImplied", probability: marketImplied, weight: 0.15 });
  const weight = components.reduce((sum, x) => sum + x.weight, 0);
  const consensus = components.reduce((sum, x) => sum + x.probability * x.weight, 0) / weight;

  return {
    modelVersion: "shadow-ensemble-v1",
    status: "research_only_unvalidated",
    yesProbability: Number(consensus.toFixed(2)),
    direction: consensus >= 55 ? "YES" : consensus <= 45 ? "NO" : "NEUTRAL",
    components: Object.fromEntries(components.map(x => [x.name, Number(x.probability.toFixed(2))])),
    features: {
      return30sPct: Number(r30.toFixed(5)),\n      return90sPct: Number(r90.toFixed(5)),
      distanceToStrikePct: Number(distancePct.toFixed(5)),
      volatility30sRmsPct: volatility1m === null ? null : Number(volatility1m.toFixed(6)),\n      macd6_13: macd ? Number(macd.macd.toFixed(8)) : null,\n      macdSignal5: macd ? Number(macd.signal.toFixed(8)) : null,\n      macdHistogram: macd ? Number(macd.histogram.toFixed(8)) : null,\n      macdHistogramPct: macd ? Number(macd.histogramPct.toFixed(6)) : null,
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
