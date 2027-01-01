"use strict";

const { isMaterialOrderbookSize } = require("./orderbook-size");

function summarizeOrderbookLevels(book, limit = 5) {
  const count = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 20) : 5;
  return Object.entries(book || {})
    .map(([price, size]) => ({ price: Number(price), size: Number(size) }))
    .filter(level => Number.isFinite(level.price) && isMaterialOrderbookSize(level.size))
    .sort((a, b) => b.price - a.price)
    .slice(0, count);
}

function buildOrderbookMutationDiagnostic(input = {}) {
  const side = input.side === "yes" || input.side === "no" ? input.side : null;
  const price = Number(input.price);
  const delta = Number(input.delta);
  const previousSize = Number(input.previousSize);
  const resultingSize = Number(input.resultingSize);
  return {
    ticker: typeof input.ticker === "string" ? input.ticker : null,
    seq: Number.isFinite(Number(input.seq)) ? Number(input.seq) : null,
    side,
    price: Number.isFinite(price) ? price : null,
    delta: Number.isFinite(delta) ? delta : null,
    previousSize: Number.isFinite(previousSize) ? previousSize : null,
    resultingSize: Number.isFinite(resultingSize) ? resultingSize : null,
    yesTop: summarizeOrderbookLevels(input.yesBook, 3),
    noTop: summarizeOrderbookLevels(input.noBook, 3)
  };
}

module.exports = { summarizeOrderbookLevels, buildOrderbookMutationDiagnostic };
