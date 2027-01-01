function createSettlementCheckScheduler({ intervalMs = 60000, rateLimitMs = 120000 } = {}) {
  const nextCheckAt = new Map();
  const inFlight = new Set();

  return {
    begin(ticker, now = Date.now()) {
      if (typeof ticker !== "string" || !ticker || inFlight.has(ticker)) return false;
      if (now < (nextCheckAt.get(ticker) || 0)) return false;
      inFlight.add(ticker);
      nextCheckAt.set(ticker, now + intervalMs);
      return true;
    },
    finish(ticker, { rateLimited = false, now = Date.now() } = {}) {
      inFlight.delete(ticker);
      nextCheckAt.set(ticker, now + (rateLimited ? rateLimitMs : intervalMs));
    },
    isInFlight(ticker) {
      return inFlight.has(ticker);
    }
  };
}

module.exports = { createSettlementCheckScheduler };
