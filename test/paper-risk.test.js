"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { getNetLossStopBid, getNetRewardRiskRatio } = require("../lib/paper-risk");

test("net stop trigger includes entry fee, exit fee and exit slippage", () => {
  const bid = getNetLossStopBid({ entryPrice:0.511, entryFee:0.02, exitFee:0.02, exitSlippage:0.011, maxNetLoss:0.12 });
  assert.equal(Number(bid.toFixed(4)), 0.442);
  const netPnl = (bid - 0.011) - 0.511 - 0.02 - 0.02;
  assert.equal(Number(netPnl.toFixed(4)), -0.12);
});

test("invalid cost inputs do not produce a stop trigger", () => {
  assert.equal(getNetLossStopBid({ entryPrice:0, maxNetLoss:0.12 }), null);
  assert.equal(getNetLossStopBid({ entryPrice:0.5, entryFee:-0.01 }), null);
});

test("low-priced contracts respect the binary contract price floor", () => {
  assert.equal(getNetLossStopBid({ entryPrice:0.05, maxNetLoss:0.12 }), 0.01);
});

test("net reward-to-risk uses the maximum settlement payout after entry costs", () => {
  assert.equal(Number(getNetRewardRiskRatio({ entryPrice:0.86, entryFee:0.02, maxNetLoss:0.12 }).toFixed(4)), 1);
  assert.equal(Number(getNetRewardRiskRatio({ entryPrice:0.974, entryFee:0.02, maxNetLoss:0.12 }).toFixed(4)), 0.05);
});

test("invalid or negative maximum reward returns a safe result", () => {
  assert.equal(getNetRewardRiskRatio({ entryPrice:0, maxNetLoss:0.12 }), null);
  assert.equal(getNetRewardRiskRatio({ entryPrice:0.99, entryFee:0.02, maxNetLoss:0.12 }), 0);
});
