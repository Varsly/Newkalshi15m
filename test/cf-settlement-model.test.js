"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildCfSettlementProjection, scoreCfSettlementProjections } = require("../lib/cf-settlement-model");

test("CF settlement challenger uses the official rolling average and strike", () => {
  const result = buildCfSettlementProjection({
    price: 2.12, strike: 2.10, settlementAverage: 2.11,
    settlementAverageAgeMs: 900, settlementAverageWindowSize: 60,
    openingAverage: 2.10, secondsLeft: 300,
    return30sPct: 0.02, return90sPct: 0.03, volatility30sPct: 0.001
  });
  assert.equal(result.status, "RESEARCH_ONLY_UNCALIBRATED");
  assert.equal(result.settlementAverageUsed, true);
  assert.equal(result.rollingAverage, 2.11);
  assert.equal(result.openingAverageVsStrikePct, 0);
  assert.ok(result.yesProbability > 50);
});

test("CF challenger fails closed when the average is stale or incomplete", () => {
  const result = buildCfSettlementProjection({
    price: 2.12, strike: 2.10, settlementAverage: 2.11,
    settlementAverageAgeMs: 9000, settlementAverageWindowSize: 60,
    secondsLeft: 300
  });
  assert.equal(result.status, "WAIT");
  assert.equal(result.yesProbability, null);
  assert.equal(result.settlementAverageUsed, false);
});

test("CF challenger scorecard uses one observation per market near five minutes", () => {
  const rows = [
    { ticker: "A", result: "yes", cfSettlementProjection: { secondsLeft: 305, yesProbability: 80, direction: "YES" } },
    { ticker: "A", result: "yes", cfSettlementProjection: { secondsLeft: 330, yesProbability: 20, direction: "NO" } },
    { ticker: "B", result: "no", cfSettlementProjection: { secondsLeft: 500, yesProbability: 20, direction: "NO" } }
  ];
  const result = scoreCfSettlementProjections(rows);
  assert.equal(result.resolvedMarkets, 2);
  assert.equal(result.sampledMarkets, 1);
  assert.equal(result.coveragePct, 50);
  assert.equal(result.brierScore, 0.04);
  assert.equal(result.accuracyPct, 100);
});
