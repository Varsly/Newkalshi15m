"use strict";

function shouldRecoverCfFeed({ readyState, openState, lastTickAt, connectedAt = 0, now = Date.now(), lastRecoveryAt = 0, staleAfterMs = 30000, initialGraceMs = 20000, cooldownMs = 60000 }) {
  if (readyState !== openState) return false;
  const tick = Number(lastTickAt);
  const hasTick = Number.isFinite(tick) && tick > 0;
  const opened = Number(connectedAt);
  const stale = hasTick ? now - tick > staleAfterMs : Number.isFinite(opened) && opened > 0 && now - opened > initialGraceMs;
  if (!stale) return false;
  return !lastRecoveryAt || now - Number(lastRecoveryAt) >= cooldownMs;
}

function buildCfSubscribeCommands(channels, firstId) {
  const valid = [...new Set((channels || []).filter(channel => channel === "cfbenchmarks_value_5hz" || channel === "cfbenchmarks_value"))];
  return valid.map(channel => ({ id: firstId++, cmd: "subscribe", params: { channels: [channel], index_ids: ["XRPUSD_RTI"] } }));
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

module.exports = { shouldRecoverCfFeed, buildCfSubscribeCommands, buildCfRecoveryCommands };
