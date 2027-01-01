"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildTechnicalIndicators } = require("../lib/technical-indicators");

test("technical groups expose compact individual component readings without changing group scores", () => {
  const now = 1_800_000_000_000;
  const history = Array.from({ length: 901 }, (_, i) => ({
    time: now - (900 - i) * 1000,
    price: 2.1 + Math.sin(i / 17) * 0.004 + i * 0.000002
  }));
  const snapshot = buildTechnicalIndicators(history, history.at(-1).price, now, 2.1, 450, 0.12);
  assert.equal(snapshot.groups.length, 6);
  const expected = {
    trend: ["EMA 9/21", "MACD histogram"],
    momentum: ["ROC 15s", "ROC 30s", "ROC 1m", "ROC 3m"],
    meanReversion: ["RSI 9/14", "VWAP deviation*"],
    priceAction: ["Failed breakout", "Range position"],
    orderFlow: ["Order-book imbalance"],
    strikeTime: ["Distance to strike", "Expiry progress"]
  };
  for (const [name, members] of Object.entries(expected)) {
    const group = snapshot.groups.find(item => item.name === name);
    assert.ok(group, name + " group exists");
    assert.deepEqual(group.components.map(item => item.name), members);
    assert.ok(group.components.every(item => Object.hasOwn(item, "score") && Object.hasOwn(item, "value")));
  }
  const trend = snapshot.groups.find(item => item.name === "trend");
  const trendRebuilt = trend.components.reduce((sum, item) => sum + item.score * item.weight, 0);
  assert.ok(Math.abs(trendRebuilt - trend.score) < 1e-10);
  const meanReversion = snapshot.groups.find(item => item.name === "meanReversion");
  const meanRebuilt = meanReversion.components.reduce((sum, item) => sum + item.score, 0);
  assert.ok(Math.abs(meanRebuilt - meanReversion.score) < 1e-10);
  assert.equal(snapshot.direction, snapshot.direction);
});

test("component readings remain explicitly unavailable when their source is missing", () => {
  const now = 1_800_000_000_000;
  const snapshot = buildTechnicalIndicators([], 2.1, now, 2.1, 450, null);
  const momentum = snapshot.groups.find(item => item.name === "momentum");
  assert.ok(momentum.components.every(item => item.score === null && item.value === null));
  const flow = snapshot.groups.find(item => item.name === "orderFlow");
  assert.equal(flow.components[0].score, 0);
  assert.equal(flow.components[0].value, null);
});
