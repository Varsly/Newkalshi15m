"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildPulseScalpSnapshot } = require("../lib/pulse-scalping");

test("returns live multi-horizon snapshot and avoids future data", () => {
  const now = 1_800_000_000_000;
  const history = Array.from({ length: 240 }, (_, i) => ({
    time: now - (239 - i) * 1000,
    price: 0.60 + i * 0.00002
  }));
  const result = buildPulseScalpSnapshot(history, now, 0.604, new Date(now + 120000).toISOString(), 0.6048);
  assert.equal(result.status, "LIVE");
  assert.equal(result.horizons["15s"].direction, "UP");
  assert.equal(result.trend, "UP");
  assert.ok(Number.isFinite(result.setupScore));
});

test("stale or sparse data never produces a scalp setup", () => {
  const now = 1_800_000_000_000;
  const stale = buildPulseScalpSnapshot([{ time: now - 10000, price: 0.6 }], now, 0.6, null, 0.6);
  assert.equal(stale.status, "WARMING");
  assert.equal(stale.setup, "WAIT");
});

test("detects a reversal only after short-term pressure breaks the recent micro swing", () => {
  const now = 1_800_000_000_000;
  const history = Array.from({ length: 240 }, (_, i) => {
    const base = 0.60 + Math.min(i, 225) * 0.00003;
    const price = i < 225 ? base : 0.60 + 225 * 0.00003 - (i - 225) * 0.000025;
    return { time: now - (239 - i) * 1000, price };
  });
  const mfi = { status: "LIVE", tradeAgeMs: 500, timeframes: { "15s": { ready: true, value: 70 } } };
  const result = buildPulseScalpSnapshot(history, now, 0.606, null, history[239].price, mfi);
  assert.equal(result.reversal.side, "DOWN");
  assert.ok(result.reversal.score >= 70);
  assert.equal(result.setup, "REVERSAL");
  assert.equal(result.reversal.triggerReady, true);
});

test("reversal confirmation fails closed until real spot MFI is ready and aligned", () => {
  const now = 1_800_000_000_000;
  const history = Array.from({ length: 240 }, (_, i) => {
    const base = 0.60 + Math.min(i, 225) * 0.00003;
    const price = i < 225 ? base : 0.60 + 225 * 0.00003 - (i - 225) * 0.000025;
    return { time: now - (239 - i) * 1000, price };
  });
  const result = buildPulseScalpSnapshot(history, now, 0.606, null, history[239].price);
  assert.equal(result.reversal.side, "DOWN");
  assert.ok(result.reversal.score < 70);
  assert.match(result.reversal.reasons.join(" "), /MFI confirmation/);
});

test("pullback confirmation also requires fresh aligned spot MFI", () => {
  const now = 1_800_000_000_000;
  const history = Array.from({ length: 240 }, (_, i) => {
    let price = 0.60 + Math.min(i, 224) * 0.00003;
    if (i >= 225 && i <= 230) price = 0.60672 - (i - 224) * 0.0000167;
    if (i >= 231 && i <= 237) price = 0.60662;
    if (i === 238) price = 0.60664;
    if (i === 239) price = 0.60666;
    return { time: now - (239 - i) * 1000, price };
  });
  const warming = buildPulseScalpSnapshot(history, now, null, null, history[239].price);
  const ready = buildPulseScalpSnapshot(history, now, null, null, history[239].price,
    { status: "LIVE", tradeAgeMs: 500, timeframes: { "15s": { ready: true, value: 60 } } });
  assert.equal(warming.pullback.side, "UP");
  assert.ok(warming.pullback.score < 70);
  assert.equal(ready.pullback.state, "TRIGGERED");
  assert.equal(ready.pullback.triggerReady, true);
});

test("detects and reports a bullish fair value gap from closed 15-second candles", () => {
  const now = 1_800_000_000_000;
  const interval = 15000;
  const start = Math.floor(now / interval) * interval - 5 * interval;
  const levels = [0.6000, 0.6010, 0.6030, 0.6035, 0.6040];
  const history = [];
  for (let bar = 0; bar < levels.length; bar++) {
    for (let second = 0; second < 15; second++) {
      history.push({ time: start + bar * interval + second * 1000, price: levels[bar] });
    }
  }
  const result = buildPulseScalpSnapshot(history, now, null, null, 0.6042);
  const fvg = result.fvg.timeframes["15s"].bullish;
  assert.ok(fvg, "expected a bullish three-candle imbalance");
  assert.equal(fvg.side, "BULLISH");
  assert.equal(fvg.state, "ACTIVE");
  assert.ok(fvg.upper > fvg.lower);
});

test("reports supply and demand zones from confirmed pivot-base displacement", () => {
  const { detectZones } = require("../lib/supply-demand");
  const candles = [
    {time:1,open:101,high:102,low:100.5,close:101.5},
    {time:2,open:101.5,high:102.2,low:100.8,close:101.8},
    {time:3,open:101.8,high:102,low:100,close:100.4},
    {time:4,open:100.4,high:103,low:100.3,close:102.8},
    {time:5,open:102.8,high:104,low:102.5,close:103.8},
    {time:6,open:103.8,high:105,low:103.5,close:104.8},
    {time:7,open:104.8,high:105.1,low:104,close:104.5}
  ];
  const result = detectZones(candles, 104.5);
  assert.ok(result.demand);
  assert.equal(result.demand.side, "DEMAND");
  assert.ok(result.demand.upper > result.demand.lower);
});


