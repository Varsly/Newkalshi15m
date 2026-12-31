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
