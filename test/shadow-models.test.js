"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildShadowForecast, scoreShadowForecasts } = require("../lib/shadow-models");

function history() {
  const rows = [];
  for (let i = 0; i <= 180; i++) rows.push({ time: 1_000_000 + i * 1000, price: 0.50 + i * 0.0001 });
  return rows;
}
test("requires at least three minutes of valid price history", () => {
  assert.equal(buildShadowForecast({ history: [], price: 0.52, strike: 0.51, timestamp: 1_180_000 }), null);
});
test("returns bounded research forecast and labels it unvalidated", () => {
  const rows = history();
  const result = buildShadowForecast({
    history: rows, price: 0.518, strike: 0.51, timestamp: 1_180_000,
    orderBook: { yes: { "0.50": 12, "0.49": 8 }, no: { "0.48": 5 } },
    quotes: { yesBid: 0.50, yesAsk: 0.52 }, bookTrusted: true
  });
  assert.ok(result);
  assert.ok(result.yesProbability >= 0 && result.yesProbability <= 100);
  assert.equal(result.status, "research_only_unvalidated");
  assert.ok(result.componentsUsed.includes("orderFlow"));
  assert.ok(result.componentsUsed.includes("marketImplied"));
});
test("does not use order flow or market quotes from an untrusted book", () => {
  const result = buildShadowForecast({
    history: history(), price: 0.518, strike: 0.51, timestamp: 1_180_000,
    orderBook: { yes: { "0.50": 12 }, no: { "0.48": 5 } },
    quotes: { yesBid: 0.50, yesAsk: 0.52 }, bookTrusted: false
  });
  assert.ok(result);
  assert.equal(result.components.orderFlow, undefined);
  assert.equal(result.components.marketImplied, undefined);
});
test("scores settled outcomes with Brier score", () => {
  const result = scoreShadowForecasts([
    { yesProbability: 80, direction: "YES", result: "yes" },
    { yesProbability: 20, direction: "NO", result: "no" }
  ]);
  assert.equal(result.resolved, 2);
  assert.equal(result.accuracy, 100);
  assert.equal(result.brierScore, 0.04);
});
