"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { summarizeOrderbookLevels, buildOrderbookMutationDiagnostic } = require("../lib/orderbook-diagnostics");

test("summarizes the highest positive depth levels in descending price order", () => {
  assert.deepEqual(summarizeOrderbookLevels({ "0.61": 4, "0.64": 2, "0.63": 0, "bad": 9, "0.62": -1 }, 2), [
    { price: 0.64, size: 2 }, { price: 0.61, size: 4 }
  ]);
});

test("caps diagnostic depth and falls back to a safe default limit", () => {
  const book = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [(0.5 + i / 1000).toFixed(3), i + 1]));
  assert.equal(summarizeOrderbookLevels(book, 100).length, 20);
  assert.equal(summarizeOrderbookLevels(book, 0).length, 5);
});

test("captures the exact applied mutation and top-of-book context", () => {
  const result = buildOrderbookMutationDiagnostic({
    ticker: "KXXRP15M-TEST", seq: 123, side: "no", price: "0.54", delta: "-2",
    previousSize: 7, resultingSize: 5,
    yesBook: { "0.45": 3, "0.47": 8 }, noBook: { "0.54": 5, "0.52": 9 }
  });
  assert.deepEqual(result, {
    ticker: "KXXRP15M-TEST", seq: 123, side: "no", price: 0.54, delta: -2,
    previousSize: 7, resultingSize: 5,
    yesTop: [{ price: 0.47, size: 8 }, { price: 0.45, size: 3 }],
    noTop: [{ price: 0.54, size: 5 }, { price: 0.52, size: 9 }]
  });
});
