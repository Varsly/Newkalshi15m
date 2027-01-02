"use strict";
function classifyRegime(history, now = Date.now()) {
  const points = (history || []).filter(p => Number(p.time) <= now && Number(p.price) > 0);
  const at = seconds => {
    for (let i=points.length-1;i>=0;i--) if (Number(points[i].time)<=now-seconds*1000) return Number(points[i].price);
    return null;
  };
  const price = points.length ? Number(points[points.length-1].price) : null;
  const p30=at(30), p90=at(90), p180=at(180);
  if (!(price>0 && p30>0 && p90>0)) return {regime:"WARMING",confidence:0,trend30sPct:null,trend90sPct:null,volatility30sPct:null,trendEfficiency:null,reason:"Need at least 90 seconds of valid history."};
  const r30=(price/p30-1)*100, r90=(price/p90-1)*100;
  const recent=points.filter(p=>Number(p.time)>=now-30000);
  const returns=[]; let pathMove=0;
  for(let i=1;i<recent.length;i++){const a=Number(recent[i-1].price),b=Number(recent[i].price); if(a>0&&b>0){const r=(b/a-1)*100;returns.push(r);pathMove+=Math.abs(r);}}
  const vol=returns.length?Math.sqrt(returns.reduce((s,r)=>s+r*r,0)/returns.length):0;
  const efficiency=pathMove>0?Math.abs(r30)/pathMove:0;
  const aligned=Math.sign(r30)===Math.sign(r90)&&Math.abs(r30)>0.001;
  let regime="RANGE", confidence=45, reason="Short-term movement lacks a persistent directional signal.";
  if(vol>0.012 && efficiency<0.22){regime="HIGH_VOL_CHOP";confidence=65;reason="Elevated tick volatility with low directional efficiency.";}
  else if(aligned&&efficiency>0.42&&Math.abs(r90)>0.003){regime="TREND";confidence=Math.min(90,55+efficiency*35);reason="30s and 90s returns align with directional efficiency.";}
  else if(vol<0.0025&&Math.abs(r30)<0.003){regime="LOW_VOL";confidence=60;reason="Quiet tape and limited short-horizon displacement.";}
  else if(!aligned){regime="TRANSITION";confidence=55;reason="Short and medium horizons disagree; trend may be changing.";}
  return {regime,confidence:Number(confidence.toFixed(1)),trend30sPct:Number(r30.toFixed(5)),trend90sPct:Number(r90.toFixed(5)),volatility30sPct:Number(vol.toFixed(6)),trendEfficiency:Number(efficiency.toFixed(4)),reason,observations:recent.length};
}
function modelTournament(rows) {
 const names=["momentum","meanReversion","mfi14SpotFast","priceActionFast","macdFast","orderFlow","marketImplied"];
 const result={};
 for(const name of names){
  const resolved=(rows||[]).filter(r=>(r.result==="yes"||r.result==="no")&&r.settlement&&r.settlement.ruleVersion==="cf-opening-average-v2"&&r.components&&Number.isFinite(Number(r.components[name])));
  const scored=resolved.map(r=>({p:Math.max(0,Math.min(100,Number(r.components[name])))/100,y:r.result==="yes"?1:0}));
  const brier=scored.length?scored.reduce((s,x)=>s+(x.p-x.y)**2,0)/scored.length:null;
  const directional=scored.filter(x=>x.p>=0.55||x.p<=0.45);
  const correct=directional.filter(x=>(x.p>=0.55?1:0)===x.y).length;
  result[name]={samples:scored.length,brier:brier===null?null:Number(brier.toFixed(5)),directionalSamples:directional.length,accuracy:directional.length?Number((correct/directional.length*100).toFixed(1)):null,rankScore:scored.length>=30&&brier!==null?Number((1-brier).toFixed(5)):null,status:scored.length<30?"INSUFFICIENT SAMPLE":"SCORING"};
 }
 return {models:result,ranked:names.map(n=>({name:n,...result[n]})).filter(x=>x.rankScore!==null).sort((a,b)=>b.rankScore-a.rankScore),minimumPromotionSample:30,note:"Per-component outcomes are evaluated only after official settlement. Market-implied is a benchmark, not independent alpha. Research ranking only; no model automatically promoted."};
}

