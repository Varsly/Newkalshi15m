"use strict";

const { buildSupplyDemandSnapshot } = require("./supply-demand");

function finite(value) { return Number.isFinite(Number(value)); }
function pct(a, b) { return a > 0 && b > 0 ? (a / b - 1) * 100 : null; }
function ema(values, period) {
  if (values.length < period) return null;
  const alpha = 2 / (period + 1);
  let out = values.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (const value of values.slice(period)) out = value * alpha + out * (1 - alpha);
  return out;
}
function rsi(values, period = 14) {
  if (values.length < period + 1) return null;
  let gains = 0, losses = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    if (d > 0) gains += d; else losses -= d;
  }
  if (losses === 0) return gains > 0 ? 100 : 50;
  const rs = (gains / period) / (losses / period);
  return 100 - 100 / (1 + rs);
}
function aggregateCandles(points, intervalMs, now) {
  const buckets = new Map();
  for (const point of points) {
    const time = Number(point.time);
    const price = Number(point.price);
    if (!Number.isFinite(time) || !Number.isFinite(price) || price <= 0) continue;
    const bucket = Math.floor(time / intervalMs) * intervalMs;
    if (bucket + intervalMs > now) continue; // only closed candles
    const candle = buckets.get(bucket);
    if (!candle) buckets.set(bucket, { time: bucket, open: price, high: price, low: price, close: price });
    else {
      candle.high = Math.max(candle.high, price);
      candle.low = Math.min(candle.low, price);
      candle.close = price;
    }
  }
  return [...buckets.values()].sort((a, b) => a.time - b.time).slice(-120);
}
function detectFairValueGap(candles, currentPrice, minGapPct = 0.015) {
  const zones = [];
  for (let i = 2; i < candles.length; i++) {
    const first = candles[i - 2], third = candles[i];
    // Three-candle ICT-style imbalance: candle 1 and candle 3 do not overlap.
    if (third.low > first.high) {
      const lower = first.high, upper = third.low;
      const sizePct = (upper / lower - 1) * 100;
      if (sizePct >= minGapPct) zones.push({ side: "BULLISH", lower, upper, formedAt: third.time, sizePct });
    } else if (third.high < first.low) {
      const lower = third.high, upper = first.low;
      const sizePct = (upper / lower - 1) * 100;
      if (sizePct >= minGapPct) zones.push({ side: "BEARISH", lower, upper, formedAt: third.time, sizePct });
    }
  }
  const latestBySide = {};
  for (const zone of zones) {
    let state = "ACTIVE";
    for (const candle of candles) {
      if (candle.time <= zone.formedAt) continue;
      if (zone.side === "BULLISH") {
        if (candle.low <= zone.lower) { state = "FILLED"; break; }
        if (candle.low < zone.upper) state = "PARTIAL";
      } else {
        if (candle.high >= zone.upper) { state = "FILLED"; break; }
        if (candle.high > zone.lower) state = "PARTIAL";
      }
    }
    latestBySide[zone.side] = { ...zone, state };
  }
  const describe = zone => {
    if (!zone) return null;
    const inside = currentPrice >= zone.lower && currentPrice <= zone.upper;
    const location = inside ? "INSIDE" : currentPrice > zone.upper ? "ABOVE" : "BELOW";
    const distancePct = inside ? 0 : Math.min(Math.abs(currentPrice / zone.lower - 1), Math.abs(currentPrice / zone.upper - 1)) * 100;
    return { ...zone, lower: Number(zone.lower.toFixed(6)), upper: Number(zone.upper.toFixed(6)),
      sizePct: Number(zone.sizePct.toFixed(4)), location, distancePct: Number(distancePct.toFixed(4)) };
  };
  return { bullish: describe(latestBySide.BULLISH), bearish: describe(latestBySide.BEARISH),
    detected: zones.length, minGapPct, note: "Three-candle price imbalance from closed XRP benchmark candles; contextual only, not an entry signal." };
}
function buildFvgSnapshot(points, price, now) {
  const frames = {};
  for (const [name, interval] of Object.entries({ "15s": 15000, "1m": 60000, "3m": 180000, "5m": 300000 })) {
    const candles = aggregateCandles(points, interval, now);
    frames[name] = { candleCount: candles.length, ...detectFairValueGap(candles, price) };
  }
  return { source: "CF Benchmarks XRP price samples", timeframes: frames };
}

