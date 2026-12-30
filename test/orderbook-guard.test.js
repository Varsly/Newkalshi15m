"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { inspectBinaryBook } = require("../lib/orderbook-guard");

test("accepts a complete non-crossed binary book", () => {
  const result = inspectBinaryBook(0.45, 0.54);
  assert.equal(result.status, "clean");
  assert.equal(result.tradable, true);
  assert.equal(result.combinedBid, 0.99);
});
test("classifies small crosses separately without calling them tradable", () => {
  const result = inspectBinaryBook(0.501, 0.5);
  assert.equal(result.status, "crossed_minor");
  assert.equal(result.tradable, false);
});
test("classifies larger crosses as severe", () => {
  const result = inspectBinaryBook(0.51, 0.50);
  assert.equal(result.status, "crossed_severe");
  assert.equal(result.tradable, false);
});
test("rejects incomplete or invalid quotes", () => {
  assert.equal(inspectBinaryBook(null, 0.5).status, "incomplete");
  assert.equal(inspectBinaryBook("bad", 0.5).status, "incomplete");
});
