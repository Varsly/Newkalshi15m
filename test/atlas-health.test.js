"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildAtlasHealth } = require("../lib/atlas-health");
const now = 100000;
const healthy = {
  connected:true,lastMessageAt:now-100,tickAt:now-500,cf5hzSubscribed:true,cf1hzSubscribed:true,
  marketTicker:"KXXRP15M-TEST",strike:2.5,strikeAt:now-1000,
  orderbookSubscribed:true,bookTrusted:true,orderbookStatus:"trusted",orderbookAt:now-1000,
  yesBid:.45,yesAsk:.46,noBid:.53,noAsk:.54,tradeSubscribed:true
};
test("healthy synchronized feeds pass diagnostics",()=>{
  const r=buildAtlasHealth(healthy,now);
  assert.equal(r.overall,"healthy");
  assert.equal(r.entriesAllowed,true);
});
test("stale benchmark blocks entry readiness",()=>{
  const r=buildAtlasHealth({...healthy,tickAt:now-20000},now);
  assert.equal(r.overall,"blocked");
  assert.ok(r.blockers.includes("benchmark"));
});
test("untrusted or stale orderbook blocks entry readiness",()=>{
  for(const patch of [{bookTrusted:false},{orderbookAt:now-31000},{yesBid:.48,yesAsk:.46}]){
    const r=buildAtlasHealth({...healthy,...patch},now);
    assert.equal(r.overall,"blocked");
    assert.ok(r.blockers.includes("orderbook"));
  }
});
test("missing optional stream subscriptions degrade diagnostics",()=>{
  const r=buildAtlasHealth({...healthy,tradeSubscribed:false,cf1hzSubscribed:false},now);
  assert.equal(r.overall,"degraded");
  assert.equal(r.entriesAllowed,true);
  assert.equal(r.warnings.length,2);
});
test("missing contract strike blocks readiness",()=>{
  const r=buildAtlasHealth({...healthy,strike:null},now);
  assert.ok(r.blockers.includes("market"));
});

test("missing quotes cannot pass the orderbook integrity check",()=>{
 const r=buildAtlasHealth({...healthy,yesBid:null},now);
 assert.ok(r.blockers.includes("orderbook"));
});

test("stale strike metadata blocks paper readiness",()=>{
 const r=buildAtlasHealth({...healthy,strikeAt:now-121000},now);
 assert.ok(r.blockers.includes("strike_freshness"));
});
