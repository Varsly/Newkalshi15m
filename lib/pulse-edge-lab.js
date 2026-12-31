"use strict";

// Research-only scalp edge summaries and a conservative XRP markout simulator.
// This does NOT submit orders or model Kalshi fills. Costs are explicit estimates.
function summarizeSetup(rows, setup, horizon) {
  const selected = (rows || []).filter(r => r.setup === setup && ["UP", "DOWN"].includes(r.setupSide) &&
    r.outcomes && r.outcomes[horizon] && ["UP", "DOWN", "FLAT"].includes(r.outcomes[horizon].actual));
  const decisive = selected.filter(r => r.outcomes[horizon].actual !== "FLAT");
  const correct = decisive.filter(r => r.setupSide === r.outcomes[horizon].actual).length;
  const meanReturn = selected.length ? selected.reduce((s,r) => s + Number(r.outcomes[horizon].returnPct || 0),0)/selected.length : null;
  return { signals:selected.length, decisive:decisive.length, correct,
    accuracyPct:decisive.length ? Number((100*correct/decisive.length).toFixed(2)) : null,
    meanUnderlyingReturnPct:meanReturn===null?null:Number(meanReturn.toFixed(5)),
    note:"Signal outcomes are descriptive XRP direction markouts; correlated samples and selection effects remain." };
}
function buildPulseEdgeLab(rows = []) {
  const horizons = {};
  for (const h of ["15s","60s"]) horizons[h] = {
    reversal:summarizeSetup(rows,"REVERSAL",h),
    pullback:summarizeSetup(rows,"PULLBACK",h),
    all:summarizeSetup(rows,"OTHER",h)
  };
  const sampleCount = rows.filter(r => r.setup==="REVERSAL" || r.setup==="PULLBACK").length;
  return { horizons, recordedSignals:sampleCount, minimumEvidence:50,
    status:sampleCount<50?"COLLECTING · TOO LITTLE EVIDENCE":"DESCRIPTIVE RESULTS · NOT VALIDATED",
    note:"No calibrated win probability, no fee-adjusted Kalshi contract edge, no live trading authorization." };
}
function buildSignalQuality(snapshot, feed = {}) {
  const checks = [
    {id:"pulse",ok:snapshot && snapshot.status==="LIVE",detail:snapshot&&snapshot.status==="LIVE"?"Pulse inputs populated":"Pulse history warming or unavailable"},
    {id:"fresh_tick",ok:Number(snapshot&&snapshot.dataAgeMs)<=3000,detail:snapshot&&Number.isFinite(Number(snapshot.dataAgeMs))?"XRP tick age "+Math.round(snapshot.dataAgeMs)+"ms":"No tick age"},
    {id:"book_trusted",ok:feed.bookTrusted===true,detail:feed.bookTrusted===true?"Synchronized book":"Orderbook untrusted; entry gate closed"},
    {id:"quotes_valid",ok:feed.quotesValid===true,detail:feed.quotesValid===true?"Valid non-crossed quotes":"Quotes missing, crossed or invalid"},
    {id:"setup_confirmed",ok:snapshot&&["REVERSAL","PULLBACK"].includes(snapshot.setup)&&Number(snapshot.setupScore)>=70,detail:snapshot&&snapshot.setup? snapshot.setup+" score "+snapshot.setupScore:"No setup"},
    {id:"enough_time",ok:Number(snapshot&&snapshot.secondsLeft)>=30,detail:snapshot&&Number.isFinite(Number(snapshot.secondsLeft))?Math.round(snapshot.secondsLeft)+"s remaining":"Market close time unavailable"}
  ];
  const blockers=checks.filter(c=>!c.ok).map(c=>c.id);
  return {status:blockers.length?"BLOCKED":"PAPER-RESEARCH-READY",allowed:blockers.length===0,
    checks,blockers,paperOnly:true,note:"Gate is diagnostic only. Passing it is not a claim of positive expectancy and does not create an order."};
}
function simulateMarkout(rows = [], history = [], options = {}) {
  const stopPct=Number.isFinite(options.stopPct)?Math.abs(options.stopPct):0.025;
  const targetPct=Number.isFinite(options.targetPct)?Math.abs(options.targetPct):0.04;
  const costPct=Number.isFinite(options.roundTripCostPct)?Math.abs(options.roundTripCostPct):0.012;
  const maxHoldMs=Number.isFinite(options.maxHoldMs)?options.maxHoldMs:60000;
  const points=(history||[]).filter(p=>Number(p.time)>0&&Number(p.price)>0).map(p=>({time:Number(p.time),price:Number(p.price)})).sort((a,b)=>a.time-b.time);
  const trades=[];
  for(const row of rows||[]){
    if(!["REVERSAL","PULLBACK"].includes(row.setup)||!["UP","DOWN"].includes(row.setupSide)||!(Number(row.price)>0))continue;
    const at=Date.parse(row.sampledAt||""); if(!Number.isFinite(at))continue;
    const path=points.filter(p=>p.time>at&&p.time<=at+maxHoldMs); if(!path.length)continue;
    const entry=Number(row.price), sign=row.setupSide==="UP"?1:-1;
    let gross=0,exit=path[path.length-1],exitReason="TIME";
    for(const p of path){const r=(p.price/entry-1)*100*sign; if(r<=-stopPct){gross=-stopPct;exit=p;exitReason="STOP";break;}if(r>=targetPct){gross=targetPct;exit=p;exitReason="TARGET";break;}}
    if(exitReason==="TIME")gross=(exit.price/entry-1)*100*sign;
    trades.push({setup:row.setup,side:row.setupSide,entry,exit:exit.price,exitAt:exit.time,exitReason,grossPct:Number(gross.toFixed(5)),estimatedCostPct:costPct,netPct:Number((gross-costPct).toFixed(5))});
  }
  const wins=trades.filter(t=>t.netPct>0).length, net=trades.reduce((s,t)=>s+t.netPct,0);
  let equity=0,peak=0,maxDrawdown=0;
  const equityCurve=[];
  for(const trade of trades){equity+=trade.netPct;peak=Math.max(peak,equity);maxDrawdown=Math.max(maxDrawdown,peak-equity);equityCurve.push({at:new Date(trade.exitAt).toISOString(),netPct:Number(equity.toFixed(5))});}
  const grossWins=trades.filter(t=>t.netPct>0).reduce((s,t)=>s+t.netPct,0);
  const grossLosses=Math.abs(trades.filter(t=>t.netPct<0).reduce((s,t)=>s+t.netPct,0));
  const winning=trades.filter(t=>t.netPct>0),losing=trades.filter(t=>t.netPct<0);
  const grouped={};for(const setup of ["REVERSAL","PULLBACK"]){const ts=trades.filter(t=>t.setup===setup);grouped[setup]={trades:ts.length,wins:ts.filter(t=>t.netPct>0).length,winRatePct:ts.length?Number((ts.filter(t=>t.netPct>0).length/ts.length*100).toFixed(1)):null,meanNetPct:ts.length?Number((ts.reduce((s,t)=>s+t.netPct,0)/ts.length).toFixed(5)):null};}
  return {status:trades.length?"SIMULATED MARKOUT":"WAITING FOR RESOLVED PATHS",trades:trades.length,wins,winRatePct:trades.length?Number((wins/trades.length*100).toFixed(1)):null,totalNetPct:Number(net.toFixed(5)),meanNetPct:trades.length?Number((net/trades.length).toFixed(5)):null,
    profitFactor:grossLosses?Number((grossWins/grossLosses).toFixed(3)):grossWins?null:null,
    averageWinPct:winning.length?Number((grossWins/winning.length).toFixed(5)):null,
    averageLossPct:losing.length?Number((trades.filter(t=>t.netPct<0).reduce((s,t)=>s+t.netPct,0)/losing.length).toFixed(5)):null,
    maxDrawdownPct:Number(maxDrawdown.toFixed(5)),equityCurve:equityCurve.slice(-100),grouped,assumptions:{stopPct,targetPct,roundTripCostPct:costPct,maxHoldMs},recent:trades.slice(-25).reverse(),paperOnly:true,
    equityMethod:"Additive cumulative percentage-point markout; not compounded account equity.",
    note:"Hypothetical XRP-price markout only: not Kalshi contract fills, queue position, bid/ask execution, latency, or validated profitability. Drawdown is additive percentage-point markout drawdown, not capital-weighted portfolio drawdown. Estimated costs are configurable assumptions, not observed fees."};
}
module.exports={buildPulseEdgeLab,buildSignalQuality,simulateMarkout};
