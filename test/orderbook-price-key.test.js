"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeOrderbookPriceKey } = require("../lib/orderbook-price-key");

test("normalizes equivalent decimal representations to the same key", () => {
  assert.equal(normalizeOrderbookPriceKey("0.6500"), "0.6500");
  assert.equal(normalizeOrderbookPriceKey("0.65"), "0.6500");
  assert.equal(normalizeOrderbookPriceKey(0.65), "0.6500");
});

test("preserves distinct valid prices", () => {
  assert.notEqual(normalizeOrderbookPriceKey("0.6500"), normalizeOrderbookPriceKey("0.6499"));
});

test("rejects invalid or out-of-range prices", () => {
  for (const value of [null, "", "nope", NaN, -0.01, 1.01, Infinity]) {
    assert.equal(normalizeOrderbookPriceKey(value), null);
  }
});
