"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { snapshotRetryDelay } = require("../lib/orderbook-recovery");

test("snapshot request is immediately eligible before the first request", () => {
  assert.equal(snapshotRetryDelay(20000, 0, 15000), 0);
  assert.equal(snapshotRetryDelay(20000, null, 15000), 0);
});

test("snapshot retry delay respects the remaining cooldown", () => {
  assert.equal(snapshotRetryDelay(21000, 20000, 15000), 14000);
  assert.equal(snapshotRetryDelay(34999, 20000, 15000), 1);
});

test("snapshot retry becomes eligible at and after the cooldown boundary", () => {
  assert.equal(snapshotRetryDelay(35000, 20000, 15000), 0);
  assert.equal(snapshotRetryDelay(36000, 20000, 15000), 0);
});

test("invalid clock or interval values do not create an unbounded timer", () => {
  assert.equal(snapshotRetryDelay(NaN, 20000, 15000), 0);
  assert.equal(snapshotRetryDelay(21000, 20000, -1), 0);
});
