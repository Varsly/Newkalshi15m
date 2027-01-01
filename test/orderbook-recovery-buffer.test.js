"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { bufferOrderbookDelta, replayBufferedOrderbookDeltas } = require("../lib/orderbook-recovery-buffer");

test("buffers deltas in sequence order and deduplicates repeated sequence numbers", () => {
  const a = { seq: 103 }, b = { seq: 101 }, c = { seq: 102 };
  const buffer = bufferOrderbookDelta(bufferOrderbookDelta(bufferOrderbookDelta([], a), b), c);
  assert.deepEqual(buffer.map(x => x.seq), [101, 102, 103]);
  assert.equal(bufferOrderbookDelta(buffer, { seq: 102 }).length, 3);
});

test("replays a contiguous tail after a replacement snapshot", () => {
  const result = replayBufferedOrderbookDeltas(100, [{ seq: 102 }, { seq: 101 }, { seq: 99 }]);
  assert.equal(result.complete, true);
  assert.equal(result.lastSeq, 102);
  assert.deepEqual(result.applied.map(x => x.seq), [101, 102]);
  assert.deepEqual(result.remaining, []);
});

test("keeps the book untrusted when buffered deltas still contain a sequence hole", () => {
  const result = replayBufferedOrderbookDeltas(100, [{ seq: 101 }, { seq: 103 }, { seq: 104 }]);
  assert.equal(result.complete, false);
  assert.equal(result.lastSeq, 101);
  assert.equal(result.missingSeq, 102);
  assert.deepEqual(result.applied.map(x => x.seq), [101]);
  assert.deepEqual(result.remaining.map(x => x.seq), [103, 104]);
});

test("snapshot can catch up past buffered deltas without replaying them twice", () => {
  const result = replayBufferedOrderbookDeltas(105, [{ seq: 101 }, { seq: 104 }, { seq: 106 }]);
  assert.equal(result.complete, true);
  assert.equal(result.lastSeq, 106);
  assert.deepEqual(result.applied.map(x => x.seq), [106]);
});

test("buffer is bounded and ignores invalid sequence numbers", () => {
  let buffer = [];
  for (let seq = 1; seq <= 5; seq++) buffer = bufferOrderbookDelta(buffer, { seq }, 3);
  buffer = bufferOrderbookDelta(buffer, { seq: "bad" }, 3);
  assert.deepEqual(buffer.map(x => x.seq), [3, 4, 5]);
});
