"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { calculateIndicatorAccuracy } = require("../lib/indicator-accuracy");

test("spot MFI accuracy only includes rows with Coinbase provenance", () => {
  const rows = [
    { outcomes: { "15s": { actual: "UP" } }, spotMfi15s: 70, spotMfiSource: "coinbase-spot-xrp-usd-v1" },
    { outcomes: { "15s": { actual: "DOWN" } }, spotMfi15s: 80, spotMfiSource: "coinbase-spot-xrp-usd-v1" },
    { outcomes: { "15s": { actual: "DOWN" } }, spotMfi15s: 20, mfiSource: "kalshi-contract-yes-v1" },
    { outcomes: { "15s": { actual: "UP" } }, spotMfi15s: null, spotMfiSource: "coinbase-spot-xrp-usd-v1" },
    { outcomes: { "15s": { actual: "FLAT" } }, spotMfi15s: 90, spotMfiSource: "coinbase-spot-xrp-usd-v1" }
  ];
  assert.deepEqual(calculateIndicatorAccuracy(rows, "15s", "spotMfi15s", "coinbase-spot-xrp-usd-v1"),
    { samples: 2, correct: 1, accuracyPct: 50, rule: "Above or equal to 50 = UP; below 50 = DOWN; flat outcomes excluded." });
});

test("contract MFI accuracy remains isolated from spot MFI", () => {
  const rows = [
    { outcomes: { "60s": { actual: "UP" } }, mfi1m: 65, mfiSource: "kalshi-contract-yes-v1" },
    { outcomes: { "60s": { actual: "DOWN" } }, mfi1m: 35, mfiSource: "kalshi-contract-yes-v1" },
    { outcomes: { "60s": { actual: "UP" } }, mfi1m: 80, mfiSource: "coinbase-spot-xrp-usd-v1" }
  ];
  assert.equal(calculateIndicatorAccuracy(rows, "60s", "mfi1m", "kalshi-contract-yes-v1").samples, 2);
  assert.equal(calculateIndicatorAccuracy(rows, "60s", "mfi1m", "kalshi-contract-yes-v1").accuracyPct, 100);
});
