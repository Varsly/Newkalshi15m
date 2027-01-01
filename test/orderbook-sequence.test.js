"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { classifyOrderbookDelta, shouldAcceptOrderbookSnapshot } = require("../lib/orderbook-sequence");

test("does not advance through deltas while the book is unsynchronized", () => {
  assert.equal(classifyOrderbookDelta(103, 102, false), "unsynced");
});

test("accepts the next contiguous orderbook delta", () => {
  assert.equal(classifyOrderbookDelta(101, 100), "next");
});
test("detects a missing orderbook delta", () => {
  assert.equal(classifyOrderbookDelta(102, 100), "gap");
});
test("ignores duplicate or out-of-order deltas", () => {
  assert.equal(classifyOrderbookDelta(100, 100), "stale");
  assert.equal(classifyOrderbookDelta(99, 100), "stale");
});
test("requires a snapshot before accepting the first delta", () => {
  assert.equal(classifyOrderbookDelta(1, null), "missing_baseline");
});
test("accepts current or newer snapshots but rejects stale snapshots", () => {
  assert.equal(shouldAcceptOrderbookSnapshot(100, null), true);
  assert.equal(shouldAcceptOrderbookSnapshot(101, 100), true);
  assert.equal(shouldAcceptOrderbookSnapshot(100, 100), true);
  assert.equal(shouldAcceptOrderbookSnapshot(99, 100), false);
});
