"use strict";

function shouldRecoverCfFeed({ readyState, openState, lastTickAt, now = Date.now(), lastRecoveryAt = 0, staleAfterMs = 30000, cooldownMs = 60000 }) {
  const tick = Number(lastTickAt);
  if (readyState !== openState || !Number.isFinite(tick) || tick <= 0) return false;
  if (now - tick <= staleAfterMs) return false;
  return !lastRecoveryAt || now - Number(lastRecoveryAt) >= cooldownMs;
}

function buildCfRecoveryCommands(sids, firstId) {
  const valid = [...new Set((sids || []).filter(sid => Number.isInteger(sid) && sid > 0))];
  const commands = [];
  for (const sid of valid) {
    commands.push({ id: firstId++, cmd: "update_subscription", params: { sid, action: "unsubscribe_indices", index_ids: ["XRPUSD_RTI"] } });
    commands.push({ id: firstId++, cmd: "update_subscription", params: { sid, action: "subscribe_indices", index_ids: ["XRPUSD_RTI"] } });
  }
  return commands;
}

module.exports = { shouldRecoverCfFeed, buildCfRecoveryCommands };
