"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {build,spotDirection,tradeDirection,bookDirection}=require("../public/confirmation-panel");
const base={now:100000,status:{cfTimestamp:99000,marketTicker:"T",yesBid:.49,yesAsk:.51},diagnostics:{orderbook:{status:"trusted",entriesBlocked:false,ageMs:1000}},pulse:{status:"LIVE",trend:"UP",momentum60sPct:.02,momentum3mPct:.04},cvd:{lastTradeAgeMs:1000,windows:{"1m":{trades:5,deltaContracts:4}}},mfi:{sides:{yes:{timeframes:{"1m":{ready:true,value:70}}},no:{timeframes:{"1m":{ready:true,value:30}}}}},quoteHistory:[{at:90000,mid:.48},{at:92000,mid:.49},{at:94000,mid:.50},{at:96000,mid:.51}],signalHistory:["UP","UP","UP","DOWN","UP"]};
test("confirmation counts source families, not individual indicators",()=>{const r=build(base);assert.deepEqual(r.families.map(x=>x.name),["Spot","Trades","Book"]);assert.equal(r.agreement.label,"3/3 UP");assert.equal(r.stability.label,"STABLE");});
test("stale sources are excluded rather than counted as neutral",()=>{const r=build({...base,status:{...base.status,cfTimestamp:70000},cvd:{lastTradeAgeMs:50000,windows:{"1m":{trades:0,deltaContracts:0}}},diagnostics:{orderbook:{status:"stale",entriesBlocked:true,ageMs:60000}}});assert.equal(r.agreement.label,"WAIT");assert.equal(r.freshness.label,"0/3");assert.ok(r.warnings.length>=3);});
test("trade family reports internal CVD versus MFI disagreement",()=>{const r=tradeDirection(base.cvd,{sides:{yes:{timeframes:{"1m":{ready:true,value:30}}},no:{timeframes:{"1m":{ready:true,value:70}}}}});assert.equal(r.direction,"WAIT");assert.equal(r.conflict,true);});
test("order book requires a trusted book and enough elapsed quote history",()=>{assert.equal(bookDirection({orderbook:{status:"stale",entriesBlocked:true,ageMs:10}},base.quoteHistory),"WAIT");assert.equal(bookDirection(base.diagnostics,base.quoteHistory),"UP");});
test("spot direction does not overrule conflicting trend and momentum",()=>{assert.equal(spotDirection({status:"LIVE",trend:"UP",momentum60sPct:-.02,momentum3mPct:-.03},1000),"WAIT");});

test("missing momentum is unavailable rather than silently neutral",()=>{assert.equal(spotDirection({status:"LIVE",trend:"UNKNOWN",momentum60sPct:null,momentum3mPct:null},1000),"NEUTRAL");});
