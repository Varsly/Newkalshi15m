"use strict";
function n(v){const x=Number(v);return Number.isFinite(x)?x:null;}
function buildEntryExit(snapshot, market={}, forecast=null, now=Date.now()){
 const price=n(snapshot&&snapshot.price), score=n(snapshot&&snapshot.setupScore)||0, side=snapshot&&snapshot.setupSide;
 const tickAge=n(market.tickAgeMs), secondsLeft=n(market.secondsToClose);
 const bookTrusted=market.bookTrusted===true, quotesValid=market.quotesValid===true;
 const checks=[
  {id:"price",ok:price>0,detail:price>0?"Live XRP price valid":"Waiting for live XRP price"},
  {id:"fresh",ok:tickAge!==null&&tickAge>=-30000&&tickAge<=15000,detail:tickAge===null?"No benchmark timestamp":"Tick age "+Math.max(0,Math.round(tickAge/1000))+"s"},
  {id:"book",ok:bookTrusted&&quotesValid,detail:bookTrusted&&quotesValid?"Trusted orderbook and valid bid/ask":"Book/quotes untrusted; contract entry blocked"},
  {id:"time",ok:secondsLeft===null||secondsLeft>45,detail:secondsLeft===null?"Expiry timer unavailable":Math.round(secondsLeft)+"s to expiry"}
 ];
 const valid=checks.every(x=>x.ok);
 let action="WAIT", entrySide=null, entryType=null, reason="No confirmed Pulse reversal or pullback trigger.";
 if(valid&&score>=70&&["UP","DOWN"].includes(side)){action=side==="UP"?"BUY XRP":"SELL XRP";entrySide=side;entryType=snapshot.setup;reason="Pulse confirmed "+snapshot.setup.toLowerCase()+" structure; paper signal only.";}
 else if(!valid) reason="Entry blocked by feed, quote, orderbook, or expiry safety checks.";
 const yesProb=n(forecast&&forecast.yesProbability), yesAsk=n(market.yesAsk), noAsk=n(market.noAsk);
 const contract=[];
 if(yesProb!==null&&yesAsk!==null)contract.push({side:"YES",modelPct:yesProb,ask:yesAsk*100,edgePts:yesProb-yesAsk*100});
 if(yesProb!==null&&noAsk!==null)contract.push({side:"NO",modelPct:100-yesProb,ask:noAsk*100,edgePts:(100-yesProb)-noAsk*100});
 const best=contract.sort((a,b)=>b.edgePts-a.edgePts)[0];
 const contractCall=valid&&best&&best.edgePts>=8?"PAPER "+best.side+" WATCH":"WAIT · NO VERIFIED CONTRACT EDGE";
 const exit={long:"HOLD / NO XRP LONG OPEN",short:"HOLD / NO XRP SHORT OPEN"};
 if(side==="DOWN"&&score>=70)exit.long="EXIT LONG / BEARISH TRIGGER";
 if(side==="UP"&&score>=70)exit.short="EXIT SHORT / BULLISH TRIGGER";
 return {at:new Date(now).toISOString(),status:valid?"READY":"BLOCKED",action,entrySide,entryType,setupScore:score,reason,checks,
  exitRadar:exit,contractCall,bestContract:best||null,market:{price,secondsLeft,ticker:market.ticker||null},paperOnly:true,
  disclaimer:"Heuristic setup score is not a win probability. Contract edge compares Shadow's uncalibrated YES score to current asks; watch-only, not proven expectancy or an order."};
}
module.exports={buildEntryExit};
