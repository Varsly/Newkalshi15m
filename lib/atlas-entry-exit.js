"use strict";
function n(v){const x=Number(v);return Number.isFinite(x)?x:null;}
function buildEntryExit(snapshot, market={}, forecast=null, now=Date.now(), flow=null){
 const price=n(snapshot&&snapshot.price), score=n(snapshot&&snapshot.setupScore)||0, side=snapshot&&snapshot.setupSide;
 const tickAge=n(market.tickAgeMs), secondsLeft=n(market.secondsToClose);
 const snapshotLive=!!(snapshot&&snapshot.status==="LIVE");
 const snapshotAge=n(snapshot&&snapshot.dataAgeMs);
 const spotChecks=[
  {id:"price",ok:price>0,detail:price>0?"XRP spot price valid":"Waiting for live XRP price"},
  {id:"snapshot",ok:snapshotLive,detail:snapshotLive?"Pulse snapshot live": "Pulse snapshot not live ("+(snapshot&&snapshot.status||"missing")+")"},
  {id:"fresh",ok:tickAge!==null&&tickAge>=-30000&&tickAge<=15000,detail:tickAge===null?"No benchmark timestamp":"XRP tick age "+Math.max(0,Math.round(tickAge/1000))+"s"},
  {id:"snapshot-age",ok:snapshotAge===null||snapshotAge<=5000,detail:snapshotAge===null?"Snapshot age unavailable":"Pulse snapshot age "+Math.max(0,Math.round(snapshotAge/1000))+"s"}
 ];
 const spotReady=spotChecks.every(x=>x.ok);
 const reversal=snapshot&&snapshot.reversal||{}, pullback=snapshot&&snapshot.pullback||{};
 const setupName=snapshot&&snapshot.setup||"WAIT";
 const setupReasons=[...(reversal.reasons||[]),...(pullback.reasons||[])];
 const horizon15=snapshot&&snapshot.horizons&&snapshot.horizons["15s"]&&snapshot.horizons["15s"].direction||"UNKNOWN";
 const horizon60=snapshot&&snapshot.horizons&&snapshot.horizons["60s"]&&snapshot.horizons["60s"].direction||"UNKNOWN";
 const validSide=["UP","DOWN"].includes(side);
 const isReversal=setupName==="REVERSAL"||setupName==="REVERSAL WATCH";
 const isPullback=setupName==="PULLBACK"||setupName==="PULLBACK WATCH";
 const shortAligned=validSide&&horizon15===side;
 const mediumAligned=validSide&&horizon60===side;
 const reversalTriggered=!!reversal.triggerReady;
 const pullbackTriggered=!!pullback.triggerReady;
 const setupTriggerReady=isReversal?reversalTriggered:isPullback?pullbackTriggered:false;
 const contextReady=isReversal?["UP","DOWN"].includes(horizon60):isPullback?mediumAligned:false;
 const confirmationChecks=[
  {id:"setup_strength",ok:score>=70,detail:"Setup strength "+score+"/100"},
  {id:"setup_trigger",ok:setupTriggerReady,detail:isPullback?"Pullback micro-reclaim and MFI trigger "+(pullbackTriggered?"ready":"not ready"):isReversal?"Reversal structure, follow-through and MFI trigger "+(reversalTriggered?"ready":"not ready"):"No recognized setup trigger"},
  {id:"trend_context",ok:contextReady,detail:isReversal?"60s context "+horizon60+" (may oppose a reversal by design)":isPullback?"60s trend "+horizon60+" vs pullback "+(side||"UNKNOWN"):"No trend context"}
 ];
 const confirmationCount=confirmationChecks.filter(x=>x.ok).length;
 const agreementPct=Math.round(confirmationCount/confirmationChecks.length*100);
 const confirmed=score>=70&&validSide&&setupTriggerReady&&contextReady&&(isReversal?shortAligned:true);
 let action="WAIT", reason="No early reversal or pullback pattern yet.";
 if(!spotReady) reason="Spot signal paused: XRP benchmark is missing or stale.";
 else if(confirmed){action=side==="UP"?"BUY XRP":"SELL XRP";reason=isPullback?"Confirmed pullback micro-reclaim with aligned spot MFI and "+horizon60+" trend context. Paper/research only.":"Confirmed reversal structure with "+horizon15+" short-term follow-through and valid 60s context. Paper/research only.";}
 else if(score>=35&&validSide){action=(side==="UP"?"WATCH BUY":"WATCH SELL")+" XRP";reason=score>=70?"Setup score is high, but timeframe confirmation is incomplete: "+confirmationChecks.filter(x=>!x.ok).map(x=>x.detail).join("; "):"Early setup forming, not confirmed. Wait for follow-through before treating it as an entry.";}
 else if(score>=35&&setupReasons.length)reason="Setup developing, but confirmation threshold not reached. "+setupReasons.join("; ");
 const contractChecks=[
  {id:"book",ok:market.bookTrusted===true,detail:market.bookTrusted===true?"Kalshi orderbook trusted":"Kalshi orderbook not trusted"},
  {id:"quotes",ok:market.quotesValid===true,detail:market.quotesValid===true?"Kalshi bid/ask quotes valid":"Kalshi quotes missing, crossed, or invalid"},
  {id:"time",ok:secondsLeft!==null&&secondsLeft>45,detail:secondsLeft===null?"Kalshi expiry timer unavailable":Math.round(secondsLeft)+"s to expiry"}
 ];
 const forecastAt=Date.parse(forecast&&forecast.sampledAt||"");
 const forecastAgeMs=Number.isFinite(forecastAt)?now-forecastAt:null;
 const forecastValid=!!(forecast&&forecast.forecastMode==="strike_expiry_projection"&&forecast.ticker===market.ticker&&
  forecastAgeMs!==null&&forecastAgeMs>=-30000&&forecastAgeMs<=45000&&n(forecast.yesProbability)!==null&&n(forecast.yesProbability)>=0&&n(forecast.yesProbability)<=100);
 contractChecks.push({id:"forecast",ok:forecastValid,detail:forecastValid?"Fresh Shadow forecast matches active contract":"Shadow forecast missing, stale, directional-only, or for another contract"});
 const contractReady=contractChecks.every(x=>x.ok);
 const yesProb=forecastValid?n(forecast.yesProbability):null, yesAsk=n(market.yesAsk), noAsk=n(market.noAsk);
 const contract=[];
 if(yesProb!==null&&yesAsk!==null&&yesAsk>0&&yesAsk<1)contract.push({side:"YES",modelPct:yesProb,ask:yesAsk*100,edgePts:yesProb-yesAsk*100});
 if(yesProb!==null&&noAsk!==null&&noAsk>0&&noAsk<1)contract.push({side:"NO",modelPct:100-yesProb,ask:noAsk*100,edgePts:(100-yesProb)-noAsk*100});
 const best=contract.sort((a,b)=>b.edgePts-a.edgePts)[0];
 const contractCall=!contractReady?"CONTRACT WAIT · "+contractChecks.filter(x=>!x.ok).map(x=>x.detail).join("; "):best&&best.edgePts>=8?"PAPER "+best.side+" WATCH":"WAIT · NO RAW MODEL/ASK GAP ≥8 PTS";
 const flowWindow=flow&&flow.windows&&flow.windows["1m"]||{};
 const flowDelta=n(flowWindow.deltaContracts), flowTrades=n(flowWindow.trades)||0;
 const flowSide=best&&best.side||null;
 let flowStatus="NO DATA";
 if(flowTrades>=3&&flowDelta!==null){
  if(!flowSide)flowStatus="NO CANDIDATE";
  else if(Math.abs(flowDelta)<0.01)flowStatus="NEUTRAL";
  else flowStatus=(flowSide==="YES"&&flowDelta>0)||(flowSide==="NO"&&flowDelta<0)?"ALIGNED":"CONTRARY";
 }
 const flowContext={status:flowStatus,candidateSide:flowSide,deltaContracts:flowDelta,trades:flowTrades,
  source:"Kalshi YES-contract taker flow",note:"Context only; contract CVD is not XRP spot order flow and does not independently validate an edge."};
 const exit={long:"NO LONG POSITION TRACKED",short:"NO SHORT POSITION TRACKED"};
 if(spotReady&&side==="DOWN"&&score>=35)exit.long="EXIT LONG WATCH · bearish setup "+score+"/100";
 if(spotReady&&side==="UP"&&score>=35)exit.short="EXIT SHORT WATCH · bullish setup "+score+"/100";
 return {at:new Date(now).toISOString(),status:spotReady?"SPOT FEED READY":"SPOT FEED BLOCKED",action,entrySide:side||null,entryType:setupName,setupScore:score,reason,signalAgreement:{score:agreementPct,confirmed,checks:confirmationChecks,method:"Percentage of explicit rule checks passed; not a win probability."},
  checks:spotChecks,setupDetail:{trend:snapshot&&snapshot.trend||"UNKNOWN",reversal:{score:n(reversal.score)||0,state:reversal.state||"NONE",side:reversal.side||null,triggerReady:!!reversal.triggerReady,reasons:reversal.reasons||[]},pullback:{score:n(pullback.score)||0,state:pullback.state||"NONE",side:pullback.side||null,triggerReady:!!pullback.triggerReady,reasons:pullback.reasons||[]},confirmation:confirmed?"CONFIRMED":score>=35?"EARLY WATCH":"NO SETUP"},
  exitRadar:exit,contractCall,bestContract:best||null,contractChecks,flowContext,market:{price,secondsLeft,ticker:market.ticker||null},paperOnly:true,
  forecast:{valid:forecastValid,ageMs:forecastAgeMs,mode:forecast&&forecast.forecastMode||null,ticker:forecast&&forecast.ticker||null},
  disclaimer:"Setup strength is heuristic, not win probability or proven edge. No position is tracked and no order is sent. Contract gap compares an uncalibrated Shadow score to asks; watch-only."};
}
module.exports={buildEntryExit};