function scoreZoneConfluence(side, price, fvg, supplyDemand, maxDistancePct = 0.10) {
  if (!(Number(price) > 0) || !["UP", "DOWN"].includes(side)) {
    return { score: 0, matched: [], reasons: [] };
  }
  const matches = [];
  const add = (family, timeframe, zone, allowedStates) => {
    if (!zone || !allowedStates.includes(zone.state)) return;
    const lower = Number(zone.lower), upper = Number(zone.upper);
    if (!(lower > 0) || !(upper >= lower)) return;
    const inside = price >= lower && price <= upper;
    const distancePct = inside ? 0 : Math.min(Math.abs(price / lower - 1), Math.abs(price / upper - 1)) * 100;
    if (distancePct > maxDistancePct) return;
    matches.push({ family, timeframe, lower, upper, state: zone.state, inside,
      distancePct: Number(distancePct.toFixed(4)) });
  };
  const fvgFrames = fvg && fvg.timeframes || {};
  for (const [timeframe, frame] of Object.entries(fvgFrames)) {
    add("FVG", timeframe, side === "UP" ? frame.bullish : frame.bearish, ["ACTIVE", "PARTIAL"]);
  }
  const sdFrames = supplyDemand && supplyDemand.timeframes || {};
  for (const [timeframe, frame] of Object.entries(sdFrames)) {
    add(side === "UP" ? "DEMAND" : "SUPPLY", timeframe,
      side === "UP" ? frame.demand : frame.supply, ["ACTIVE", "TESTED"]);
  }
  const families = [...new Set(matches.map(x => x.family))];
  const timeframes = [...new Set(matches.map(x => x.timeframe))];
  const score = Math.min(20, families.length * 9 + (timeframes.length > 1 ? 2 : 0));
  const reasons = families.map(family => {
    const count = matches.filter(x => x.family === family).length;
    const nearest = Math.min(...matches.filter(x => x.family === family).map(x => x.distancePct));
    return family + " " + side.toLowerCase() + "-side zone " +
      (matches.some(x => x.family === family && x.inside) ? "contains price" : "near price") +
      " (" + count + " timeframe" + (count === 1 ? "" : "s") + ", " + nearest.toFixed(3) + "% away)";
  });
  return { score, matched: matches, reasons, maxDistancePct };
}

function pointAtOrBefore(points, target) {
  for (let i = points.length - 1; i >= 0; i--) if (points[i].time <= target) return points[i];
  return null;
}

function detectEmaReclaim(values, emaValue, side) {
  if (!Array.isArray(values) || values.length < 2 || !finite(emaValue) ||
      !["UP", "DOWN"].includes(side)) return false;
  const previous = Number(values[values.length - 2]);
  const current = Number(values[values.length - 1]);
  if (!(previous > 0) || !(current > 0)) return false;
  return side === "UP" ? previous < Number(emaValue) && current >= Number(emaValue)
    : previous > Number(emaValue) && current <= Number(emaValue);
}

