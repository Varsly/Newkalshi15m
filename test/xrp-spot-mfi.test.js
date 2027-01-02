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
  assert.equal(snap.vwap.ready,false);
  assert.equal(snap.vwap.window,"rolling_60m");
});

test("rolling 60-minute VWAP is trade-size weighted and reports price deviation", () => {
  const engine=createXrpSpotMfiEngine(), now=Date.now();
  engine.recordTrade({trade_id:"v1",time:new Date(now-2000).toISOString(),price:"100",size:"1"});
  for(let i=0;i<9;i++) engine.recordTrade({trade_id:"v"+(i+2),time:new Date(now-1000+i).toISOString(),price:"110",size:"1"});
  const snap=engine.snapshot(now);
  assert.equal(snap.vwap.ready,true);
  assert.equal(snap.vwap.tradeCount,10);
  assert.equal(snap.vwap.value,109);
  assert.ok(Math.abs(snap.vwap.deviationPct-((110-109)/109*100))<0.0001);
});

test("VWAP ignores trades outside the rolling 60-minute window", () => {
  const engine=createXrpSpotMfiEngine(), now=Date.now();
  for(let i=0;i<10;i++) engine.recordTrade({trade_id:"old"+i,time:new Date(now-61*60*1000).toISOString(),price:"50",size:"5"});
  for(let i=0;i<10;i++) engine.recordTrade({trade_id:"new"+i,time:new Date(now-1000+i).toISOString(),price:"100",size:"1"});
  const snap=engine.snapshot(now);
  assert.equal(snap.vwap.tradeCount,10);
  assert.equal(snap.vwap.value,100);
  assert.equal(snap.vwap.deviationPct,0);
});

test("spot MFI engine retains enough continuous history for 5-minute bars", () => {
  const engine=createXrpSpotMfiEngine(), now=Math.floor(Date.now()/300000)*300000;
  class FakeWebSocket {
    constructor() { FakeWebSocket.current=this; this.handlers={}; }
    on(event, handler) { this.handlers[event]=handler; }
    send() {}
  }
  engine.connect(FakeWebSocket);
  FakeWebSocket.current.handlers.open();
  for(let i=0;i<16;i++) {
    assert.equal(engine.recordTrade({trade_id:"5m-"+i,time:new Date(now-(15-i)*300000).toISOString(),
      price:String(0.50+i*0.001),size:"2"}),true);
  }
  const snap=engine.snapshot(now);
  assert.equal(snap.timeframes["5m"].barCount,16);
  assert.equal(snap.timeframes["5m"].ready,true);
  assert.equal(snap.status,"LIVE");
});
