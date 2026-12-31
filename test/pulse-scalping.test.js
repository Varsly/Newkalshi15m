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
