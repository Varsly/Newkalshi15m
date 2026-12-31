"use strict";

// Retrospective replay against observed XRP ticks. This is descriptive research,
// not a calibrated probability or executable backtest.
function buildPulseReplay(journal = [], history = [], horizons = [15, 60]) {
  const points = (Array.isArray(history) ? history : [])
    .filter(p => Number.isFinite(Number(p.time)) && Number(p.price) > 0)
    .map(p => ({ time: Number(p.time), price: Number(p.price) }))
    .sort((a, b) => a.time - b.time);
  const rows = Array.isArray(journal) ? journal : [];
  const report = {};
  for (const seconds of horizons) {
    const ms = seconds * 1000;
    // Allow sparse tick feeds to resolve to the first observation just after
    // the horizon. Beyond this tolerance, mark unresolved rather than silently
    // measuring a materially later move.
    const endpointToleranceMs = seconds <= 15 ? 3000 : 5000;
    const key = seconds === 15 ? "direction15s" : "direction60s";
    const eligible = rows.filter(row => Number.isFinite(Date.parse(row.sampledAt || "")) &&
      Number(row.price) > 0 && ["UP", "DOWN"].includes(row[key]));
    const resolved = [];
    let noFutureTick = 0, endpointTooLate = 0;
    for (const row of eligible) {
      const at = Date.parse(row.sampledAt), entry = Number(row.price), side = row[key];
      const target = at + ms;
      // Binary-search the first tick at/after the target; do not require an
      // exact timestamp match (which caused sparse feeds to remain unresolved).
      let lo = 0, hi = points.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (points[mid].time < target) lo = mid + 1; else hi = mid;
      }
      const endpoint = points[lo];
      if (!endpoint) { noFutureTick++; continue; }
      if (endpoint.time > target + endpointToleranceMs) { endpointTooLate++; continue; }
      const movePct = (endpoint.price / entry - 1) * 100;
      const actual = Math.abs(movePct) < 0.008 ? "FLAT" : movePct > 0 ? "UP" : "DOWN";
      const path = points.filter(p => p.time >= at && p.time <= endpoint.time);
      const signedMoves = path.map(p => (p.price / entry - 1) * (side === "UP" ? 1 : -1) * 100);
      resolved.push({ side, actual, movePct, favorablePct: signedMoves.length ? Math.max(0, ...signedMoves) : 0,
        adversePct: signedMoves.length ? Math.min(0, ...signedMoves) : 0,
        setup: ["REVERSAL", "PULLBACK"].includes(row.setup) ? row.setup : "OTHER",
        sampledAt: at, endpointDelayMs: endpoint.time - target });
    }
    const decisive = resolved.filter(r => r.actual !== "FLAT");
    const correct = decisive.filter(r => r.side === r.actual).length;
    const grouped = {};
    for (const setup of ["REVERSAL", "PULLBACK", "OTHER"]) {
      const subset = decisive.filter(r => r.setup === setup);
      const hits = subset.filter(r => r.side === r.actual).length;
      grouped[setup] = { decisive: subset.length, correct: hits,
        accuracyPct: subset.length ? Number((hits / subset.length * 100).toFixed(1)) : null };
    }
    // Nearby snapshots are strongly correlated. This rough count keeps one
    // observation per horizon-sized time bucket and is not a formal effective N.
    const independentBuckets = new Set(resolved.map(r => Math.floor(r.sampledAt / ms))).size;
    report[seconds + "s"] = {
      signals: eligible.length, resolved: resolved.length, unresolved: eligible.length - resolved.length,
      unresolvedNoFutureTick: noFutureTick, unresolvedEndpointTooLate: endpointTooLate,
      resolutionPct: eligible.length ? Number((resolved.length / eligible.length * 100).toFixed(1)) : null,
      decisive: decisive.length, flat: resolved.length - decisive.length, correct,
      accuracyPct: decisive.length ? Number((correct / decisive.length * 100).toFixed(1)) : null,
      setupAccuracy: grouped, approximateIndependentTimeBuckets: independentBuckets,
      meanEndpointDelayMs: resolved.length ? Math.round(resolved.reduce((s, r) => s + r.endpointDelayMs, 0) / resolved.length) : null,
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
  return { horizons: report, setups, note: "Descriptive direction replay only. Endpoint uses first observed tick at/after horizon with bounded lateness; clustered snapshots are correlated (bucket count is only a rough independence proxy). No spread, fees, fill assumptions, selection-bias correction or calibrated probability. Setup accuracy is reported only for decisive outcomes." };
}
module.exports = { buildPulseReplay };