function combinations(items, size) {
  const output = [];
  function visit(start, picked) {
    if (picked.length === size) { output.push([...picked]); return; }
    for (let i = start; i <= items.length - (size - picked.length); i++) {
      picked.push(items[i]); visit(i + 1, picked); picked.pop();
    }
  }
  visit(0, []);
  return output;
}
function brierFor(rows, probabilityFor) {
  if (!rows.length) return null;
  return rows.reduce((sum, row) => {
    const p = Math.max(0, Math.min(1, probabilityFor(row)));
    const y = row.result === "yes" ? 1 : 0;
    return sum + (p - y) ** 2;
  }, 0) / rows.length;
}
function indicatorCombinationTournament(rows, options = {}) {
  const names = options.components || ["momentum", "meanReversion", "mfi14SpotFast", "priceActionFast", "macdFast", "orderFlow", "marketImplied"];
  const minimumSample = Number.isInteger(options.minimumSample) ? options.minimumSample : 30;
  const complete = (Array.isArray(rows) ? rows : []).filter(row =>
    (row.result === "yes" || row.result === "no") && row.settlement &&
    row.settlement.ruleVersion === "cf-opening-average-v2" && row.components &&
    names.every(name => Number.isFinite(Number(row.components[name]))));
  const benchmarkMarket = brierFor(complete, row => Number(row.components.marketImplied) / 100);
  const benchmarkEnsembleRows = complete.filter(row => Number.isFinite(Number(row.yesProbability)));
  const benchmarkEnsemble = brierFor(benchmarkEnsembleRows, row => Number(row.yesProbability) / 100);
  const results = [];
  for (const size of [2, 3]) {
    for (const group of combinations(names, size)) {
      const brier = brierFor(complete, row =>
        group.reduce((sum, name) => sum + Number(row.components[name]) / 100, 0) / group.length);
      results.push({ components: group, samples: complete.length,
        brier: brier === null ? null : Number(brier.toFixed(5)),
        skillVs50: brier === null ? null : Number((0.25 - brier).toFixed(5)),
        deltaVsMarketImplied: brier === null || benchmarkMarket === null ? null : Number((brier - benchmarkMarket).toFixed(5)),
        deltaVsChampion: brier === null || benchmarkEnsemble === null ? null : Number((brier - benchmarkEnsemble).toFixed(5)) });
    }
  }
  const ranked = results.filter(result => result.brier !== null).sort((a, b) => a.brier - b.brier);
  return { status: complete.length < minimumSample ? "COLLECTING · INSUFFICIENT COMPLETE-CASE SAMPLE" : "RESEARCH RANKING · NOT PROMOTED",
    completeCaseSamples: complete.length, minimumSample, candidateCount: results.length,
    benchmark: { marketImpliedBrier: benchmarkMarket === null ? null : Number(benchmarkMarket.toFixed(5)),
      championBrier: benchmarkEnsemble === null ? null : Number(benchmarkEnsemble.toFixed(5)),
      note: "Benchmarks use the same complete-case rows where available." },
    top10: ranked.slice(0, 10), bottom5: ranked.slice(-5).reverse(),
    method: "Arithmetic-mean probability across each 2- or 3-component group; Brier scored on the same complete-case settled sample.",
    caveats: "Only outcomes graded against the CF opening-average settlement rule are eligible. These are exploratory combinations, not fitted weights. Component scores may be correlated, and complete-case filtering can reduce sample size. No combination is promoted or applied to Pulse or paper entries.",
    appliedToLiveSignals: false, autoPromotion: false };
}

module.exports={classifyRegime,modelTournament,indicatorCombinationTournament};
