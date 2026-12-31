const test=require("node:test");const assert=require("node:assert/strict");const {buildEntryExit}=require("../lib/atlas-entry-exit");
const snap={status:"LIVE",price:2,setup:"REVERSAL",setupSide:"UP",setupScore:85};
const market={tickAgeMs:500,secondsToClose:300,bookTrusted:true,quotesValid:true,ticker:"XRP15M",yesAsk:.45,noAsk:.58};
test("confirmed clean setup returns a paper BUY and separate contract watch",()=>{const r=buildEntryExit(snap,market,{yesProbability:70},1000);assert.equal(r.action,"BUY XRP");assert.equal(r.status,"READY");assert.equal(r.contractCall,"PAPER YES WATCH");assert.equal(r.paperOnly,true);});
test("stale tick blocks an otherwise confirmed setup",()=>{const r=buildEntryExit(snap,{...market,tickAgeMs:20000},{yesProbability:70},1000);assert.equal(r.action,"WAIT");assert.equal(r.status,"BLOCKED");assert.ok(r.checks.some(x=>x.id==="fresh"&&!x.ok));});
test("untrusted orderbook blocks contract entry checks",()=>{const r=buildEntryExit(snap,{...market,bookTrusted:false},{yesProbability:70},1000);assert.equal(r.action,"WAIT");assert.equal(r.status,"BLOCKED");});
test("no confirmed setup defaults to wait",()=>{const r=buildEntryExit({...snap,setupScore:40},{...market},{yesProbability:70},1000);assert.equal(r.action,"WAIT");});
