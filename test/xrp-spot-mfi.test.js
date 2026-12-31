"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { calculateMfi, createXrpSpotMfiEngine } = require("../lib/xrp-spot-mfi");

test("MFI requires 15 OHLCV bars for a 14-period calculation", () => {
  assert.equal(calculateMfi(Array.from({length:14},(_,i)=>({high:i+2,low:i+1,close:i+1.5,volume:10}))).value,null);
});

test("MFI identifies positive and negative money-flow regimes", () => {
  const rising=Array.from({length:15},(_,i)=>({high:101+i,low:100+i,close:100.5+i,volume:5}));
  const falling=Array.from({length:15},(_,i)=>({high:115-i,low:114-i,close:114.5-i,volume:5}));
  assert.equal(calculateMfi(rising).value,100);
  assert.equal(calculateMfi(falling).value,0);
});

test("flat zero-volume bars return neutral MFI rather than NaN", () => {
  const flat=Array.from({length:15},()=>({high:1,low:1,close:1,volume:0}));
  assert.equal(calculateMfi(flat).value,50);
});

test("spot trade engine deduplicates and exposes warm-up status", () => {
  const engine=createXrpSpotMfiEngine(), now=Date.now();
  const trade={trade_id:1,time:new Date(now-1000).toISOString(),price:"2.10",size:"4"};
  assert.equal(engine.recordTrade(trade),true);
  assert.equal(engine.recordTrade(trade),false);
  const snap=engine.snapshot(now);
  assert.equal(snap.source,"Coinbase Exchange XRP-USD spot trades");
  assert.equal(snap.retainedTrades,1);
  assert.equal(snap.timeframes["15s"].value,null);
});
