"use strict";

const DEFAULT_GROUPS = ["trend", "momentum", "meanReversion", "priceAction", "orderFlow", "strikeTime"];
const PHASES = [
  { name: "EARLY", min: 600, max: 900, target: 750 },
  { name: "MID", min: 300, max: 600, target: 450 },
  { name: "LATE", min: 0, max: 300, target: 150 }
];
function directionFor(score, threshold) { return score > threshold ? "yes" : score < -threshold ? "no" : "neutral"; }
function metrics(rows, scoreFor) {
  let directional = 0, correct = 0, yesTotal = 0, noTotal = 0, yesCorrect = 0, noCorrect = 0;
  for (const row of rows) {
    const prediction = directionFor(scoreFor(row), 0.22);
    if (row.result === "yes") yesTotal++; else noTotal++;
    if (prediction === "neutral") continue;
    directional++;
    if (prediction === row.result) { correct++; if (row.result === "yes") yesCorrect++; else noCorrect++; }
  }
  const yesRecall = yesTotal ? yesCorrect / yesTotal : null, noRecall = noTotal ? noCorrect / noTotal : null;
  return { samples: rows.length, markets: new Set(rows.map(row => row.ticker)).size,
    directionalPredictions: directional, coveragePct: rows.length ? Number((directional / rows.length * 100).toFixed(1)) : null,
    directionalAccuracyPct: directional ? Number((correct / directional * 100).toFixed(1)) : null,
    balancedAccuracyPct: yesRecall !== null && noRecall !== null ? Number(((yesRecall + noRecall) * 50).toFixed(1)) : null,
    yesOutcomes: yesTotal, noOutcomes: noTotal };
}
/** Research-only leave-one-group-out evaluation on settled contracts. */
function technicalIndicatorAblation(rows, options = {}) {
  const groups = Array.isArray(options.groups) && options.groups.length ? options.groups : DEFAULT_GROUPS;
  const threshold = Number.isFinite(Number(options.threshold)) ? Number(options.threshold) : 0.22;
  const eligible = (Array.isArray(rows) ? rows : []).filter(row => {
    const secondsLeft = Number(row?.technical?.adaptive?.secondsLeft), values = row?.technical?.groups;
    return (row.result === "yes" || row.result === "no") && row.settlement &&
      row.settlement.ruleVersion === "cf-opening-average-v2" && typeof row.ticker === "string" && row.ticker.length > 0 &&
      Number.isFinite(secondsLeft) && secondsLeft >= 0 && secondsLeft <= 900 && Array.isArray(values) &&
      groups.every(name => values.some(group => group.name === name && Number.isFinite(Number(group.score)) &&
        Number.isFinite(Number(group.weight)) && Number(group.weight) > 0));
  });
  const selected = new Map();
  for (const row of eligible) {
    const secondsLeft = Number(row.technical.adaptive.secondsLeft);
    const phase = PHASES.find(item => secondsLeft >= item.min && secondsLeft <= item.max);
    if (!phase) continue;
    const key = row.ticker + "|" + phase.name, distance = Math.abs(secondsLeft - phase.target), current = selected.get(key);
    if (!current || distance < current.distance ||
      (distance === current.distance && String(row.sampledAt || "") < String(current.row.sampledAt || ""))) {
      selected.set(key, { row, distance, phase: phase.name });
    }
  }
  const samples = [...selected.values()], chosenRows = samples.map(item => item.row);
  const thresholdUsed = Number.isFinite(Number(options.threshold)) ? Number(options.threshold) : 0.22;
  const scoreWith = (row, excluded) => {
    const active = row.technical.groups.filter(group => groups.includes(group.name) && group.name !== excluded);
    const weight = active.reduce((sum, group) => sum + Number(group.weight), 0);
    return weight > 0 ? active.reduce((sum, group) => sum + Number(group.score) * Number(group.weight), 0) / weight : 0;
  };
  const calcMetrics = (subset, excluded) => {
    let directional=0, correct=0, yesTotal=0, noTotal=0, yesCorrect=0, noCorrect=0;
    for (const row of subset) {
      const score=scoreWith(row,excluded), prediction=score>thresholdUsed?"yes":score< -thresholdUsed?"no":"neutral";
      if(row.result==="yes")yesTotal++;else noTotal++;
      if(prediction==="neutral")continue;
      directional++;if(prediction===row.result){correct++;if(row.result==="yes")yesCorrect++;else noCorrect++;}
    }
    const yr=yesTotal?yesCorrect/yesTotal:null,nr=noTotal?noCorrect/noTotal:null;
    return {samples:subset.length,markets:new Set(subset.map(x=>x.ticker)).size,directionalPredictions:directional,
      coveragePct:subset.length?Number((directional/subset.length*100).toFixed(1)):null,
      directionalAccuracyPct:directional?Number((correct/directional*100).toFixed(1)):null,
      balancedAccuracyPct:yr!==null&&nr!==null?Number(((yr+nr)*50).toFixed(1)):null,yesOutcomes:yesTotal,noOutcomes:noTotal};
  };
  const baseline=calcMetrics(chosenRows,null);
  const ablations=groups.map(name=>{
    const result=calcMetrics(chosenRows,name);
    return {removedGroup:name,...result,
      deltaAccuracyPp:baseline.directionalAccuracyPct===null||result.directionalAccuracyPct===null?null:Number((result.directionalAccuracyPct-baseline.directionalAccuracyPct).toFixed(1)),
      deltaCoveragePp:baseline.coveragePct===null||result.coveragePct===null?null:Number((result.coveragePct-baseline.coveragePct).toFixed(1)),
      interpretation:result.directionalAccuracyPct===null||baseline.directionalAccuracyPct===null?"INSUFFICIENT DIRECTIONAL SAMPLE":
        result.directionalAccuracyPct>baseline.directionalAccuracyPct?"REMOVAL IMPROVED ACCURACY":
        result.directionalAccuracyPct<baseline.directionalAccuracyPct?"REMOVAL REDUCED ACCURACY":"NO ACCURACY CHANGE"};
  }).sort((a,b)=>(b.deltaAccuracyPp??-Infinity)-(a.deltaAccuracyPp??-Infinity));
  const byPhase=PHASES.map(phase=>{const subset=samples.filter(x=>x.phase===phase.name).map(x=>x.row);return {phase:phase.name,...calcMetrics(subset,null)};});
  return {status:chosenRows.length<(Number.isInteger(options.minimumSample)?options.minimumSample:30)?"COLLECTING · INSUFFICIENT MARKET-PHASE SAMPLE":"RESEARCH DIAGNOSTIC · NO AUTOMATIC CHANGES",
    method:"Settled YES/NO outcomes; one snapshot per market in each early/mid/late contract-life phase; leave one technical group out and recompute the weighted composite.",
    threshold:thresholdUsed,eligibleSnapshots:eligible.length,marketPhaseSamples:chosenRows.length,
    distinctMarkets:new Set(chosenRows.map(x=>x.ticker)).size,baseline,ablations,byPhase,
    caveats:"Only outcomes graded against the CF opening-average settlement rule are eligible. Directional accuracy is conditional on non-neutral calls; coverage is reported separately. Repeated phases from the same market remain correlated. This is not a calibrated probability or causal test. VWAP is currently a tick-weighted proxy, and several price-derived groups are correlated.",
    appliedToLiveSignals:false,autoPromotion:false};
}
module.exports={technicalIndicatorAblation,DEFAULT_GROUPS,PHASES};
