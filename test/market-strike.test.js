"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { resolveMarketStrike } = require("../lib/market-strike");

test("extracts a positive numeric Kalshi floor_strike", () => {
  assert.deepEqual(resolveMarketStrike({ floor_strike: 0.7821 }), { strike: 0.7821, source: "floor_strike", reason: null });
});
test("normalizes a numeric string floor_strike", () => {
  assert.deepEqual(resolveMarketStrike({ floor_strike: "0.7821" }), { strike: 0.7821, source: "floor_strike", reason: null });
});
test("does not invent a strike when floor_strike is absent", () => {
  assert.deepEqual(resolveMarketStrike({ ticker: "KXXRP15M-TEST" }), { strike: null, source: "floor_strike", reason: "floor-strike-missing" });
});
test("rejects zero, negative, and malformed strikes", () => {
  for (const floor_strike of [0, -1, "bad", NaN]) {
    assert.equal(resolveMarketStrike({ floor_strike }).strike, null);
    assert.equal(resolveMarketStrike({ floor_strike }).reason, "floor-strike-invalid");
  }
});
test("rejects a missing market record", () => {
  assert.equal(resolveMarketStrike(null).reason, "market-record-missing");
});
