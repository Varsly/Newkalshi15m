"use strict";

// Kalshi XRP 15-minute markets publish the official target in floor_strike.
// Never infer a strike from a ticker, current XRP price, or unrelated fields.
function resolveMarketStrike(market) {
  if (!market || typeof market !== "object") return { strike: null, source: null, reason: "market-record-missing" };
  const raw = market.floor_strike;
  if (raw === null || raw === undefined || raw === "") return { strike: null, source: "floor_strike", reason: "floor-strike-missing" };
  const strike = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(strike) || strike <= 0) return { strike: null, source: "floor_strike", reason: "floor-strike-invalid" };
  return { strike, source: "floor_strike", reason: null };
}
module.exports = { resolveMarketStrike };
