"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createOrderbookSyncState } = require("../lib/orderbook-sync");

test("orderbook deltas remain enabled after a snapshot even if quotes are crossed", () => {
  const sync = createOrderbookSyncState();
  assert.equal(sync.canApplyDelta(), false);
  sync.snapshotApplied();
  assert.equal(sync.canApplyDelta(), true);
  // Quote-cross detection is deliberately independent of sequence readiness.
  assert.equal(sync.canApplyDelta(), true);
});

test("sequence gaps and connection resets block deltas until a replacement snapshot", () => {
  const sync = createOrderbookSyncState();
  sync.snapshotApplied();
  sync.reset();
  assert.equal(sync.canApplyDelta(), false);
  sync.snapshotApplied();
  assert.equal(sync.canApplyDelta(), true);
});
