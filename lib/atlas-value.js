"use strict";
function num(v){const x=Number(v);return Number.isFinite(x)?x:null;}
function confidenceTier(pct){const c=Math.max(pct,100-pct);if(c<60)return "50–59%";if(c<70)return "60–69%";if(c<80)return "70–79%";return "80–100%";}
function evaluateValue({forecast,market={},calibration={},flow={},snapshot={},now=Date.now()}={}){
 const p=num(forecast&&forecast.yesProbability),sampled=Date.parse(forecast&&forecast.sampledAt||"");
 const fresh=!!(forecast&&forecast.forecastMode==="strike_expiry_projection"&&forecast.ticker===market.ticker&&Number.isFinite(sampled)&&now-sampled>=-30000&&now-sampled<=45000&&p!==null&&p>=0&&p<=100);
 const tier=p===null?null:confidenceTier(p),row=(calibration.confidenceTiers||[]).find(x=>x.label===tier);
 const calibratedReady=calibration.adaptiveReady===true&&!!row&&Number(row.decisiveSamples)>=20&&num(row.accuracy)!==null;
 const calibratedConfidence=calibratedReady?50+(Number(row.accuracy)-50)*0.5:null;
 const fairYes=p===null?null:calibratedReady?(p>=50?calibratedConfidence:100-calibratedConfidence):null;
 const quotesValid=market.quotesValid===true&&market.bookTrusted===true,seconds=num(market.secondsToClose),yesAsk=num(market.yesAsk),noAsk=num(market.noAsk);
 const yesEdge=fairYes!==null&&yesAsk!==null?fairYes-yesAsk*100:null,noEdge=fairYes!==null&&noAsk!==null?(100-fairYes)-noAsk*100:null;
 const candidate=yesEdge===null&&noEdge===null?null:(yesEdge>=noEdge?{side:"YES",edgePts:yesEdge}:{side:"NO",edgePts:noEdge});
 const w=flow.windows&&flow.windows["1m"]||{},delta=num(w.deltaContracts),trades=num(w.trades)||0;
 const cvdAligned=!!(candidate&&trades>=3&&delta!==null&&Math.abs(delta)>=0.01&&((candidate.side==="YES"&&delta>0)||(candidate.side==="NO"&&delta<0)));
 const h=snapshot.horizons||{},d15=h["15s"]&&h["15s"].direction||"UNKNOWN",d60=h["60s"]&&h["60s"].direction||"UNKNOWN",d3=h["3m"]&&h["3m"].direction||"UNKNOWN",expected=candidate?(candidate.side==="YES"?"UP":"DOWN"):null;
 const spotAligned=!!(expected&&d15===expected&&d60===expected&&d3===expected);
 const checks=[
 {id:"forecast",ok:fresh,detail:fresh?"Fresh active-contract forecast":"Forecast missing, stale, or mismatched"},
 {id:"calibration",ok:calibratedReady,detail:calibratedReady?"Tier "+tier+" · "+row.decisiveSamples+" decisive outcomes":"Insufficient settled outcomes for calibration"},
 {id:"book",ok:quotesValid,detail:quotesValid?"Trusted orderbook and valid quotes":"Orderbook/quotes not trusted"},
 {id:"time",ok:seconds!==null&&seconds>45,detail:seconds===null?"Expiry timer unavailable":Math.round(seconds)+"s to expiry"},
 {id:"edge",ok:!!candidate&&candidate.edgePts>=8,detail:candidate?"Best gross edge "+candidate.edgePts.toFixed(1)+" pts (minimum 8)":"No executable ask"},
 {id:"spot",ok:spotAligned,detail:expected?"15s/60s/3m spot alignment "+(spotAligned?"confirmed":"not confirmed"):"No directional candidate"},
 {id:"cvd",ok:cvdAligned,detail:trades+" one-minute Kalshi prints · "+(cvdAligned?"flow aligned":"flow not aligned")}
 ];
 const ready=checks.every(x=>x.ok);
 return {status:ready?"PAPER VALUE SETUP":"WAIT · VALUE FILTER",candidateSide:candidate&&candidate.side||null,rawYesProbability:p,calibratedYesProbability:fairYes,calibrationTier:tier,calibrationSamples:row&&row.decisiveSamples||0,yesEdgePts:yesEdge===null?null:Number(yesEdge.toFixed(2)),noEdgePts:noEdge===null?null:Number(noEdge.toFixed(2)),selectedEdgePts:candidate?Number(candidate.edgePts.toFixed(2)):null,cvd:{trades,deltaContracts:delta,aligned:cvdAligned},spot:{"15s":d15,"60s":d60,"3m":d3,aligned:spotAligned},checks,ready,action:ready?"PAPER "+candidate.side+" VALUE WATCH":"WAIT",note:calibratedReady?"Fair value shrinks observed confidence-tier accuracy 50% toward neutral. Edge is before fees, slippage and fill risk.":"No fair-value claim until at least 20 decisive official outcomes exist in the active confidence tier and calibration is enabled. No orders are sent."};
}
module.exports={evaluateValue,confidenceTier};
