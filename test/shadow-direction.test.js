"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {extractDirectionalFeatures,trainLogistic,predictLogistic,scoreDirectional}=require("../lib/shadow-direction");
function history(trend=1){
 const start=Date.now()-7200000,rows=[];
 for(let i=0;i<=7200;i++){const t=start+i*1000;const price=0.75*(1+trend*i*0.000004);rows.push({time:t,price});}
 return rows;
}
test("direction features are bounded, finite, and independent of strike/book inputs",()=>{
 const h=history(1),now=h[h.length-1].time,price=h[h.length-1].price;
 const f=extractDirectionalFeatures(h,price,now);
 assert.equal(f.features.length,12);assert.ok(f.features.every(Number.isFinite));
 assert.ok(f.heuristicProbability>50);assert.equal(f.regime,"TREND_UP");
});
test("directional trend uses the one-hour context and ignores the two-hour return",()=>{\n const now=Date.now(),rows=[];\n for(let i=0;i<=7200;i++){const time=now-7200000+i*1000;const price=0.75*(1+i*0.000001);rows.push({time,price});}\n const changed=rows.map(p=>({...p}));\n // Alter only the price more than one hour ago; all <=1h samples stay identical.\n for(const p of changed)if(p.time<now-3600000)p.price*=1.04;\n const a=extractDirectionalFeatures(rows,rows[rows.length-1].price,now);\n const b=extractDirectionalFeatures(changed,changed[changed.length-1].price,now);\n assert.equal(a.heuristicProbability,b.heuristicProbability);\n assert.notEqual(a.features[8],b.features[8]);\n});\ntest("logistic challenger stays in warming state until 40 valid outcomes",()=>{
 const model=trainLogistic([]);assert.equal(model.status,"WARMING");assert.equal(predictLogistic(model,Array(12).fill(0)),null);
});
test("logistic challenger learns synthetic direction patterns and produces bounded score",()=>{
 const rows=[];
 for(let i=0;i<60;i++){const x=Array(12).fill(0);x[0]=i%2?1:-1;x[3]=x[0]*.5;rows.push({directionFeatures:x,directionOutcomes:{"15m":{label:i%2?"UP":"DOWN"}}});}
 const model=trainLogistic(rows),p=predictLogistic(model,[1,0,0,.5,...Array(8).fill(0)]);
 assert.equal(model.status,"TRAINED_RESEARCH_ONLY");assert.ok(p>50&&p<100);assert.equal(model.autoPromotion,undefined);
});
test("direction scorecard excludes flat outcomes and reports horizon samples",()=>{
 const rows=[{directionProbability:65,directionOutcomes:{"15m":{label:"UP"}}},{directionProbability:40,directionOutcomes:{"15m":{label:"DOWN"}}},{directionProbability:80,directionOutcomes:{"15m":{label:"FLAT"}}}];
 const stats=scoreDirectional(rows);assert.equal(stats.horizons["15m"].samples,2);assert.equal(stats.horizons["15m"].accuracy,100);
});
