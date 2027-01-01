"use strict";

// Return the remaining cooldown before another get_snapshot request may be sent.
// Invalid timestamps fail open to immediate retry; the caller still enforces socket
// and subscription readiness before sending anything.
function snapshotRetryDelay(now, lastRequestAt, minIntervalMs) {
  const current = Number(now);
  const previous = Number(lastRequestAt);
  const interval = Number(minIntervalMs);
  if (!Number.isFinite(current) || !Number.isFinite(interval) || interval < 0) return 0;
  if (!Number.isFinite(previous) || previous <= 0) return 0;
  return Math.max(0, interval - Math.max(0, current - previous));
}

module.exports = { snapshotRetryDelay };
