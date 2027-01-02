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
 const feeType=market.feeType||"quadratic",feeMultiplier=num(market.feeMultiplier)??1;
 const feeModelReady=feeType==="quadratic"&&feeMultiplier>=0;
 // Kalshi quadratic taker fee per contract, in cents, rounded upward to
 // 0.01 cent. This compares taking the displayed ask; resting-maker fills
 // have different fee treatment and are not assumed here.
 const takerFeePts=ask=>{if(!feeModelReady||ask===null||ask<=0||ask>=1)return null;const p=ask;const cents=0.07*feeMultiplier*p*(1-p)*100;return Math.ceil(cents*100)/100;};
 const yesGrossEdge=fairYes!==null&&yesAsk!==null?fairYes-yesAsk*100:null;
 const noGrossEdge=fairYes!==null&&noAsk!==null?(100-fairYes)-noAsk*100:null;
 const yesFeePts=takerFeePts(yesAsk),noFeePts=takerFeePts(noAsk);
 const yesEdge=yesGrossEdge!==null&&yesFeePts!==null?yesGrossEdge-yesFeePts:null;
 const noEdge=noGrossEdge!==null&&noFeePts!==null?noGrossEdge-noFeePts:null;
 const candidates=[];
 if(yesEdge!==null)candidates.push({side:"YES",edgePts:yesEdge,grossEdgePts:yesGrossEdge,feePts:yesFeePts});
 if(noEdge!==null)candidates.push({side:"NO",edgePts:noEdge,grossEdgePts:noGrossEdge,feePts:noFeePts});
 candidates.sort((a,b)=>b.edgePts-a.edgePts);
 const candidate=candidates[0]||null;
 const w=flow.windows&&flow.windows["1m"]||{},delta=num(w.deltaContracts),trades=num(w.trades)||0;
 const cvdAligned=!!(candidate&&trades>=3&&delta!==null&&Math.abs(delta)>=0.01&&((candidate.side==="YES"&&delta>0)||(candidate.side==="NO"&&delta<0)));
 const h=snapshot.horizons||{},d15=h["15s"]&&h["15s"].direction||"UNKNOWN",d60=h["60s"]&&h["60s"].direction||"UNKNOWN",d3=h["3m"]&&h["3m"].direction||"UNKNOWN",expected=candidate?(candidate.side==="YES"?"UP":"DOWN"):null;
 const spotAligned=!!(expected&&d15===expected&&d60===expected&&d3===expected);
 const checks=[
 {id:"forecast",ok:fresh,detail:fresh?"Fresh active-contract forecast":"Forecast missing, stale, or mismatched"},
 {id:"calibration",ok:calibratedReady,detail:calibratedReady?"Tier "+tier+" · "+row.decisiveSamples+" decisive outcomes":"Insufficient settled outcomes for calibration"},
 {id:"book",ok:quotesValid,detail:quotesValid?"Trusted orderbook and valid quotes":"Orderbook/quotes not trusted"},
 {id:"fee",ok:feeModelReady,detail:feeModelReady?"Quadratic taker fee · multiplier "+feeMultiplier:"Unsupported or missing fee schedule"},
 {id:"time",ok:seconds!==null&&seconds>45,detail:seconds===null?"Expiry timer unavailable":Math.round(seconds)+"s to expiry"},
 {id:"edge",ok:!!candidate&&candidate.edgePts>=8,detail:candidate?"Best gross edge "+candidate.edgePts.toFixed(1)+" pts (minimum 8)":"No executable ask"},
 {id:"spot",ok:spotAligned,detail:expected?"15s/60s/3m spot alignment "+(spotAligned?"confirmed":"not confirmed"):"No directional candidate"},
 {id:"cvd",ok:cvdAligned,detail:trades+" one-minute Kalshi prints · "+(cvdAligned?"flow aligned":"flow not aligned")}
 ];
 const ready=checks.every(x=>x.ok);
 return {status:ready?"PAPER VALUE SETUP":"WAIT · VALUE FILTER",candidateSide:candidate&&candidate.side||null,rawYesProbability:p,calibratedYesProbability:fairYes,calibrationTier:tier,calibrationSamples:row&&row.decisiveSamples||0,feeType,feeMultiplier,yesGrossEdgePts:yesGrossEdge===null?null:Number(yesGrossEdge.toFixed(2)),noGrossEdgePts:noGrossEdge===null?null:Number(noGrossEdge.toFixed(2)),yesFeePts,noFeePts,yesEdgePts:yesEdge===null?null:Number(yesEdge.toFixed(2)),noEdgePts:noEdge===null?null:Number(noEdge.toFixed(2)),selectedFeePts:candidate?candidate.feePts:null,selectedGrossEdgePts:candidate?Number(candidate.grossEdgePts.toFixed(2)):null,selectedEdgePts:candidate?Number(candidate.edgePts.toFixed(2)):null,cvd:{trades,deltaContracts:delta,aligned:cvdAligned},spot:{"15s":d15,"60s":d60,"3m":d3,aligned:spotAligned},checks,ready,action:ready?"PAPER "+candidate.side+" VALUE WATCH":"WAIT",note:calibratedReady?"Fair value shrinks observed confidence-tier accuracy 50% toward neutral. Edge is after estimated entry taker fee but before depth slippage and fill risk; no exit fee is assumed unless exiting early.":"No fair-value claim until at least 20 decisive official outcomes exist in the active confidence tier and calibration is enabled. No orders are sent."};
}
module.exports={evaluateValue,confidenceTier};
