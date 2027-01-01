"use strict";

const MAX_BUFFERED_ORDERBOOK_DELTAS = 1000;

function bufferOrderbookDelta(buffer, message, maxEntries = MAX_BUFFERED_ORDERBOOK_DELTAS) {
  const current = Array.isArray(buffer) ? buffer : [];
  const seq = Number(message && message.seq);
  if (!Number.isSafeInteger(seq) || seq <= 0) return current;
  if (current.some(item => Number(item.seq) === seq)) return current;
  const next = [...current, message].sort((a, b) => Number(a.seq) - Number(b.seq));
  return next.length > maxEntries ? next.slice(next.length - maxEntries) : next;
}

// Rebuild the sequence tail after a snapshot. Only contiguous deltas may be
// replayed; any remaining hole keeps the book untrusted and requires another snapshot.
function replayBufferedOrderbookDeltas(snapshotSeq, buffered) {
  let lastSeq = Number(snapshotSeq);
  if (!Number.isSafeInteger(lastSeq) || lastSeq <= 0) {
    return { complete: false, lastSeq: null, applied: [], remaining: Array.isArray(buffered) ? buffered : [] };
  }
  const ordered = (Array.isArray(buffered) ? buffered : [])
    .filter(item => Number.isSafeInteger(Number(item.seq)) && Number(item.seq) > lastSeq)
    .slice()
    .sort((a, b) => Number(a.seq) - Number(b.seq));
  const applied = [];
  for (let i = 0; i < ordered.length; i++) {
    const seq = Number(ordered[i].seq);
    if (seq <= lastSeq) continue;
    if (seq !== lastSeq + 1) {
      return { complete: false, lastSeq, applied, remaining: ordered.slice(i), missingSeq: lastSeq + 1 };
    }
    applied.push(ordered[i]);
    lastSeq = seq;
  }
  return { complete: true, lastSeq, applied, remaining: [] };
}

module.exports = { bufferOrderbookDelta, replayBufferedOrderbookDeltas, MAX_BUFFERED_ORDERBOOK_DELTAS };
