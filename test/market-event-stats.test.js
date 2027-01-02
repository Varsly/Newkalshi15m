"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { summarizeMarketEvents } = require("../lib/market-event-stats");

test("three profile records on one ticker count as one market event", () => {
  const result = summarizeMarketEvents([
    { ticker: "XRP-15M-A", strategyId: "conservative", pnl: 0.01 },
    { ticker: "XRP-15M-A", strategyId: "balanced", pnl: 0.02 },
    { ticker: "XRP-15M-A", strategyId: "aggressive", pnl: -0.01 }
  ]);
  assert.equal(result.independentMarketEvents, 1);
  assert.equal(result.correlatedTradeRecords, 2);
  assert.equal(result.eventLevelWins, 1);
  assert.equal(result.eventLevelNetPnl, 0.02);
});

test("different tickers count as separate events and excluded fills are ignored", () => {
  const result = summarizeMarketEvents([
    { ticker: "XRP-15M-A", pnl: 0.02 },
    { ticker: "XRP-15M-B", pnl: -0.03 },
    { ticker: "XRP-15M-B", pnl: 0.01, modeledFill: true },
    { ticker: "XRP-15M-C", pnl: 0.05, calibrationMode: true }
  ]);
  assert.equal(result.independentMarketEvents, 2);
  assert.equal(result.correlatedTradeRecords, 0);
  assert.equal(result.eventLevelWins, 1);
  assert.equal(result.eventLevelLosses, 1);
  assert.equal(result.eventLevelWinRate, 50);
  assert.equal(result.eventLevelNetPnl, -0.01);
});

test("legacy records without tickers remain separate when they have distinct ids", () => {
  const result = summarizeMarketEvents([
    { id: "legacy-1", pnl: 0.01 },
    { id: "legacy-2", pnl: 0.02 }
  ]);
  assert.equal(result.independentMarketEvents, 2);
});
