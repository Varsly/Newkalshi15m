"use strict";

function classifyOrderbookDelta(incomingSeq, lastSeq, isSynchronized = true) {
  // While awaiting a replacement snapshot, do not advance the sequence
  // watermark with deltas that cannot be applied to the local book.
  if (!isSynchronized) return "unsynced";
  const incoming = Number(incomingSeq);
  const last = lastSeq === null || lastSeq === undefined ? null : Number(lastSeq);
  if (!Number.isSafeInteger(incoming) || incoming <= 0) return "invalid";
  if (last === null) return "missing_baseline";
  if (!Number.isSafeInteger(last) || last <= 0) return "missing_baseline";
  if (incoming <= last) return "stale";
  return incoming === last + 1 ? "next" : "gap";
}

// A get_snapshot response can arrive after later deltas have already been
// delivered. Never roll the subscription sequence backwards with an older
// snapshot; keep the book blocked and request a newer replacement.
function shouldAcceptOrderbookSnapshot(incomingSeq, lastSeq) {
  const incoming = Number(incomingSeq);
  const last = lastSeq === null || lastSeq === undefined ? null : Number(lastSeq);
  if (!Number.isSafeInteger(incoming) || incoming <= 0) return false;
  if (last === null) return true;
  return Number.isSafeInteger(last) && last > 0 && incoming >= last;
}

module.exports = { classifyOrderbookDelta, shouldAcceptOrderbookSnapshot };
