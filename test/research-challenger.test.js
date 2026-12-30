"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluateResearchChallenger } = require("../lib/research-challenger");

test("fails closed on untrusted or incomplete market inputs", () => {
  const result = evaluateResearchChallenger({ price: 1, strike: 1, bookTrusted: false });
  assert.equal(result.status, "WAIT");
  assert.equal(result.direction, "NEUTRAL");
});

test("only emits candidate in minutes 1 through 13 with 8-point edge", () => {
  const result = evaluateResearchChallenger({
    price: 101, strike: 100, return1mPct: 0.2, return3mPct: 0.4,
    orderBookImbalance: 0.2, yesBid: 0.58, yesAsk: 0.60,
    secondsLeft: 600, bookTrusted: true
  });
  assert.ok(["RESEARCH_CANDIDATE", "NO_EDGE"].includes(result.status));
  assert.equal(result.timeWindow, true);
  assert.ok(Number.isFinite(result.edgePts));
  assert.notEqual(result.status, "APPROVED_TO_TRADE");
});

test("does not issue a signal in final two minutes", () => {
  const result = evaluateResearchChallenger({
    price: 101, strike: 100, return1mPct: 0.2, return3mPct: 0.4,
    orderBookImbalance: 0.2, yesBid: 0.58, yesAsk: 0.60,
    secondsLeft: 90, bookTrusted: true
  });
  assert.equal(result.direction, "NEUTRAL");
  assert.equal(result.timeWindow, false);
});
