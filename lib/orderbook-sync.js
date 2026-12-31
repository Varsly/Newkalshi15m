"use strict";

// Sequence synchronization and quote tradability are separate concerns.
// A crossed quote must block entries, but it must not stop ordered deltas
// from being applied: those deltas may be exactly what repairs the cross.
function createOrderbookSyncState() {
  let ready = false;
  return {
    reset() { ready = false; },
    snapshotApplied() { ready = true; },
    canApplyDelta() { return ready; },
    isReady() { return ready; }
  };
}

module.exports = { createOrderbookSyncState };
