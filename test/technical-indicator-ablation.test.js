"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {technicalIndicatorAblation}=require("../lib/technical-indicator-ablation");
const names=["trend","momentum","meanReversion","priceAction","orderFlow","strikeTime"];
function makeRow(ticker,secondsLeft,result,values,sampledAt=""){return {ticker,sampledAt,result,settlement:{ruleVersion:"cf-opening-average-v2"},technical:{adaptive:{secondsLeft},groups:names.map((name,i)=>({name,score:values[i],weight:[.24,.24,.16,.16,.10,.10][i]}))}};}
test("ablation selects one nearest-midpoint observation per market phase",()=>{
 const rows=[makeRow("A",890,"yes",[1,1,1,1,1,1],"a"),makeRow("A",750,"yes",[1,1,1,1,1,1],"b"),makeRow("A",700,"no",[-1,-1,-1,-1,-1,-1],"c"),makeRow("A",450,"yes",[1,1,1,1,1,1],"d"),makeRow("B",150,"no",[-1,-1,-1,-1,-1,-1],"e")];
 const report=technicalIndicatorAblation(rows);assert.equal(report.eligibleSnapshots,5);assert.equal(report.marketPhaseSamples,3);assert.equal(report.distinctMarkets,2);assert.equal(report.baseline.samples,3);assert.equal(report.baseline.directionalAccuracyPct,100);assert.equal(report.appliedToLiveSignals,false);
});
test("missing groups and unresolved outcomes are excluded",()=>{
 const row=makeRow("A",450,"yes",[1,1,1,1,1,1]),missing=makeRow("B",450,"no",[1,1,1,1,1,1]);missing.technical.groups.pop();const unresolved=makeRow("C",450,null,[1,1,1,1,1,1]);
 const report=technicalIndicatorAblation([row,missing,unresolved]);assert.equal(report.eligibleSnapshots,1);assert.equal(report.marketPhaseSamples,1);assert.match(report.status,/COLLECTING/);
});