function detectLiquiditySweep(points, now = Date.now(), lookbackMs = 60000, sweepWindowMs = 10000, minSweepPct = 0.012) {
  const valid = (Array.isArray(points) ? points : []).filter(point =>
    finite(point.time) && finite(point.price) && Number(point.price) > 0 &&
    Number(point.time) <= now && Number(point.time) >= now - lookbackMs
  ).sort((a, b) => Number(a.time) - Number(b.time));
  const prior = valid.filter(point => Number(point.time) < now - sweepWindowMs);
  const recent = valid.filter(point => Number(point.time) >= now - sweepWindowMs);
  if (prior.length < 5 || recent.length < 3) return { side: null, bullish: false, bearish: false, reason: "INSUFFICIENT_WINDOW" };
  const swingHigh = Math.max(...prior.map(point => Number(point.price)));
  const swingLow = Math.min(...prior.map(point => Number(point.price)));
  const latest = Number(recent[recent.length - 1].price);
  const sweepHigh = swingHigh * (1 + minSweepPct / 100);
  const sweepLow = swingLow * (1 - minSweepPct / 100);
  const highPoint = recent.find(point => Number(point.price) >= sweepHigh);
  const lowPoint = recent.find(point => Number(point.price) <= sweepLow);
  const bearish = !!highPoint && latest < swingHigh;
  const bullish = !!lowPoint && latest > swingLow;
  if (bullish && (!bearish || Number(lowPoint.time) >= Number(highPoint.time))) {
    return { side: "UP", bullish: true, bearish: false, swingLevel: swingLow,
      extreme: Math.min(...recent.map(point => Number(point.price))),
      overshootPct: Number(((swingLow / Math.min(...recent.map(point => Number(point.price))) - 1) * 100).toFixed(5)),
      reclaimed: true, ageMs: Math.max(0, now - Number(lowPoint.time)), reason: "SELL-SIDE LIQUIDITY SWEPT AND RECLAIMED" };
  }
  if (bearish) {
    return { side: "DOWN", bullish: false, bearish: true, swingLevel: swingHigh,
      extreme: Math.max(...recent.map(point => Number(point.price))),
      overshootPct: Number(((Math.max(...recent.map(point => Number(point.price))) / swingHigh - 1) * 100).toFixed(5)),
      reclaimed: true, ageMs: Math.max(0, now - Number(highPoint.time)), reason: "BUY-SIDE LIQUIDITY SWEPT AND RECLAIMED" };
  }
  return { side: null, bullish: false, bearish: false, swingHigh, swingLow,
    reclaimed: false, reason: "NO_CONFIRMED_SWEEP" };
}
function buildPulseScalpSnapshot(history, now = Date.now(), strike = null, marketCloseTime = null, livePrice = null, mfiData = null) {
  const points = (Array.isArray(history) ? history : [])
    .filter(p => finite(p.time) && finite(p.price) && Number(p.price) > 0 && Number(p.time) <= now)
    .sort((a, b) => Number(a.time) - Number(b.time))
    .slice(-1200);
  if (finite(livePrice) && Number(livePrice) > 0) {
    const last = points[points.length - 1];
    if (!last || now > Number(last.time)) points.push({ time: now, price: Number(livePrice) });
  }
  const last = points[points.length - 1];
  const price = last ? Number(last.price) : null;
  const ageMs = last ? Math.max(0, now - Number(last.time)) : null;
  const mfiFrames = mfiData && mfiData.timeframes ? mfiData.timeframes : {};
  const mfiFeedLive = !!(mfiData && mfiData.status === "LIVE" && Number(mfiData.tradeAgeMs) <= 20000);
  const liveFrame = frame => ({ ...(frame || { value: null, ready: false }), ready: !!(mfiFeedLive && frame && frame.ready) });
  const mfi15s = liveFrame(mfiFrames["15s"]);
  const mfi1m = liveFrame(mfiFrames["1m"]);
  const mfi3m = liveFrame(mfiFrames["3m"]);
  const mfi5m = liveFrame(mfiFrames["5m"]);
  const fvgSummary = buildFvgSnapshot(points, price, now);
  const supplyDemandSummary = buildSupplyDemandSnapshot(points, price, now);
  const mfiSummary = { source: mfiData && mfiData.source || "Coinbase XRP-USD spot trades", status: mfiData && mfiData.status || "WARMING", tradeAgeMs: mfiData && mfiData.tradeAgeMs, timeframes: { "15s": mfi15s, "1m": mfi1m, "3m": mfi3m, "5m": mfi5m } };
  const empty = { sampledAt: new Date(now).toISOString(), price, dataAgeMs: ageMs, status: "WARMING",
    trend: "UNKNOWN", momentum15sPct: null, momentum60sPct: null, momentum3mPct: null,
    rsi14: null, mfi: mfiSummary, fvg: fvgSummary, supplyDemand: supplyDemandSummary, ema9: null, ema21: null, horizons: {}, reversal: { score: 0, state: "WARMING", side: null, reasons: [] },
    pullback: { score: 0, state: "WARMING", side: null, reasons: [] }, setup: "WAIT", setupSide: null,
    setupScore: 0, invalidation: null, strike: finite(strike) && Number(strike) > 0 ? Number(strike) : null,
    secondsLeft: finite(Date.parse(marketCloseTime || "")) ? Math.max(0, (Date.parse(marketCloseTime) - now) / 1000) : null };
  if (!price || points.length < 25 || ageMs > 5000) return { ...empty, reason: !price ? "Waiting for XRP benchmark samples" : ageMs > 5000 ? "XRP benchmark sample is stale" : "Collecting at least 25 one-second samples" };
  const values = points.map(p => Number(p.price));
  const r15Point = pointAtOrBefore(points, now - 15000);
  const r60Point = pointAtOrBefore(points, now - 60000);
  const r180Point = pointAtOrBefore(points, now - 180000);
  const r15 = r15Point && now - r15Point.time <= 22000 ? pct(price, Number(r15Point.price)) : null;
  const r60 = r60Point && now - r60Point.time <= 75000 ? pct(price, Number(r60Point.price)) : null;
  const r180 = r180Point && now - r180Point.time <= 210000 ? pct(price, Number(r180Point.price)) : null;
  const recent = values.slice(-90);
  const e9 = ema(recent, 9), e21 = ema(recent, 21), strengthRsi = rsi(values.slice(-40), 14);
  const trend = r60 !== null && e9 !== null && e21 !== null
    ? (r60 > 0.018 && e9 > e21 ? "UP" : r60 < -0.018 && e9 < e21 ? "DOWN" : "RANGE")
    : "UNKNOWN";
  const last3 = values.slice(-4);
  const risingNow = last3.length === 4 && last3[3] > last3[2] && last3[2] >= last3[1];
  const fallingNow = last3.length === 4 && last3[3] < last3[2] && last3[2] <= last3[1];
  const priorSwing = values.slice(-9, -2);
  const reclaimedHigh = priorSwing.length >= 4 && price > Math.max(...priorSwing);
  const brokeLow = priorSwing.length >= 4 && price < Math.min(...priorSwing);
  const liquiditySweep = detectLiquiditySweep(points, now);
  const reversal = { score: 0, state: "NONE", side: null, reasons: [] };
  if (r60 !== null && r15 !== null && r60 > 0.025 && r15 < -0.012) {
    reversal.side = "DOWN"; reversal.score += 30; reversal.reasons.push("short-term momentum opposes the prior up-move");
    if (mfi15s.ready && Number(mfi15s.value) >= 62) { reversal.score += 15; reversal.reasons.push("spot MFI(14) is elevated"); }
    if (brokeLow) { reversal.score += 30; reversal.reasons.push("micro swing low broken"); }
    if (fallingNow) { reversal.score += 25; reversal.reasons.push("downward follow-through"); }
    if (liquiditySweep.bearish) { reversal.score += 15; reversal.reasons.push("buy-side liquidity swept and reclaimed"); }
  } else if (r60 !== null && r15 !== null && r60 < -0.025 && r15 > 0.012) {
    reversal.side = "UP"; reversal.score += 30; reversal.reasons.push("short-term momentum opposes the prior down-move");
    if (mfi15s.ready && Number(mfi15s.value) <= 38) { reversal.score += 15; reversal.reasons.push("spot MFI(14) is depressed"); }
    if (reclaimedHigh) { reversal.score += 30; reversal.reasons.push("micro swing high reclaimed"); }
    if (risingNow) { reversal.score += 25; reversal.reasons.push("upward follow-through"); }
    if (liquiditySweep.bullish) { reversal.score += 15; reversal.reasons.push("sell-side liquidity swept and reclaimed"); }
  }
  if (reversal.side) {
    reversal.zoneConfluence = scoreZoneConfluence(reversal.side, price, fvgSummary, supplyDemandSummary);
    reversal.score += reversal.zoneConfluence.score;
    reversal.reasons.push(...reversal.zoneConfluence.reasons);
  }
  if (reversal.side && !(mfi15s.ready && ((reversal.side === "DOWN" && Number(mfi15s.value) >= 62) || (reversal.side === "UP" && Number(mfi15s.value) <= 38)))) {
    reversal.score = Math.min(reversal.score, 69);
    reversal.reasons.push("spot MFI confirmation is warming or not aligned");
  }
  const reversalStructureReady = reversal.side === "UP" ? (reclaimedHigh || liquiditySweep.bullish) :
    reversal.side === "DOWN" ? (brokeLow || liquiditySweep.bearish) : false;
  reversal.triggerReady = reversal.score >= 70 && mfi15s.ready && reversalStructureReady &&
    (reversal.side === "UP" ? Number(mfi15s.value) <= 38 && risingNow :
      reversal.side === "DOWN" ? Number(mfi15s.value) >= 62 && fallingNow : false);
  reversal.liquiditySweep = liquiditySweep;
  reversal.state = reversal.triggerReady ? "CONFIRMED STRUCTURE" : reversal.score >= 30 ? "EARLY WARNING" : "NONE";
  const pullback = { score: 0, state: "NONE", side: null, reasons: [] };
  const emaReclaimUp = detectEmaReclaim(values, e9, "UP");
  const emaReclaimDown = detectEmaReclaim(values, e9, "DOWN");
  if (trend === "UP" && r15 !== null && r15 < -0.008 && r15 > -0.12) {
    pullback.side = "UP"; pullback.score = 35; pullback.reasons.push("uptrend with a short counter-trend retracement");
    if (mfi15s.ready && Number(mfi15s.value) >= 55) { pullback.score += 25; pullback.reasons.push("spot MFI confirms positive money-flow bias"); }
    if (risingNow) { pullback.score += 25; pullback.reasons.push("buyers beginning to reclaim momentum"); }
    if (reclaimedHigh) { pullback.score += 20; pullback.reasons.push("micro swing high reclaimed"); }
    if (emaReclaimUp) { pullback.score += 15; pullback.reasons.push("EMA9 reclaimed after pullback"); }
  } else if (trend === "DOWN" && r15 !== null && r15 > 0.008 && r15 < 0.12) {
    pullback.side = "DOWN"; pullback.score = 35; pullback.reasons.push("downtrend with a short counter-trend bounce");
    if (mfi15s.ready && Number(mfi15s.value) <= 45) { pullback.score += 25; pullback.reasons.push("spot MFI confirms negative money-flow bias"); }
    if (fallingNow) { pullback.score += 25; pullback.reasons.push("sellers beginning to reclaim momentum"); }
    if (brokeLow) { pullback.score += 20; pullback.reasons.push("micro swing low broken"); }
    if (emaReclaimDown) { pullback.score += 15; pullback.reasons.push("EMA9 rejected after bounce"); }
  }
  if (pullback.side) {
    pullback.zoneConfluence = scoreZoneConfluence(pullback.side, price, fvgSummary, supplyDemandSummary);
    pullback.score += pullback.zoneConfluence.score;
    pullback.reasons.push(...pullback.zoneConfluence.reasons);
  }
  pullback.emaReclaim = pullback.side === "UP" ? emaReclaimUp : pullback.side === "DOWN" ? emaReclaimDown : false;
  const pullbackMfiAligned = pullback.side === "UP" ? mfi15s.ready && Number(mfi15s.value) >= 55 :
    pullback.side === "DOWN" ? mfi15s.ready && Number(mfi15s.value) <= 45 : true;
  if (pullback.side && !pullbackMfiAligned) {
    pullback.score = Math.min(pullback.score, 69);
    pullback.reasons.push("spot MFI confirmation is warming or not aligned");
  }
  // Pullback is a micro-reclaim inside the established 60s trend. The full
  // 15s return can remain counter-trend while that micro trigger forms.
  pullback.triggerReady = pullback.score >= 70 && pullbackMfiAligned &&
    (pullback.side === "UP" ? risingNow : pullback.side === "DOWN" ? fallingNow : false);
  pullback.state = pullback.triggerReady ? "TRIGGERED" : pullback.score >= 35 ? "SETTING UP" : "NONE";
  let setup = "WAIT", setupSide = null, setupScore = 0;
  if (reversal.triggerReady) { setup = "REVERSAL"; setupSide = reversal.side; setupScore = reversal.score; }
  else if (pullback.triggerReady) { setup = "PULLBACK"; setupSide = pullback.side; setupScore = pullback.score; }
  else if (reversal.score >= 30 || pullback.score >= 35) {
    setup = reversal.score >= pullback.score ? "REVERSAL WATCH" : "PULLBACK WATCH";
    setupSide = reversal.score >= pullback.score ? reversal.side : pullback.side;
    setupScore = Math.max(reversal.score, pullback.score);
  }
  const direction = value => value === null ? "UNKNOWN" : value > 0.008 ? "UP" : value < -0.008 ? "DOWN" : "FLAT";
  return { ...empty, status: "LIVE", price, dataAgeMs: ageMs, trend, momentum15sPct: r15, momentum60sPct: r60,
    momentum3mPct: r180, rsi14: strengthRsi, mfi: mfiSummary, fvg: fvgSummary, ema9: e9, ema21: e21,
    horizons: { "15s": { direction: direction(r15), returnPct: r15 }, "60s": { direction: direction(r60), returnPct: r60 },
      "3m": { direction: direction(r180), returnPct: r180 } },
    reversal, pullback, setup, setupSide, setupScore,
    invalidation: setupSide === "UP" ? Number(Math.min(...values.slice(-8)).toFixed(6))
      : setupSide === "DOWN" ? Number(Math.max(...values.slice(-8)).toFixed(6)) : null,
    strike: finite(strike) && Number(strike) > 0 ? Number(strike) : null,
    secondsLeft: finite(Date.parse(marketCloseTime || "")) ? Math.max(0, (Date.parse(marketCloseTime) - now) / 1000) : null,
    reason: setup === "WAIT" ? "No confirmed scalp setup; avoid forcing an entry" : "Heuristic setup score, not a calibrated win probability" };
}
module.exports = { buildPulseScalpSnapshot, scoreZoneConfluence, detectLiquiditySweep, detectEmaReclaim };
