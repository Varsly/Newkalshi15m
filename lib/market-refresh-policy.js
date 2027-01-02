"use strict";

function shouldRefreshActiveMarket({ ticker, closeTime, now = Date.now(), refreshBeforeCloseMs = 15000 } = {}) {
  if (!ticker) return true;
  const closeAt = Date.parse(closeTime || "");
  if (!Number.isFinite(closeAt) || !Number.isFinite(Number(now))) return true;
  return closeAt - Number(now) <= Math.max(0, Number(refreshBeforeCloseMs) || 0);
}

module.exports = { shouldRefreshActiveMarket };
