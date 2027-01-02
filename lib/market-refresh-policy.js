"use strict";

function shouldRefreshActiveMarket({ ticker, closeTime, now = Date.now(), refreshBeforeCloseMs = 15000 } = {}) {
  if (!ticker) return true;
  const closeAt = Date.parse(closeTime || "");
  if (!Number.isFinite(closeAt) || !Number.isFinite(Number(now))) return true;
  return closeAt - Number(now) <= Math.max(0, Number(refreshBeforeCloseMs) || 0);
}


function marketRetryDelayMs(failureCount, retryAfterMs = 0) {
  const attempt = Math.max(1, Number(failureCount) || 1);
  const exponential = Math.min(120000, 15000 * (2 ** (attempt - 1)));
  const serverDelay = Number(retryAfterMs);
  return Math.max(exponential, Number.isFinite(serverDelay) ? Math.min(300000, Math.max(0, serverDelay)) : 0);
}

module.exports = { shouldRefreshActiveMarket, marketRetryDelayMs };
