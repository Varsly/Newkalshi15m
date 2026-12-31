const test=require("node:test");const assert=require("node:assert/strict");
const {buildPulseEdgeLab,buildSignalQuality,simulateMarkout}=require("../lib/pulse-edge-lab");
test("edge lab separates reversal and pullback evidence by horizon",()=>{
 const rows=[{setup:"REVERSAL",setupSide:"UP",outcomes:{"15s":{actual:"UP",returnPct:.02},"60s":{actual:"DOWN",returnPct:-.01}}},{setup:"PULLBACK",setupSide:"DOWN",outcomes:{"15s":{actual:"FLAT",returnPct:0},"60s":{actual:"DOWN",returnPct:-.02}}}];
 const x=buildPulseEdgeLab(rows);assert.equal(x.horizons["15s"].reversal.correct,1);assert.equal(x.horizons["60s"].pullback.correct,1);assert.equal(x.status,"COLLECTING · TOO LITTLE EVIDENCE");
});
test("quality gate blocks stale feed and untrusted book",()=>{
 const x=buildSignalQuality({status:"LIVE",dataAgeMs:8000,setup:"REVERSAL",setupScore:90,secondsLeft:100},{bookTrusted:false,quotesValid:true});
 assert.equal(x.allowed,false);assert.ok(x.blockers.includes("fresh_tick"));assert.ok(x.blockers.includes("book_trusted"));
});
test("markout simulator applies target, stop and explicit cost",()=>{
 const at=Date.parse("2026-01-01T00:00:00Z");
 const rows=[{sampledAt:new Date(at).toISOString(),price:100,setup:"PULLBACK",setupSide:"UP"}];
 const history=[{time:at+1000,price:100.05}];
 const x=simulateMarkout(rows,history,{targetPct:.04,stopPct:.025,roundTripCostPct:.01,maxHoldMs:10000});
 assert.equal(x.trades,1);assert.equal(x.recent[0].exitReason,"TARGET");assert.equal(x.recent[0].netPct,.03);assert.equal(x.paperOnly,true);
});

test("markout lab reports payoff ratio and additive equity drawdown",()=>{
 const at=Date.parse("2026-01-01T00:00:00Z");
 const rows=[
  {sampledAt:new Date(at).toISOString(),price:100,setup:"PULLBACK",setupSide:"UP"},
  {sampledAt:new Date(at+20000).toISOString(),price:100,setup:"REVERSAL",setupSide:"UP"}
 ];
 const history=[
  {time:at+1000,price:100.05},
  {time:at+21000,price:99.97}
 ];
 const x=simulateMarkout(rows,history,{targetPct:.04,stopPct:.025,roundTripCostPct:.01,maxHoldMs:10000});
 assert.equal(x.trades,2);
 assert.equal(x.profitFactor,0.857);
 assert.equal(x.maxDrawdownPct,0.035);
 assert.equal(x.equityCurve.length,2);
});
