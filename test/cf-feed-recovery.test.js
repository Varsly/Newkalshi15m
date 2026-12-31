"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { shouldRecoverCfFeed, buildCfRecoveryCommands } = require("../lib/cf-feed-recovery");

test("does not recover while socket is closed or tick is fresh", () => {
  assert.equal(shouldRecoverCfFeed({readyState:0,openState:1,lastTickAt:1,now:100000}),false);
  assert.equal(shouldRecoverCfFeed({readyState:1,openState:1,lastTickAt:95000,now:100000}),false);
});
test("recovers stale CF feed only after cooldown", () => {
  assert.equal(shouldRecoverCfFeed({readyState:1,openState:1,lastTickAt:10000,now:50000}),true);
  assert.equal(shouldRecoverCfFeed({readyState:1,openState:1,lastTickAt:10000,now:50000,lastRecoveryAt:1000}),false);
});
test("builds paired unsubscribe and subscribe commands for valid unique sids", () => {
  const commands=buildCfRecoveryCommands([4,5,4,null,-1],20);
  assert.equal(commands.length,4);
  assert.deepEqual(commands.map(x=>x.params.action),["unsubscribe_indices","subscribe_indices","unsubscribe_indices","subscribe_indices"]);
  assert.deepEqual(commands.map(x=>x.params.sid),[4,4,5,5]);
  assert.ok(commands.every(x=>x.params.index_ids[0]==="XRPUSD_RTI"));
});
