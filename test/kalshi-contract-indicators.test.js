"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createKalshiContractIndicatorEngine, calculateMfi } = require("../lib/kalshi-contract-indicators");

test("Kalshi engine tracks YES and complementary NO prices independently", () => {
  const engine = createKalshiContractIndicatorEngine(), now = Date.now();
  engine.setMarket("KXXRP15M-TEST");
  for (let i = 0; i < 12; i++) {
    assert.equal(engine.recordTrade({ market_ticker:"KXXRP15M-TEST", trade_id:String(i),
      yes_price_dollars:(0.40 + i * 0.01).toFixed(2), count_fp:"3",
      ts_ms:now - (11 - i) * 1000 }, now), true);
  }
  const snap = engine.snapshot(now);
  assert.equal(snap.source, "Kalshi XRP 15-minute contract trade prints");
  assert.equal(snap.sides.yes.lastPrice, 0.51);
  assert.equal(snap.sides.no.lastPrice, 0.49);
  assert.equal(snap.sides.yes.vwap.ready, true);
  assert.equal(snap.sides.no.vwap.ready, true);
  assert.equal(snap.sides.yes.vwap.tradeCount, 12);
  assert.equal(snap.sides.no.vwap.tradeCount, 12);
});

test("Kalshi indicator engine deduplicates prints and resets on market change", () => {
  const engine = createKalshiContractIndicatorEngine(), now = Date.now();
  engine.setMarket("KXXRP15M-A");
  const trade = { market_ticker:"KXXRP15M-A", trade_id:"same", yes_price_dollars:"0.55", count_fp:"2", ts_ms:now };
  assert.equal(engine.recordTrade(trade, now), true);
  assert.equal(engine.recordTrade(trade, now), false);
  assert.equal(engine.recordTrade({ ...trade, market_ticker:"KXXRP15M-B", trade_id:"other" }, now), false);
  engine.setMarket("KXXRP15M-B");
  assert.equal(engine.snapshot(now).retainedTrades, 0);
});

test("MFI stays warming until 15 populated bars and then calculates", () => {
  const bars = Array.from({length:15}, (_,i) => ({high:0.5+i*0.001,low:0.49+i*0.001,close:0.495+i*0.001,volume:10}));
  assert.equal(calculateMfi(bars.slice(0,14)).ready, false);
  const result = calculateMfi(bars);
  assert.equal(result.ready, true);
  assert.ok(result.value > 50);
});

test("5-minute MFI can warm up with 75 minutes of retained contract prints", () => {
  const engine = createKalshiContractIndicatorEngine(), now = Math.floor(Date.now() / 300000) * 300000;
  engine.setMarket("KXXRP15M-5M-WARMUP");
  for (let i = 0; i < 16; i++) {
    const at = now - (15 - i) * 300000;
    assert.equal(engine.recordTrade({ market_ticker:"KXXRP15M-5M-WARMUP", trade_id:"5m-" + i,
      yes_price_dollars:(0.40 + i * 0.001).toFixed(3), count_fp:"2", ts_ms:at }, now), true);
  }
  const snap = engine.snapshot(now);
  assert.equal(snap.sides.yes.timeframes["5m"].barCount, 16);
  assert.equal(snap.sides.yes.timeframes["5m"].ready, true);
  assert.equal(snap.sides.no.timeframes["5m"].ready, true);
});
