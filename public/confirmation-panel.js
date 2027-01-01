"use strict";
(function(root,factory){const api=factory();if(typeof module!=="undefined"&&module.exports)module.exports=api;if(root)root.AtlasConfirmationPanel=api;})(typeof window!=="undefined"?window:null,function(){
 const dir=(v,threshold=0)=>v==null||v===""||!Number.isFinite(Number(v))?"WAIT":Number(v)>threshold?"UP":Number(v)<-threshold?"DOWN":"NEUTRAL";
 const pctAge=ms=>ms==null||!Number.isFinite(Number(ms))?null:Math.max(0,Number(ms));
 function spotDirection(pulse,age){
  if(age==null||age>15000||!pulse||pulse.status==="WARMING")return "WAIT";
  const t=pulse.trend==="UP"||pulse.trend==="DOWN"?pulse.trend:"NEUTRAL";
  const m60=dir(pulse.momentum60sPct,.004),m3=dir(pulse.momentum3mPct,.006);
  const votes=[t,m60,m3].filter(x=>x==="UP"||x==="DOWN");
  if(!votes.length)return "NEUTRAL";
  const up=votes.filter(x=>x==="UP").length,down=votes.length-up;
  if(up===down)return "NEUTRAL";
  if(t!=="NEUTRAL"&&t!=="WAIT"&&votes.length>=2&&((t==="UP"&&down>0)||(t==="DOWN"&&up>0)))return "WAIT";
  return up>down?"UP":"DOWN";
 }
 function tradeDirection(cvd,mfi){
  const age=pctAge(cvd&&cvd.lastTradeAgeMs);
  if(age==null||age>15000)return {direction:"WAIT",conflict:false};
  const w=cvd.windows&&cvd.windows["1m"]||{};
  const c=Number(w.trades)>=3?dir(w.deltaContracts,.25):"WAIT";
  const yes=mfi&&mfi.sides&&mfi.sides.yes&&mfi.sides.yes.timeframes&&mfi.sides.yes.timeframes["1m"];
  const no=mfi&&mfi.sides&&mfi.sides.no&&mfi.sides.no.timeframes&&mfi.sides.no.timeframes["1m"];
  const m=yes&&no&&yes.ready&&no.ready?dir(Number(yes.value)-Number(no.value),4):"WAIT";
  if((c==="UP"&&m==="DOWN")||(c==="DOWN"&&m==="UP"))return {direction:"WAIT",conflict:true};
  if(c==="UP"||c==="DOWN")return {direction:c,conflict:false};
  if(m==="UP"||m==="DOWN")return {direction:m,conflict:false};
  return {direction:"WAIT",conflict:false};
 }
 function bookDirection(diagnostics,quotes){
  const book=diagnostics&&diagnostics.orderbook||{};
  if(book.status!=="trusted"||book.entriesBlocked||pctAge(book.ageMs)==null||book.ageMs>30000)return "WAIT";
  if(!Array.isArray(quotes)||quotes.length<4)return "WAIT";
  const recent=quotes.filter(x=>x&&Number.isFinite(x.mid)).slice(-5);
  if(recent.length<4||recent[recent.length-1].at-recent[0].at<5000)return "WAIT";
  const delta=recent[recent.length-1].mid-recent[0].mid;
  return dir(delta,.005);
 }
 function build(input={}){
  const now=Number(input.now)||Date.now(),status=input.status||{},diagnostics=input.diagnostics||{},pulse=input.pulse||{},cvd=input.cvd||{},mfi=input.mfi||{};
  const spotAge=pctAge(status.cfTimestamp==null?null:now-Number(status.cfTimestamp));
  const tradeAge=pctAge(cvd.lastTradeAgeMs);
  const bookCheck=(diagnostics.checks||[]).find(x=>x.id==="orderbook")||{};\n  const bookAge=pctAge(diagnostics.orderbook&&diagnostics.orderbook.ageMs!=null?diagnostics.orderbook.ageMs:bookCheck.ageMs);
  const spot=spotDirection(pulse,spotAge),trade=tradeDirection(cvd,mfi),book=bookDirection(diagnostics,input.quoteHistory);
  const families=[{name:"Spot",direction:spot},{name:"Trades",direction:trade.direction},{name:"Book",direction:book}];
  const active=families.filter(x=>x.direction==="UP"||x.direction==="DOWN");
  const up=active.filter(x=>x.direction==="UP").length,down=active.length-up;
  const agreementDirection=up===down?"NEUTRAL":up>down?"UP":"DOWN";
  const agreementLabel=active.length?Math.max(up,down)+"/"+active.length+" "+agreementDirection:"WAIT";
  const conflicts=trade.conflict?["CVD and contract MFI disagree"]:up>0&&down>0?["Spot, trade and book direction disagree"]:[];
  const signalHistory=(input.signalHistory||[]).filter(x=>x==="UP"||x==="DOWN").slice(-5);
  const counts={UP:signalHistory.filter(x=>x==="UP").length,DOWN:signalHistory.filter(x=>x==="DOWN").length};
  const dominant=counts.UP===counts.DOWN?"NEUTRAL":counts.UP>counts.DOWN?"UP":"DOWN";
  const stableCount=Math.max(counts.UP,counts.DOWN);
  const stability=signalHistory.length<3?{label:"WARMING",direction:"WAIT",meta:signalHistory.length+"/5 direction samples"}:
    {label:stableCount>=4?"STABLE":stableCount===3?"MIXED":"FLIPPING",direction:stableCount>=3?dominant:"NEUTRAL",meta:stableCount+"/"+signalHistory.length+" recent samples "+dominant};
  const fresh=[spotAge!=null&&spotAge<=15000,tradeAge!=null&&tradeAge<=15000,bookAge!=null&&bookAge<=30000&&diagnostics.orderbook&&diagnostics.orderbook.status==="trusted"&&!diagnostics.orderbook.entriesBlocked];
  const freshCount=fresh.filter(Boolean).length;
  const freshness={label:freshCount+"/3",direction:freshCount===3?"UP":freshCount===0?"WAIT":"NEUTRAL",meta:"Spot "+(spotAge==null?"—":(spotAge/1000).toFixed(1)+"s")+" · Trades "+(tradeAge==null?"—":(tradeAge/1000).toFixed(1)+"s")+" · Book "+(bookAge==null?"—":(bookAge/1000).toFixed(1)+"s")};
  const warnings=[];
  if(spot==="WAIT")warnings.push("Spot feed stale or warming");
  if(trade.direction==="WAIT")warnings.push(trade.conflict?"Trade indicators internally disagree":"Trade prints stale or insufficient");
  if(book==="WAIT")warnings.push("Order book not trusted/fresh or quote history warming");
  warnings.push(...conflicts);
  if(active.length<2)warnings.push("Agreement sample is incomplete");
  return {families,overallDirection:active.length?agreementDirection:"WAIT",overallLabel:active.length?agreementLabel+" SOURCE AGREEMENT":"WAITING FOR SOURCES",
   agreement:{label:agreementLabel,direction:agreementDirection,meta:families.map(x=>x.name+" "+x.direction).join(" · ")},
   stability,freshness,warnings};
 }
 return {build,spotDirection,tradeDirection,bookDirection};
});
