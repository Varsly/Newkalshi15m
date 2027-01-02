"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { shouldRecoverCfFeed, buildCfSubscribeCommands, buildCfRecoveryCommands } = require("../lib/cf-feed-recovery");

test("does not recover while socket is closed or tick is fresh", () => {
  assert.equal(shouldRecoverCfFeed({readyState:0,openState:1,lastTickAt:1,now:100000}),false);
  assert.equal(shouldRecoverCfFeed({readyState:1,openState:1,lastTickAt:95000,now:100000}),false);
});
test("starts recovery before the paper engine freshness cutoff", () => {
  assert.equal(shouldRecoverCfFeed({readyState:1,openState:1,lastTickAt:100000,now:112000,staleAfterMs:12000}),false);
  assert.equal(shouldRecoverCfFeed({readyState:1,openState:1,lastTickAt:100000,now:112001,staleAfterMs:12000}),true);
});
test("recovers stale CF feed only after cooldown", () => {
  assert.equal(shouldRecoverCfFeed({readyState:1,openState:1,lastTickAt:10000,now:50000}),true);
  assert.equal(shouldRecoverCfFeed({readyState:1,openState:1,lastTickAt:10000,now:50000,lastRecoveryAt:1000}),false);
});
test("recovers when the first benchmark tick never arrives after the connection grace period", () => {
  assert.equal(shouldRecoverCfFeed({readyState:1,openState:1,lastTickAt:null,connectedAt:10000,now:29999,initialGraceMs:20000}),false);
  assert.equal(shouldRecoverCfFeed({readyState:1,openState:1,lastTickAt:null,connectedAt:10000,now:30001,initialGraceMs:20000}),true);
});
test("does not recover an uninitialized feed without an open timestamp", () => {
  assert.equal(shouldRecoverCfFeed({readyState:1,openState:1,lastTickAt:null,connectedAt:0,now:100000}),false);
});
test("builds subscribe commands only for supported unique CF channels", () => {
  const commands=buildCfSubscribeCommands(["cfbenchmarks_value_5hz","cfbenchmarks_value","cfbenchmarks_value_5hz","bad"],7);
  assert.equal(commands.length,2);
  assert.deepEqual(commands.map(x=>x.params.channels[0]),["cfbenchmarks_value_5hz","cfbenchmarks_value"]);
  assert.ok(commands.every(x=>x.params.index_ids[0]==="XRPUSD_RTI"));
});
test("builds paired unsubscribe and subscribe commands for valid unique sids", () => {
  const commands=buildCfRecoveryCommands([4,5,4,null,-1],20);
  assert.equal(commands.length,4);
  assert.deepEqual(commands.map(x=>x.params.action),["unsubscribe_indices","subscribe_indices","unsubscribe_indices","subscribe_indices"]);
  assert.deepEqual(commands.map(x=>x.params.sid),[4,4,5,5]);
  assert.ok(commands.every(x=>x.params.index_ids[0]==="XRPUSD_RTI"));
});
