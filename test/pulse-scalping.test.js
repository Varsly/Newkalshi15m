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
  const mfi = { status: "LIVE", timeframes: { "15s": { ready: true, value: 70 } } };
  const result = buildPulseScalpSnapshot(history, now, 0.606, null, history[239].price, mfi);
  assert.equal(result.reversal.side, "DOWN");
  assert.ok(result.reversal.score >= 70);
  assert.equal(result.setup, "REVERSAL");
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
