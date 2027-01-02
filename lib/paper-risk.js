"use strict";

// Solve the bid at which a paper exit reaches the configured net loss,
// including entry fee, exit fee, and simulated exit slippage.
function getNetLossStopBid({ entryPrice, entryFee = 0, exitFee = 0, exitSlippage = 0, maxNetLoss = 0.12 } = {}) {
  const values = [entryPrice, entryFee, exitFee, exitSlippage, maxNetLoss].map(Number);
  if (values.some(value => !Number.isFinite(value)) || values[0] <= 0 || values[1] < 0 || values[2] < 0 || values[3] < 0 || values[4] <= 0) return null;
  return Math.max(0.01, values[0] + values[1] + values[2] + values[3] - values[4]);
}

// Maximum binary-settlement profit after entry costs, divided by planned net
// stop risk. This is a ceiling, not an expected return or a guarantee.
function getNetRewardRiskRatio({ entryPrice, entryFee = 0, maxNetLoss = 0.12 } = {}) {
  const values = [entryPrice, entryFee, maxNetLoss].map(Number);
  if (values.some(value => !Number.isFinite(value)) || values[0] <= 0 || values[1] < 0 || values[2] <= 0) return null;
  const maximumNetReward = 1 - values[0] - values[1];
  if (maximumNetReward <= 0) return 0;
  return maximumNetReward / values[2];
}

module.exports = { getNetLossStopBid, getNetRewardRiskRatio };
