// Shadow research models for XRP/Kalshi. These are untrained research baselines,
// not validated probabilities and never authorize paper or live orders.
"use strict";
const {buildTechnicalIndicators}=require("./technical-indicators");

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
function calculateRSI9(history, now, currentPrice) {
  // Fast RSI(9) from one-second normalized closes; this is not 9 candle bars.
  const bySecond = new Map();
  for (const p of history) {
    const t = Number(p.time), v = Number(p.price);
    if (Number.isFinite(t) && t <= now && v > 0) bySecond.set(Math.floor(t / 1000), v);
  }
  bySecond.set(Math.floor(now / 1000), currentPrice);
  const closes = [...bySecond.entries()].sort((a,b)=>a[0]-b[0]).map(x=>x[1]).slice(-10);
  if (closes.length < 10) return null;
  let gains = 0, losses = 0;
  for (let i = 1; i < closes.length; i++) {
    const change = closes[i] - closes[i - 1];
    if (change > 0) gains += change;
    else losses -= change;
  }
  if (losses === 0) return gains === 0 ? 50 : 100;
  if (gains === 0) return 0;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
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
  // Emit a labeled provisional forecast after 30s of history; don't leave
  // the chart blank while the full 90s baseline is warming up.
  if (!(p30 > 0)) return null;
  const warmup = !(p90 > 0);
  const r30 = pctChange(spot, p30);
  const r90 = warmup ? r30 : pctChange(spot, p90);
  const distancePct = (spot / barrier - 1) * 100;
  const recent = history.filter(p => Number(p.time) >= now - 30000 && Number(p.time) <= now);
  const returns = [];
  for (let i = 1; i < recent.length; i++) {
    const a = Number(recent[i - 1].price), b = Number(recent[i].price);
    if (a > 0 && b > 0) returns.push((b / a - 1) * 100);
  }
  const volatility30s = returns.length
    ? Math.sqrt(returns.reduce((sum, x) => sum + x * x, 0) / returns.length) : null;

  // Model A: short-horizon momentum, signed by direction relative to strike.
  const momentumScore = (r30 * 0.65 + r90 * 0.35) * 38 + distancePct * 2.0;
  const momentum = logistic(momentumScore);
  const macd = calculateMacd(history, now, spot);
  const macdProbability = macd ? logistic(macd.histogramPct * 220) : null;
  const rsi9 = calculateRSI9(history, now, spot);
  // RSI fast tilt: above 55 favors YES, below 45 favors NO; neutral band avoids overreacting.
  const rsiProbability = rsi9 === null ? null : logistic((rsi9 - 50) * 0.075);

  // Fast price action: 5s/15s impulse plus position within the recent 15s range.
  const p5 = pointAtOrBefore(history, now - 5000);
  const p15 = pointAtOrBefore(history, now - 15000);
  const pa5 = p5 > 0 ? pctChange(spot, p5) : null;
  const pa15 = p15 > 0 ? pctChange(spot, p15) : null;
  const range15 = history.filter(p => Number(p.time) >= now - 15000 && Number(p.time) <= now)
    .map(p => Number(p.price)).filter(v => Number.isFinite(v) && v > 0);
  const rangeLow = range15.length ? Math.min(...range15) : null;
  const rangeHigh = range15.length ? Math.max(...range15) : null;
  const rangePosition = rangeLow !== null && rangeHigh > rangeLow ? (spot - rangeLow) / (rangeHigh - rangeLow) : 0.5;
  const priceActionScore = ((pa5 || 0) * 0.55 + (pa15 || 0) * 0.45) * 90 + (rangePosition - 0.5) * 1.2;
  const priceAction = logistic(priceActionScore);

  // Fast MACD 6/13 EMA with 5-period signal; positive histogram favors YES.

  // Model B: conservative pull toward the strike after unusually extended moves.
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

  const technical = buildTechnicalIndicators(history, spot, now, barrier, Number(input.secondsLeft), imbalance);
  const components = [
    { name: "momentum", probability: momentum, weight: 0.20 },
    { name: "meanReversion", probability: meanReversion, weight: 0.10 }
  ];
  if (rsiProbability !== null) components.push({ name: "rsi9Fast", probability: rsiProbability, weight: 0.15 });
  components.push({ name: "priceActionFast", probability: priceAction, weight: 0.20 });
  if (macdProbability !== null) components.push({ name: "macdFast", probability: macdProbability, weight: 0.20 });
  if (orderFlow !== null) components.push({ name: "orderFlow", probability: orderFlow, weight: 0.20 });
  if (marketImplied !== null) components.push({ name: "marketImplied", probability: marketImplied, weight: 0.15 });
  // Settlement-facing estimate: anchor to the actual spot/strike relationship,
  // then allow only a damped momentum projection to move the expected expiry price.
  // Mean reversion, order flow and market quotes remain diagnostic components;
  // they must not independently overpower the contract's current strike distance.
  const remainingSeconds = Number.isFinite(Number(input.secondsLeft))
    ? clamp(Number(input.secondsLeft), 1, 900) : 900;
  const drift30Pct = r30 * 0.65 + r90 * 0.35;
  const driftHorizonFactor = clamp(Math.sqrt(remainingSeconds / 30) * 0.45, 0, 2.5);
  const projectedMovePct = clamp(drift30Pct * driftHorizonFactor, -0.50, 0.50);
  const projectedDistancePct = distancePct + projectedMovePct;
  const horizonVolatilityPct = Math.max(
    (volatility30s || 0) * Math.sqrt(remainingSeconds / 30),
    0.003
  );
  const expiryZScore = projectedDistancePct / horizonVolatilityPct;
  const expiryYesProbability = logistic(expiryZScore * 1.4);

  return {
    modelVersion: "shadow-expiry-projection-v2",
    forecastMode: "strike_expiry_projection",
    status: "research_only_unvalidated",
    yesProbability: Number(expiryYesProbability.toFixed(2)),
    direction: expiryYesProbability >= 55 ? "YES" : expiryYesProbability <= 45 ? "NO" : "NEUTRAL",
    expiryProjection: {
      secondsLeft: Number(remainingSeconds.toFixed(1)),
      spotDistancePct: Number(distancePct.toFixed(5)),
      projectedMovePct: Number(projectedMovePct.toFixed(5)),
      projectedDistancePct: Number(projectedDistancePct.toFixed(5)),
      horizonVolatilityPct: Number(horizonVolatilityPct.toFixed(5)),
      zScore: Number(expiryZScore.toFixed(4)),
      method: "spot-strike anchor plus damped 30s/90s momentum projection"
    },
    components: Object.fromEntries(components.map(x => [x.name, Number(x.probability.toFixed(2))])),
    features: {
      return30sPct: Number(r30.toFixed(5)),
      return90sPct: Number(r90.toFixed(5)),
      rsi9Fast: rsi9 === null ? null : Number(rsi9.toFixed(2)),
      priceAction5sPct: pa5 === null ? null : Number(pa5.toFixed(5)),
      priceAction15sPct: pa15 === null ? null : Number(pa15.toFixed(5)),
      priceAction15sRangePosition: Number(rangePosition.toFixed(4)),
      distanceToStrikePct: Number(distancePct.toFixed(5)),
      volatility30sRmsPct: volatility30s === null ? null : Number(volatility30s.toFixed(6)),
      macd6_13: macd ? Number(macd.macd.toFixed(8)) : null,
      macdSignal5: macd ? Number(macd.signal.toFixed(8)) : null,
      macdHistogram: macd ? Number(macd.histogram.toFixed(8)) : null,
      macdHistogramPct: macd ? Number(macd.histogramPct.toFixed(6)) : null,
      yesBidDepthTop5: yesDepth,
      noBidDepthTop5: noDepth,
      orderBookImbalance: imbalance === null ? null : Number(imbalance.toFixed(5)),
      bookTrusted: !!bookTrusted
    },
    componentsUsed: components.map(x => x.name),
    technical,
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
