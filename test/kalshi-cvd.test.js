"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createKalshiCvdEngine } = require("../lib/kalshi-cvd");

test("computes signed taker volume across windows", () => {
  const e = createKalshiCvdEngine(); const now = 1000000; e.setMarket("XRP-TEST");
  e.recordTrade({trade_id:"1",market_ticker:"XRP-TEST",taker_side:"bid",count:"10",price:"0.51",ts_ms:now-1000},now);
  e.recordTrade({trade_id:"2",market_ticker:"XRP-TEST",taker_side:"ask",count:"4",price:"0.50",ts_ms:now-500},now);
  const s=e.snapshot(now).windows["15s"];
  assert.equal(s.buyContracts,10); assert.equal(s.sellContracts,4); assert.equal(s.deltaContracts,6);
  assert.equal(s.pressurePct,42.9);
});
test("deduplicates trade ids", () => {
  const e=createKalshiCvdEngine(); const now=1000000; e.setMarket("X");
  const t={trade_id:"same",market_ticker:"X",taker_side:"bid",count:"2",price:"0.4",ts_ms:now};
  assert.equal(e.recordTrade(t,now),true); assert.equal(e.recordTrade(t,now),false);
  assert.equal(e.snapshot(now).windows["1m"].trades,1);
});
test("rejects wrong market, invalid side, stale and malformed prints", () => {
  const e=createKalshiCvdEngine(); const now=1000000; e.setMarket("X");
  assert.equal(e.recordTrade({trade_id:"a",market_ticker:"Y",taker_side:"bid",count:1,price:.4,ts_ms:now},now),false);
  assert.equal(e.recordTrade({trade_id:"b",market_ticker:"X",taker_side:"buy",count:1,price:.4,ts_ms:now},now),false);
  assert.equal(e.recordTrade({trade_id:"c",market_ticker:"X",taker_side:"bid",count:1,price:.4,ts_ms:now-400000},now),false);
  assert.equal(e.snapshot(now).windows["5m"].trades,0);
});
test("flags price-flow divergence and resets on market rollover", () => {
  const e=createKalshiCvdEngine(); const now=1000000; e.setMarket("X");
  e.recordTrade({trade_id:"a",market_ticker:"X",taker_side:"ask",count:5,price:.4,ts_ms:now-1000},now);
  e.recordTrade({trade_id:"b",market_ticker:"X",taker_side:"bid",count:1,price:.6,ts_ms:now-500},now);
  assert.equal(e.snapshot(now).windows["15s"].divergence,"BEARISH DIVERGENCE");
  e.setMarket("Y");
  assert.equal(e.snapshot(now).windows["5m"].trades,0);
});
test("quiet feed is not presented as live", () => {
  const e=createKalshiCvdEngine(); const now=1000000; e.setMarket("X");
  e.recordTrade({trade_id:"a",market_ticker:"X",taker_side:"bid",count:1,price:.4,ts_ms:now-20000},now);
  assert.equal(e.snapshot(now).status,"QUIET");
});