test("FVG and supply/demand confluence adds bounded directional weight to Pulse", () => {
  const { scoreZoneConfluence } = require("../lib/pulse-scalping");
  const fvg = { timeframes: {
    "15s": { bullish: { lower: 0.599, upper: 0.600, state: "ACTIVE" } },
    "1m": { bullish: { lower: 0.598, upper: 0.6005, state: "PARTIAL" } },
    "3m": { bearish: { lower: 0.602, upper: 0.603, state: "ACTIVE" } }
  } };
  const sd = { timeframes: {
    "1m": { demand: { lower: 0.5995, upper: 0.6005, state: "ACTIVE" },
      supply: { lower: 0.602, upper: 0.603, state: "ACTIVE" } },
    "3m": { demand: { lower: 0.599, upper: 0.6008, state: "TESTED" },
      supply: { lower: 0.602, upper: 0.603, state: "BROKEN" } }
  } };
  const up = scoreZoneConfluence("UP", 0.6001, fvg, sd);
  assert.equal(up.score, 20);
  assert.ok(up.reasons.some(x => x.includes("FVG")));
  assert.ok(up.reasons.some(x => x.includes("DEMAND")));
  assert.ok(up.matched.every(x => x.distancePct <= 0.10));
  const down = scoreZoneConfluence("DOWN", 0.6025, fvg, sd);
  assert.equal(down.score, 20);
  assert.ok(down.matched.every(x => x.family === "FVG" || x.family === "SUPPLY"));
  const far = scoreZoneConfluence("UP", 0.6100, fvg, sd);
  assert.equal(far.score, 0);
});


test("detects sell-side liquidity sweep only after price reclaims the prior swing low", () => {
  const { detectLiquiditySweep } = require("../lib/pulse-scalping");
  const now = 60000;
  const points = Array.from({ length: 50 }, (_, i) => ({
    time: i * 1000, price: 100 + (i % 5) * 0.02
  }));
  points.push(
    { time: 51000, price: 100.05 },
    { time: 53000, price: 99.90 },
    { time: 56000, price: 100.12 }
  );
  const result = detectLiquiditySweep(points, now);
  assert.equal(result.side, "UP");
  assert.equal(result.bullish, true);
  assert.equal(result.reclaimed, true);
  assert.match(result.reason, /SELL-SIDE/);
});

test("detects buy-side liquidity sweep after price falls back below the prior swing high", () => {
  const { detectLiquiditySweep } = require("../lib/pulse-scalping");
  const now = 60000;
  const points = Array.from({ length: 50 }, (_, i) => ({
    time: i * 1000, price: 100 + (i % 5) * 0.02
  }));
  points.push(
    { time: 51000, price: 100.05 },
    { time: 53000, price: 100.20 },
    { time: 56000, price: 100.06 }
  );
  const result = detectLiquiditySweep(points, now);
  assert.equal(result.side, "DOWN");
  assert.equal(result.bearish, true);
  assert.equal(result.reclaimed, true);
  assert.match(result.reason, /BUY-SIDE/);
});

test("does not label an unreclaimed breakout as a liquidity sweep", () => {
  const { detectLiquiditySweep } = require("../lib/pulse-scalping");
  const now = 60000;
  const points = Array.from({ length: 50 }, (_, i) => ({
    time: i * 1000, price: 100 + (i % 5) * 0.02
  }));
  points.push(
    { time: 51000, price: 100.05 },
    { time: 53000, price: 100.20 },
    { time: 56000, price: 100.25 }
  );
  const result = detectLiquiditySweep(points, now);
  assert.equal(result.side, null);
  assert.equal(result.reclaimed, false);
});

test("requires enough prior and recent samples before classifying a sweep", () => {
  const { detectLiquiditySweep } = require("../lib/pulse-scalping");
  const result = detectLiquiditySweep([
    { time: 55000, price: 100 },
    { time: 56000, price: 99.9 },
    { time: 59000, price: 100.1 }
  ], 60000);
  assert.equal(result.side, null);
  assert.equal(result.reason, "INSUFFICIENT_WINDOW");
});


test("detects bullish EMA9 reclaim after a pullback", () => {
  const { detectEmaReclaim } = require("../lib/pulse-scalping");
  assert.equal(detectEmaReclaim([100, 99.9, 100.1], 100, "UP"), true);
  assert.equal(detectEmaReclaim([100.1, 99.9, 100.1], 100, "UP"), true);
});

test("detects bearish EMA9 rejection after a counter-trend bounce", () => {
  const { detectEmaReclaim } = require("../lib/pulse-scalping");
  assert.equal(detectEmaReclaim([100, 100.1, 99.9], 100, "DOWN"), true);
  assert.equal(detectEmaReclaim([99.9, 100.1, 99.9], 100, "DOWN"), true);
});

test("does not confirm an EMA reclaim without a cross or valid direction", () => {
  const { detectEmaReclaim } = require("../lib/pulse-scalping");
  assert.equal(detectEmaReclaim([100.1, 100.2], 100, "UP"), false);
  assert.equal(detectEmaReclaim([99.9, 99.8], 100, "DOWN"), false);
  assert.equal(detectEmaReclaim([99.9, 100.1], 100, "SIDEWAYS"), false);
});
