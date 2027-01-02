"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildCfSettlementProjection, resolveCfSettlementOutcomes, scoreCfSettlementProjections } = require("../lib/cf-settlement-model");

test("CF settlement challenger uses the official rolling average and strike", () => {
  const result = buildCfSettlementProjection({
    price: 2.12, strike: 2.10, settlementAverage: 2.11,
    settlementAverageAgeMs: 900, settlementAverageWindowSize: 1, settlementAverageWindowDurationMs: 60000,
    openingAverage: 2.105, secondsLeft: 300,
    return30sPct: 0.02, return90sPct: 0.03, perSecondRmsPct: 0.001
  });
  assert.equal(result.status, "RESEARCH_ONLY_UNCALIBRATED");
  assert.equal(result.modelVersion, "cf-opening-to-close-v2");
  assert.equal(result.settlementAverageUsed, true);
  assert.equal(result.rollingAverage, 2.11);
  assert.ok(Math.abs(result.openingAverageVsStrikePct - 0.23810) < 0.0001);
  assert.ok(Math.abs(result.rollingVsOpeningPct - 0.23753) < 0.0001);
  assert.ok(Math.abs(result.averageDistancePct - 0.23753) < 0.0001);
  assert.ok(Math.abs(result.strikeDistancePct - 0.47619) < 0.0001);
  assert.match(result.openingReferenceStatus, /AVAILABLE/);
  assert.ok(result.yesProbability > 50);
});

test("CF challenger fails closed when the average is stale or incomplete", () => {
  const result = buildCfSettlementProjection({
    price: 2.12, strike: 2.10, settlementAverage: 2.11,
    settlementAverageAgeMs: 9000, settlementAverageWindowSize: 1, settlementAverageWindowDurationMs: 60000,
    secondsLeft: 300
  });
  assert.equal(result.status, "WAIT");
  assert.equal(result.yesProbability, null);
  assert.equal(result.settlementAverageUsed, false);
});

test("CF challenger refuses a rolling average that does not cover a full minute", () => {
  const result = buildCfSettlementProjection({
    price: 2.12, strike: 2.10, settlementAverage: 2.11,
    settlementAverageAgeMs: 900, settlementAverageWindowSize: 1,
    settlementAverageWindowDurationMs: 1000,
    secondsLeft: 300, perSecondRmsPct: 0.001
  });
  assert.equal(result.status, "WAIT");
  assert.equal(result.yesProbability, null);
});

test("CF challenger scorecard uses one observation per market near five minutes", () => {
  const rows = [
    { ticker: "A", result: "yes", settlement: { ruleVersion: "cf-opening-average-v2" }, cfSettlementProjection: { secondsLeft: 305, yesProbability: 80, direction: "YES" } },
    { ticker: "A", result: "yes", settlement: { ruleVersion: "cf-opening-average-v2" }, cfSettlementProjection: { secondsLeft: 330, yesProbability: 20, direction: "NO" } },
    { ticker: "B", result: "no", settlement: { ruleVersion: "cf-opening-average-v2" }, cfSettlementProjection: { secondsLeft: 500, yesProbability: 20, direction: "NO" } },
    { ticker: "LEGACY", result: "yes", cfSettlementProjection: { secondsLeft: 300, yesProbability: 99, direction: "YES" } }
  ];
  const result = scoreCfSettlementProjections(rows);
  assert.equal(result.resolvedMarkets, 2);
  assert.equal(result.sampledMarkets, 1);
  assert.equal(result.coveragePct, 50);
  assert.equal(result.brierScore, 0.04);
  assert.equal(result.accuracyPct, 100);
});

test("official CF final-minute average resolves every forecast for that ticker with tie YES", () => {
  const rows = [
    { ticker: "A", result: null },
    { ticker: "A", result: null },
    { ticker: "B", result: null }
  ];
  const changed = resolveCfSettlementOutcomes(rows, "A", {
    finalMinuteComplete: true, finalVsOpening: 0, finalVsStrike: -0.01,
    strike: 2.1, opening60s: { value: 2.1 }, finalMinute15m: { value: 2.1 }
  });
  assert.equal(changed, 2);
  assert.equal(rows[0].result, "yes");
  assert.equal(rows[1].result, "yes");
  assert.equal(rows[2].result, null);
  assert.equal(rows[0].settlement.tieRule, "YES");
});

test("CF settlement resolver refuses incomplete or missing settlement data", () => {
  const rows = [{ ticker: "A", result: null }];
  assert.equal(resolveCfSettlementOutcomes(rows, "A", {
    finalMinuteComplete: false, finalVsOpening: 0.01
  }), 0);
  assert.equal(rows[0].result, null);
});

test("CF challenger exposes missing opening reference without inventing one", () => {
  const result = buildCfSettlementProjection({
    price: 2.12, strike: 2.10, settlementAverage: 2.11,
    settlementAverageAgeMs: 900, settlementAverageWindowSize: 60,
    settlementAverageWindowDurationMs: 60000,
    secondsLeft: 300, perSecondRmsPct: 0.001
  });
  assert.equal(result.status, "WAIT");
  assert.equal(result.yesProbability, null);
  assert.equal(result.openingAverage, undefined);
  assert.equal(result.settlementAverageUsed, false);
  assert.match(result.reason, /opening 60-second CF average/);
});

test("CF settlement grading uses opening average even when strike cross-check disagrees", () => {
  const rows = [{ ticker: "A", result: null }];
  const changed = resolveCfSettlementOutcomes(rows, "A", {
    finalMinuteComplete: true,
    finalVsOpening: -0.0001,
    finalVsStrike: 0.0002,
    opening60s: { value: 2.10 },
    finalMinute15m: { value: 2.0999 },
    strike: 2.0997,
    openingVsStrike: 0.0003
  });
  assert.equal(changed, 1);
  assert.equal(rows[0].result, "no");
  assert.equal(rows[0].settlement.ruleVersion, "cf-opening-average-v2");
});
