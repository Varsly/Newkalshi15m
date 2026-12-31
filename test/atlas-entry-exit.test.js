const test=require("node:test");const assert=require("node:assert/strict");const {buildEntryExit}=require("../lib/atlas-entry-exit");
const snap={status:"LIVE",price:2,setup:"REVERSAL",setupSide:"UP",setupScore:85,reversal:{score:85,state:"CONFIRMED STRUCTURE",side:"UP",triggerReady:true,reasons:["reclaimed high"]},pullback:{score:0,state:"NONE",side:null,reasons:[]},trend:"UP",horizons:{"15s":{direction:"UP"},"60s":{direction:"UP"}}};
const market={tickAgeMs:500,secondsToClose:300,bookTrusted:true,quotesValid:true,ticker:"XRP15M",yesAsk:.45,noAsk:.58};
const forecast={ticker:"XRP15M",sampledAt:new Date(1000).toISOString(),forecastMode:"strike_expiry_projection",yesProbability:70};
test("confirmed clean setup returns paper BUY and separate contract watch",()=>{const r=buildEntryExit(snap,market,forecast,1000);assert.equal(r.action,"BUY XRP");assert.equal(r.status,"SPOT FEED READY");assert.equal(r.contractCall,"PAPER YES WATCH");assert.equal(r.paperOnly,true);});
test("stale spot tick blocks spot setup",()=>{const r=buildEntryExit(snap,{...market,tickAgeMs:20000},forecast,1000);assert.equal(r.action,"WAIT");assert.equal(r.status,"SPOT FEED BLOCKED");assert.ok(r.checks.some(x=>x.id==="fresh"&&!x.ok));});
test("untrusted orderbook blocks contract watch but not spot signal",()=>{const r=buildEntryExit(snap,{...market,bookTrusted:false},forecast,1000);assert.equal(r.action,"BUY XRP");assert.ok(r.contractCall.startsWith("CONTRACT WAIT"));});
test("early setup surfaces a watch rather than a silent wait",()=>{const r=buildEntryExit({...snap,setupScore:40,setup:"REVERSAL WATCH"},{...market},forecast,1000);assert.equal(r.action,"WATCH BUY XRP");assert.equal(r.setupDetail.confirmation,"EARLY WATCH");});
test("no directional setup defaults to informative wait",()=>{const r=buildEntryExit({...snap,setupScore:10,setupSide:null,setup:"WAIT"},{...market},forecast,1000);assert.equal(r.action,"WAIT");assert.ok(r.reason.includes("No early reversal"));});

test("non-live Pulse snapshot blocks directional setup",()=>{const r=buildEntryExit({...snap,status:"WARMING"},{...market},forecast,1000);assert.equal(r.action,"WAIT");assert.ok(r.checks.some(x=>x.id==="snapshot"&&!x.ok));});
test("zero bid is accepted as a valid quote when ask is positive",()=>{const r=buildEntryExit(snap,{...market,yesBid:0,noBid:0},forecast,1000);assert.equal(r.contractCall,"PAPER YES WATCH");assert.ok(r.contractChecks.every(x=>x.ok));});

test("stale Shadow forecast blocks contract comparison",()=>{const r=buildEntryExit(snap,market,{...forecast,sampledAt:new Date(-60000).toISOString()},1000);assert.equal(r.action,"BUY XRP");assert.ok(r.contractCall.startsWith("CONTRACT WAIT"));assert.equal(r.forecast.valid,false);});
test("forecast from another ticker cannot drive contract watch",()=>{const r=buildEntryExit(snap,market,{...forecast,ticker:"OTHER"},1000);assert.ok(r.contractCall.startsWith("CONTRACT WAIT"));assert.equal(r.forecast.valid,false);});
test("direction-only forecast cannot be treated as contract probability",()=>{const r=buildEntryExit(snap,market,{...forecast,forecastMode:"xrp_direction_only"},1000);assert.ok(r.contractCall.startsWith("CONTRACT WAIT"));assert.equal(r.forecast.valid,false);});

