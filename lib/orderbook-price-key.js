"use strict";

// Kalshi snapshots and deltas can serialize the same fixed-point price with
// different trailing-zero precision. Use one canonical key so a delta updates
// the snapshot level instead of creating a second, stale level at the same price.
function normalizeOrderbookPriceKey(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const price = Number(value);
  if (!Number.isFinite(price) || price < 0 || price > 1) return null;
  return price.toFixed(4);
}

module.exports = { normalizeOrderbookPriceKey };
