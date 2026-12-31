"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildPulseReplay } = require("../lib/pulse-replay");

test("replays using first observed tick at or just after horizon", () => {
  const start = 1_800_000_000_000;
  const journal = [{ sampledAt: new Date(start).toISOString(), price: 1, direction15s: "UP", direction60s: "UP", setup: "PULLBACK", setupSide: "UP" }];
  const history = Array.from({ length: 61 }, (_, i) => ({ time: start + i * 1000, price: 1 + i * 0.0001 }));
  const result = buildPulseReplay(journal, history);
  assert.equal(result.horizons["15s"].resolved, 1);
  assert.equal(result.horizons["15s"].accuracyPct, 100);
  assert.equal(result.horizons["60s"].resolved, 1);
  assert.equal(result.horizons["60s"].avgFavorablePct > 0, true);
  assert.equal(result.horizons["15s"].setupAccuracy.PULLBACK.decisive, 1);
  assert.equal(result.setups.PULLBACK.count, 1);
});

test("resolves sparse timestamps within tolerance and reports endpoint delay", () => {
  const start = 1_800_000_000_000;
  const journal = [{ sampledAt: new Date(start).toISOString(), price: 100, direction15s: "UP", direction60s: "UP", setup: "REVERSAL" }];
  const history = [{time:start,price:100},{time:start+16000,price:101},{time:start+62000,price:102}];
  const result = buildPulseReplay(journal, history);
  assert.equal(result.horizons["15s"].resolved, 1);
  assert.equal(result.horizons["15s"].meanEndpointDelayMs, 1000);
  assert.equal(result.horizons["60s"].resolved, 1);
  assert.equal(result.horizons["15s"].setupAccuracy.REVERSAL.correct, 1);
});

test("does not resolve snapshots without a complete future horizon", () => {
  const start = 1_800_000_000_000;
  const journal = [{ sampledAt: new Date(start).toISOString(), price: 1, direction15s: "DOWN", direction60s: "UP", setup: "WAIT" }];
  const history = Array.from({ length: 10 }, (_, i) => ({ time: start + i * 1000, price: 1 }));
  const result = buildPulseReplay(journal, history);
  assert.equal(result.horizons["15s"].resolved, 0);
  assert.equal(result.horizons["60s"].resolved, 0);
  assert.equal(result.horizons["15s"].unresolvedNoFutureTick, 1);
});

test("rejects a horizon endpoint that arrives outside the lateness tolerance", () => {
  const start = 1_800_000_000_000;
  const journal = [{ sampledAt: new Date(start).toISOString(), price: 1, direction15s: "UP", direction60s: "UP" }];
  const history = [{time:start,price:1},{time:start+20000,price:1.1}];
  const result = buildPulseReplay(journal, history);
  assert.equal(result.horizons["15s"].resolved, 0);
  assert.equal(result.horizons["15s"].unresolvedEndpointTooLate, 1);
});
