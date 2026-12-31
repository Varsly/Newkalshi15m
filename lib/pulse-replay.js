"use strict";

// Retrospective signal replay from recorded snapshots and observed XRP ticks.
// Uses only future points relative to each signal timestamp; never forecasts win probability.
function buildPulseReplay(journal = [], history = [], horizons = [15, 60]) {
  const points = (Array.isArray(history) ? history : [])
    .filter(p => Number.isFinite(Number(p.time)) && Number(p.price) > 0)
    .map(p => ({ time: Number(p.time), price: Number(p.price) }))
    .sort((a, b) => a.time - b.time);
  const rows = Array.isArray(journal) ? journal : [];
  const report = {};
  for (const seconds of horizons) {
    const ms = seconds * 1000;
    const eligible = rows.filter(row => {
      const at = Date.parse(row.sampledAt || "");
      return Number.isFinite(at) && Number(row.price) > 0 && ["UP", "DOWN"].includes(row["direction" + (seconds === 15 ? "15s" : "60s")]);
    });
    const resolved = [];
    for (const row of eligible) {
      const at = Date.parse(row.sampledAt);
      const entry = Number(row.price);
      const side = row["direction" + (seconds === 15 ? "15s" : "60s")];
      const future = points.filter(p => p.time >= at && p.time <= at + ms);
      const endpoint = future.find(p => p.time >= at + ms);
      if (!endpoint) continue;
      const movePct = (endpoint.price / entry - 1) * 100;
      const actual = Math.abs(movePct) < 0.008 ? "FLAT" : movePct > 0 ? "UP" : "DOWN";
      const path = points.filter(p => p.time >= at && p.time <= at + ms);
      const signedMoves = path.map(p => (p.price / entry - 1) * (side === "UP" ? 1 : -1) * 100);
      resolved.push({ side, actual, movePct, favorablePct: signedMoves.length ? Math.max(0, ...signedMoves) : 0,
        adversePct: signedMoves.length ? Math.min(0, ...signedMoves) : 0 });
    }
    const decisive = resolved.filter(r => r.actual !== "FLAT");
    const correct = decisive.filter(r => r.side === r.actual).length;
    report[seconds + "s"] = {
      signals: eligible.length, resolved: resolved.length, decisive: decisive.length, flat: resolved.length - decisive.length,
      correct, accuracyPct: decisive.length ? Number((correct / decisive.length * 100).toFixed(1)) : null,
      avgFavorablePct: resolved.length ? Number((resolved.reduce((s, r) => s + r.favorablePct, 0) / resolved.length).toFixed(5)) : null,
      avgAdversePct: resolved.length ? Number((resolved.reduce((s, r) => s + r.adversePct, 0) / resolved.length).toFixed(5)) : null,
      avgReturnPct: resolved.length ? Number((resolved.reduce((s, r) => s + r.movePct, 0) / resolved.length).toFixed(5)) : null
    };
  }
  const setups = {};
  for (const type of ["REVERSAL", "PULLBACK", "REVERSAL WATCH", "PULLBACK WATCH", "WAIT"]) {
    const matching = rows.filter(r => r.setup === type);
    setups[type] = { count: matching.length, up: matching.filter(r => r.setupSide === "UP").length,
      down: matching.filter(r => r.setupSide === "DOWN").length };
  }
  return { horizons: report, setups, note: "Retrospective replay of logged directional labels against observed XRP price path. Not a tradable backtest: no spread, fees, fill assumptions, selection bias or calibrated probability." };
}
module.exports = { buildPulseReplay };
