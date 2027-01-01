"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { isMaterialOrderbookSize } = require("../lib/orderbook-size");

test("rejects floating-point residue from decimal delta arithmetic", () => {
  assert.equal(isMaterialOrderbookSize(1.1368683772161603e-13), false);
  assert.equal(isMaterialOrderbookSize(5.684341886080802e-15), false);
});

test("retains valid exchange depth", () => {
  assert.equal(isMaterialOrderbookSize(0.01), true);
  assert.equal(isMaterialOrderbookSize(1), true);
});

test("rejects zero, negative, and non-finite sizes", () => {
  assert.equal(isMaterialOrderbookSize(0), false);
  assert.equal(isMaterialOrderbookSize(-1), false);
  assert.equal(isMaterialOrderbookSize(Number.NaN), false);
  assert.equal(isMaterialOrderbookSize(Number.POSITIVE_INFINITY), false);
});
