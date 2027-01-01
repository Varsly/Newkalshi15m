"use strict";

function variant(snapshot, includeZones) {
  const candidates = ["reversal", "pullback"].map(key => {
    const item = snapshot && snapshot[key] || {};
    const zoneScore = Number(item.zoneConfluence && item.zoneConfluence.score) || 0;
    const score = Math.max(0, Number(item.score) - (includeZones ? 0 : zoneScore));
    const confirmed = item.triggerReady === true && score >= 70;
    return { setup: key === "reversal" ? "REVERSAL" : "PULLBACK",
      side: confirmed ? item.side : null, score: Number(score.toFixed(1)),
      confirmed, zoneScore: includeZones ? zoneScore : 0 };
  });
  const selected = candidates.find(x => x.setup === "REVERSAL" && x.confirmed) ||
    candidates.find(x => x.setup === "PULLBACK" && x.confirmed);
  return selected ? { setup: selected.setup, side: selected.side, score: selected.score,
    zoneScore: selected.zoneScore } : { setup: "WAIT", side: null, score: Math.max(...candidates.map(x => x.score)), zoneScore: 0 };
}

function buildZoneAbSample(snapshot) {
  if (!snapshot || snapshot.status !== "LIVE") return null;
  const withZones = variant(snapshot, true);
  const withoutZones = variant(snapshot, false);
  return { withZones, withoutZones,
    zoneContribution: Number(((withZones.score || 0) - (withoutZones.score || 0)).toFixed(1)),
    sampledAt: snapshot.sampledAt || null };
}

function summarize(rows, variantKey, horizon) {
  const allSignals = (rows || []).filter(row => row.zoneAB && row.zoneAB[variantKey] &&
    ["UP", "DOWN"].includes(row.zoneAB[variantKey].side));
  const eligible = allSignals.filter(row => row.outcomes && row.outcomes[horizon] &&
    ["UP", "DOWN", "FLAT"].includes(row.outcomes[horizon].actual));
  const decisive = eligible.filter(row => ["UP", "DOWN"].includes(row.outcomes[horizon].actual));
  const correct = decisive.filter(row => row.zoneAB[variantKey].side === row.outcomes[horizon].actual).length;
  return { signals: allSignals.length, resolved: eligible.length, decisive: decisive.length, correct,
    flat: eligible.length - decisive.length,
    accuracyPct: decisive.length ? Number((100 * correct / decisive.length).toFixed(2)) : null,
    signalCoveragePct: rows && rows.length ? Number((100 * allSignals.length / rows.length).toFixed(2)) : 0 };
}

function buildZoneAbReport(rows = []) {
  const samples = rows.filter(row => row.zoneAB);
  const horizons = {};
  for (const horizon of ["15s", "60s"]) {
    horizons[horizon] = {
      control: summarize(samples, "withoutZones", horizon),
      experimental: summarize(samples, "withZones", horizon)
    };
    const a = horizons[horizon].control, b = horizons[horizon].experimental;
    horizons[horizon].accuracyLiftPts = a.accuracyPct == null || b.accuracyPct == null
      ? null : Number((b.accuracyPct - a.accuracyPct).toFixed(2));
    horizons[horizon].signalCountChange = b.signals - a.signals;
  }
  const pending = samples.filter(row => !row.outcomes || !row.outcomes["15s"] || !row.outcomes["60s"]).length;
  return { status: samples.length < 100 ? "COLLECTING · INSUFFICIENT EVIDENCE" : "DESCRIPTIVE · VALIDATION STILL REQUIRED",
    sampleCount: samples.length, pending, minimumEvidence: 100, horizons,
    definition: "Paired shadow comparison on identical timestamps. Control removes zone points from the existing Pulse scores; experimental keeps FVG + supply/demand. Both use the same MFI and structure gates.",
    caveats: "Overlapping time samples are correlated. Accuracy is conditional on each variant emitting a confirmed signal; compare coverage and sample counts too. This is XRP direction markout, not Kalshi fill profitability.",
    paperOnly: true };
}

module.exports = { buildZoneAbSample, buildZoneAbReport };
