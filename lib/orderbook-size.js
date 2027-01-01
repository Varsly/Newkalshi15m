"use strict";

// Kalshi book sizes are materially larger than this. Ignore IEEE-754 residue
// left by repeated decimal deltas, but retain all real exchange-sized depth.
const ORDERBOOK_SIZE_EPSILON = 1e-8;

function isMaterialOrderbookSize(value) {
  const size = Number(value);
  return Number.isFinite(size) && size > ORDERBOOK_SIZE_EPSILON;
}

module.exports = { ORDERBOOK_SIZE_EPSILON, isMaterialOrderbookSize };