test("confirmed reversal can oppose 60s trend when 15s follow-through agrees",()=>{
 const reversal={...snap,setup:"REVERSAL",setupSide:"DOWN",trend:"UP",horizons:{"15s":{direction:"DOWN"},"60s":{direction:"UP"}}};
 const r=buildEntryExit(reversal,market,forecast,1000);
 assert.equal(r.action,"SELL XRP");
 assert.equal(r.signalAgreement.confirmed,true);
});
test("high setup score is downgraded when 15s follow-through conflicts",()=>{
 const r=buildEntryExit({...snap,horizons:{"15s":{direction:"DOWN"},"60s":{direction:"UP"}}},market,forecast,1000);
 assert.equal(r.action,"WATCH BUY XRP");
 assert.equal(r.signalAgreement.confirmed,false);
 assert.ok(r.reason.includes("timeframe confirmation"));
});
test("pullback needs both short follow-through and medium trend alignment",()=>{
 const r=buildEntryExit({...snap,setup:"PULLBACK",horizons:{"15s":{direction:"UP"},"60s":{direction:"DOWN"}}},market,forecast,1000);
 assert.equal(r.action,"WATCH BUY XRP");
});

test("YES candidate reports aligned Kalshi YES-contract CVD without changing spot action",()=>{
 const flow={windows:{"1m":{deltaContracts:12,trades:8}}};
 const r=buildEntryExit(snap,market,forecast,1000,flow);
 assert.equal(r.flowContext.status,"ALIGNED");
 assert.equal(r.flowContext.candidateSide,"YES");
 assert.equal(r.action,"BUY XRP");
});
test("NO candidate treats negative YES-contract CVD as aligned",()=>{
 const flow={windows:{"1m":{deltaContracts:-9,trades:5}}};
 const r=buildEntryExit(snap,market,{...forecast,yesProbability:20},1000,flow);
 assert.equal(r.flowContext.candidateSide,"NO");
 assert.equal(r.flowContext.status,"ALIGNED");
});
test("thin CVD sample remains informational rather than a gate",()=>{
 const flow={windows:{"1m":{deltaContracts:15,trades:2}}};
 const r=buildEntryExit(snap,market,forecast,1000,flow);
 assert.equal(r.flowContext.status,"NO DATA");
 assert.equal(r.contractCall,"PAPER YES WATCH");
});

test("reversal without a known 60s context stays on watch",()=>{
 const r=buildEntryExit({...snap,horizons:{"15s":{direction:"UP"},"60s":{direction:"UNKNOWN"}}},market,forecast,1000);
 assert.equal(r.action,"WATCH BUY XRP");
 assert.equal(r.setupDetail.confirmation,"EARLY WATCH");
 assert.equal(r.signalAgreement.confirmed,false);
});

test("CVD is not labelled contrary when there is no contract candidate",()=>{
 const r=buildEntryExit(snap,market,null,1000,{windows:{"1m":{deltaContracts:15,trades:4}}});
 assert.equal(r.flowContext.status,"NO CANDIDATE");
});

test("pullback trigger is not blocked by counter-trend 15s net return while 60s trend agrees",()=>{
 const pullback={...snap,setup:"PULLBACK",setupSide:"UP",setupScore:85,
  reversal:{score:0,state:"NONE",side:null,triggerReady:false,reasons:[]},
  pullback:{score:85,state:"TRIGGERED",side:"UP",triggerReady:true,reasons:["micro reclaim","MFI aligned"]},
  horizons:{"15s":{direction:"DOWN"},"60s":{direction:"UP"}}};
 const r=buildEntryExit(pullback,market,forecast,1000);
 assert.equal(r.action,"BUY XRP");
 assert.equal(r.signalAgreement.confirmed,true);
 assert.ok(r.signalAgreement.checks.find(x=>x.id==="trend_context").ok);
});
test("reversal watch is not misclassified as a trend-following pullback",()=>{
 const watch={...snap,setup:"REVERSAL WATCH",setupSide:"DOWN",setupScore:45,
  reversal:{score:45,state:"EARLY WARNING",side:"DOWN",triggerReady:false,reasons:["countertrend pressure"]},
  pullback:{score:0,state:"NONE",side:null,triggerReady:false,reasons:[]},
  horizons:{"15s":{direction:"DOWN"},"60s":{direction:"UP"}}};
 const r=buildEntryExit(watch,market,forecast,1000);
 assert.equal(r.action,"WATCH SELL XRP");
 assert.equal(r.signalAgreement.checks.find(x=>x.id==="trend_context").ok,true);
});
