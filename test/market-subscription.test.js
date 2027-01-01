"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { getMissingMarketChannels } = require("../lib/market-subscription");

test("requests every market channel when startup discovery previously failed", () => {
  assert.deepEqual(getMissingMarketChannels({ ticker: null, orderbook_delta: null, trade: null }), ["ticker", "orderbook_delta", "trade"]);
});

test("requests only channels without an acknowledged subscription", () => {
  assert.deepEqual(getMissingMarketChannels({ ticker: 1, orderbook_delta: null, trade: 3 }), ["orderbook_delta"]);
});

test("does not duplicate subscriptions that are already pending", () => {
  assert.deepEqual(getMissingMarketChannels({ ticker: null, orderbook_delta: null, trade: null }, new Set(["ticker", "trade"])), ["orderbook_delta"]);
});

test("requests nothing after all subscriptions are acknowledged", () => {
  assert.deepEqual(getMissingMarketChannels({ ticker: 1, orderbook_delta: 2, trade: 3 }), []);
});
