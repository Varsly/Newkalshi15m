"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { shouldRefreshActiveMarket, marketRetryDelayMs } = require("../lib/market-refresh-policy");

test("refreshes when no active market is known", () => {
  assert.equal(shouldRefreshActiveMarket({ ticker: null, closeTime: null, now: 1000 }), true);
});

test("does not repeatedly poll REST while the known contract is active", () => {
  assert.equal(shouldRefreshActiveMarket({ ticker: "KXXRP15M-A", closeTime: new Date(301000).toISOString(), now: 1000 }), false);
});

test("refreshes close to expiry and after expiry", () => {
  const closeTime = new Date(16000).toISOString();
  assert.equal(shouldRefreshActiveMarket({ ticker: "KXXRP15M-A", closeTime, now: 1000 }), true);
  assert.equal(shouldRefreshActiveMarket({ ticker: "KXXRP15M-A", closeTime, now: 17000 }), true);
});

test("refreshes when close-time metadata is unavailable", () => {
  assert.equal(shouldRefreshActiveMarket({ ticker: "KXXRP15M-A", closeTime: null, now: 1000 }), true);
});

test("market retry delay respects Retry-After without shortening exponential backoff", () => {
  assert.equal(marketRetryDelayMs(1, 60000), 60000);
  assert.equal(marketRetryDelayMs(3, 10000), 60000);
  assert.equal(marketRetryDelayMs(6, 600000), 300000);
});
