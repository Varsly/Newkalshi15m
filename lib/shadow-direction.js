"use strict";

// XRP-only directional research. Independent of strike, Kalshi quotes, and orderbook.
// Hand-built score is a baseline; logistic challenger trains only on past resolved 15m outcomes.
// Neither score is calibrated or connected to paper/live order decisions.
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const logistic=x=>100/(1+Math.exp(-clamp(x,-5,5)));
function pointAt(history,now,seconds){
  for(let i=history.length-1;i>=0;i--){const p=history[i];if(Number(p.time)<=now-seconds*1000&&Number(p.price)>0)return Number(p.price);}
  return null;
}
function pct(now,before){return before>0?(now/before-1)*100:null;}
function extractDirectionalFeatures(history,price,now=Date.now()){
 const horizons=[5,15,30,60,180,300,900,3600,7200];
 const returns={}; for(const s of horizons){const p=pointAt(history,now,s);returns[s]=p?pct(price,p):null;}
 const recent=history.filter(p=>Number(p.time)>=now-60000&&Number(p.time)<=now).map(p=>Number(p.price)).filter(p=>p>0);
 const path=[];for(let i=1;i<recent.length;i++)path.push(pct(recent[i],recent[i-1]));
 const vol=path.length?Math.sqrt(path.reduce((s,x)=>s+x*x,0)/path.length):null;
 const pathAbs=path.reduce((s,x)=>s+Math.abs(x),0);
 const efficiency=pathAbs>0?Math.abs(returns[60]||0)/pathAbs:0;
 const range15=history.filter(p=>Number(p.time)>=now-90000&&Number(p.time)<=now).map(p=>Number(p.price)).filter(p=>p>0);
 const low=range15.length?Math.min(...range15):null, high=range15.length?Math.max(...range15):null;
 const rangePos=low!==null&&high>low?(price-low)/(high-low):0.5;
 const r5=returns[5]||0,r15=returns[15]||0,r30=returns[30]||0,r60=returns[60]||0,r180=returns[180]||0,r300=returns[300]||0,r900=returns[900]||0,r3600=returns[3600]||0,r7200=returns[7200]||0;
 // Feature scales are fixed and bounded to make online logistic training stable.
 const vector=[
  clamp(r5/.025,-4,4),clamp(r15/.04,-4,4),clamp(r30/.06,-4,4),
  clamp(r60/.10,-4,4),clamp(r180/.18,-4,4),clamp(r300/.25,-4,4),
  clamp(r900/.40,-4,4),clamp(r3600/.75,-4,4),clamp(r7200/1.0,-4,4),
  clamp((rangePos-.5)*2,-1,1),clamp(efficiency,0,1),
  clamp((vol||0)/.02,0,4)
 ];
 const aligned=Math.sign(r60||0)===Math.sign(r180||0)&&Math.sign(r180||0)===Math.sign(r300||0);
 const reverses=Math.sign(r15||0)!==Math.sign(r60||0)&&Math.abs(r15||0)>.015&&Math.abs(r60||0)>.025;
 let regime="RANGE",reason="Mixed/weak returns; direction signal lacks follow-through.",regimeConfidence=42;
 if((vol||0)>.018&&efficiency<.22){regime="HIGH_VOL_CHOP";reason="High tick volatility but low net directional efficiency.";regimeConfidence=70;}
 else if(aligned&&efficiency>.38&&Math.abs(r300)>.05){regime=Math.sign(r300)>0?"TREND_UP":"TREND_DOWN";reason="1m/3m/5m returns align and price path is directional.";regimeConfidence=clamp(50+efficiency*40,50,90);}
 else if(reverses){regime="PULLBACK_OR_REVERSAL";reason="Short horizon opposes 1m momentum; reversal/pullback risk elevated.";regimeConfidence=58;}
 else if(Math.abs(r900)>.12&&Math.sign(r900)!==Math.sign(r300)){regime="TREND_TRANSITION";reason="15m and 5m trend disagree; transition risk.";regimeConfidence=55;}
 else if((vol||0)<.003&&Math.abs(r60)<.025){regime="LOW_VOL_RANGE";reason="Low volatility and little net displacement.";regimeConfidence=60;}
 const trend=clamp((r300*.34+r180*.28+r60*.20+r30*.10+r15*.08)/.18,-2.5,2.5);
 const fast=clamp((r15*.55+r30*.30+r60*.15)/.07,-2,2);
 const long=clamp((r900*.55+r3600*.30+r7200*.15)/.65,-2,2);
 const reversal=clamp((.5-rangePos)*1.4+(-Math.sign(r60||0))*Math.min(1,Math.abs(r15)/.08),-1.5,1.5);
 // Multi-timeframe: short-term action matters most, larger trend is context not veto.
 let score=trend*.48+fast*.24+long*.18+reversal*.10;
 if(regime==="HIGH_VOL_CHOP")score*=.62;
 if(regime==="PULLBACK_OR_REVERSAL")score=score*.55+fast*.45;
 const heuristic=logistic(score*1.05);
 return {returnsPct:Object.fromEntries(Object.entries(returns).map(([k,v])=>[k,v===null?null:+v.toFixed(6)])),
  rangePosition:+rangePos.toFixed(4),trendEfficiency:+efficiency.toFixed(4),volatility1mRmsPct:vol===null?null:+vol.toFixed(6),
  regime,regimeConfidence:+regimeConfidence.toFixed(1),regimeReason:reason,alignedHigherTimeframes:aligned,
  reversalRisk:reverses,features:vector,heuristicProbability:+heuristic.toFixed(2),score:+score.toFixed(4)};
}
function trainLogistic(rows){
 const valid=(rows||[]).filter(r=>r.directionOutcomes&&r.directionOutcomes["15m"]&&
  (r.directionOutcomes["15m"].label==="UP"||r.directionOutcomes["15m"].label==="DOWN")&&
  Array.isArray(r.directionFeatures)&&r.directionFeatures.length===12);
 const n=valid.length,dim=12;if(n<40)return {status:"WARMING",samples:n,minSamples:40,probability:null,weights:null,note:"Logistic challenger needs at least 40 resolved 15-minute XRP direction outcomes."};
 let w=Array(dim+1).fill(0),lr=.035,lambda=.012;
 for(let epoch=0;epoch<450;epoch++){
  const grad=Array(dim+1).fill(0);
  for(const row of valid){const x=row.directionFeatures.map(v=>clamp(Number(v)||0,-4,4)),y=row.directionOutcomes["15m"].label==="UP"?1:0;
   let z=w[0];for(let j=0;j<dim;j++)z+=w[j+1]*x[j];const p=1/(1+Math.exp(-clamp(z,-6,6))),err=p-y;
   grad[0]+=err;for(let j=0;j<dim;j++)grad[j+1]+=err*x[j];
  }
  for(let j=0;j<w.length;j++)w[j]-=lr*(grad[j]/n+(j===0?0:lambda*w[j]));
 }
 const correct=valid.filter(r=>{let z=w[0];for(let j=0;j<dim;j++)z+=w[j+1]*clamp(Number(r.directionFeatures[j])||0,-4,4);return (z>=0? "UP":"DOWN")===r.directionOutcomes["15m"].label;}).length;
 return {status:"TRAINED_RESEARCH_ONLY",samples:n,minSamples:40,weights:w.map(x=>+x.toFixed(5)),inSampleAccuracy:+(correct/n*100).toFixed(1),note:"In-sample fit diagnostic only; not a genuine holdout result, not calibrated, and never auto-promoted."};
}
function predictLogistic(model,features){
 if(!model||model.status!=="TRAINED_RESEARCH_ONLY"||!Array.isArray(model.weights)||!Array.isArray(features))return null;
 let z=model.weights[0];for(let j=0;j<features.length;j++)z+=model.weights[j+1]*clamp(Number(features[j])||0,-4,4);
 return +(100/(1+Math.exp(-clamp(z,-6,6)))).toFixed(2);
}
function scoreDirectional(rows){
 const horizons=["5m","15m","30m"],out={};
 for(const h of horizons){const resolved=(rows||[]).filter(r=>r.directionOutcomes&&r.directionOutcomes[h]&&["UP","DOWN"].includes(r.directionOutcomes[h].label)&&Number.isFinite(Number(r.directionProbability)));
  const wins=resolved.filter(r=>(Number(r.directionProbability)>=50?"UP":"DOWN")===r.directionOutcomes[h].label).length;
  const brier=resolved.length?resolved.reduce((s,r)=>{const p=clamp(Number(r.directionProbability)/100,0,1),y=r.directionOutcomes[h].label==="UP"?1:0;return s+(p-y)**2;},0)/resolved.length:null;
  const confidence=resolved.filter(r=>Math.max(Number(r.directionProbability),100-Number(r.directionProbability))>=60);
  const cw=confidence.filter(r=>(Number(r.directionProbability)>=50?"UP":"DOWN")===r.directionOutcomes[h].label).length;
  out[h]={samples:resolved.length,accuracy:resolved.length?+(wins/resolved.length*100).toFixed(2):null,brier:brier===null?null:+brier.toFixed(5),
   confidentSamples:confidence.length,confidentAccuracy:confidence.length?+(cw/confidence.length*100).toFixed(2):null};
 }
 const ml15=(rows||[]).filter(r=>r.directionOutcomes&&r.directionOutcomes["15m"]&&["UP","DOWN"].includes(r.directionOutcomes["15m"].label)&&Number.isFinite(Number(r.directionMlProbability)));
 const mlWins=ml15.filter(r=>(Number(r.directionMlProbability)>=50?"UP":"DOWN")===r.directionOutcomes["15m"].label).length;
 const mlBrier=ml15.length?ml15.reduce((s,r)=>{const p=clamp(Number(r.directionMlProbability)/100,0,1),y=r.directionOutcomes["15m"].label==="UP"?1:0;return s+(p-y)**2;},0)/ml15.length:null;
 out.logisticChallenger15m={samples:ml15.length,accuracy:ml15.length?+(mlWins/ml15.length*100).toFixed(2):null,brier:mlBrier===null?null:+mlBrier.toFixed(5),note:"Forecast-time logistic scores trained on earlier resolved records; no automatic promotion."};
 return {horizons:out,note:"Spot-price directional outcomes, not Kalshi contract settlement. UP/DOWN labels; tiny/flat returns excluded. Overlapping samples are correlated, so results are descriptive not independent-trial proof."};
}
module.exports={extractDirectionalFeatures,trainLogistic,predictLogistic,scoreDirectional};
