"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createKalshiCvdEngine } = require("../lib/kalshi-cvd");

test("reads current Kalshi schema and computes UP minus DOWN contract flow", () => {
  const e = createKalshiCvdEngine(); const now = 1000000; e.setMarket("XRP-TEST");
  assert.equal(e.recordTrade({trade_id:"1",market_ticker:"XRP-TEST",taker_book_side:"bid",taker_outcome_side:"yes",count_fp:"10.00",yes_price_dollars:"0.5100",ts_ms:now-1000},now),true);
  assert.equal(e.recordTrade({trade_id:"2",market_ticker:"XRP-TEST",taker_book_side:"ask",taker_outcome_side:"no",count_fp:"4.00",yes_price_dollars:"0.5000",ts_ms:now-500},now),true);
  const s=e.snapshot(now).windows["1m"];
  assert.equal(s.upContracts,10); assert.equal(s.downContracts,4); assert.equal(s.deltaContracts,6);
  assert.equal(s.pressurePct,42.9);
});
test("supports legacy trade fields and YES/NO taker direction", () => {
  const e=createKalshiCvdEngine(); const now=1000000; e.setMarket("X");
  assert.equal(e.recordTrade({trade_id:"a",market_ticker:"X",taker_side:"yes",count:"2",price:"0.4",ts_ms:now},now),true);
  assert.equal(e.recordTrade({trade_id:"b",market_ticker:"X",taker_side:"no",count:"5",price:"0.6",ts_ms:now},now),true);
  const s=e.snapshot(now).windows["15s"];
  assert.equal(s.deltaContracts,-3); assert.equal(s.upTrades,1); assert.equal(s.downTrades,1);
});
test("deduplicates trade ids", () => {
  const e=createKalshiCvdEngine(); const now=1000000; e.setMarket("X");
  const t={trade_id:"same",market_ticker:"X",taker_book_side:"bid",count_fp:"2.00",yes_price_dollars:"0.4",ts_ms:now};
  assert.equal(e.recordTrade(t,now),true); assert.equal(e.recordTrade(t,now),false);
  assert.equal(e.snapshot(now).windows["1m"].trades,1);
});
test("rejects wrong market, invalid side, stale and malformed prints", () => {
  const e=createKalshiCvdEngine(); const now=1000000; e.setMarket("X");
  assert.equal(e.recordTrade({trade_id:"a",market_ticker:"Y",taker_book_side:"bid",count_fp:1,yes_price_dollars:.4,ts_ms:now},now),false);
  assert.equal(e.recordTrade({trade_id:"b",market_ticker:"X",taker_book_side:"buy",count_fp:1,yes_price_dollars:.4,ts_ms:now},now),false);
  assert.equal(e.recordTrade({trade_id:"c",market_ticker:"X",taker_book_side:"bid",count_fp:1,yes_price_dollars:.4,ts_ms:now-400000},now),false);
  assert.equal(e.snapshot(now).windows["5m"].trades,0);
});
test("flags price-flow divergence and resets on market rollover", () => {
  const e=createKalshiCvdEngine(); const now=1000000; e.setMarket("X");
  e.recordTrade({trade_id:"a",market_ticker:"X",taker_book_side:"ask",count_fp:5,yes_price_dollars:.4,ts_ms:now-1000},now);
  e.recordTrade({trade_id:"b",market_ticker:"X",taker_book_side:"bid",count_fp:1,yes_price_dollars:.6,ts_ms:now-500},now);
  assert.equal(e.snapshot(now).windows["15s"].divergence,"BEARISH DIVERGENCE");
  e.setMarket("Y"); assert.equal(e.snapshot(now).windows["5m"].trades,0);
});
test("quiet feed is not presented as live", () => {
  const e=createKalshiCvdEngine(); const now=1000000; e.setMarket("X");
  e.recordTrade({trade_id:"a",market_ticker:"X",taker_book_side:"bid",count_fp:1,yes_price_dollars:.4,ts_ms:now-20000},now);
  assert.equal(e.snapshot(now).status,"QUIET");
});
test("accepts fractional fixed-point contract counts", () => {
  const e=createKalshiCvdEngine(); const now=1000000; e.setMarket("X");
  e.recordTrade({trade_id:"a",market_ticker:"X",taker_outcome_side:"yes",count_fp:"0.50",yes_price_dollars:"0.4100",ts_ms:now},now);
  assert.equal(e.snapshot(now).windows["1m"].deltaContracts,0.5);
});
