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

function wilsonInterval(successes, total, z = 1.96) {
  if (!Number.isFinite(total) || total <= 0) return null;
  const n = total;
  const p = successes / n;
  const z2 = z * z;
  const denominator = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denominator;
  const margin = z * Math.sqrt((p * (1 - p) / n) + (z2 / (4 * n * n))) / denominator;
  return {
    lowerPct: Number((Math.max(0, center - margin) * 100).toFixed(2)),
    upperPct: Number((Math.min(1, center + margin) * 100).toFixed(2)),
    method: "Wilson score interval · 95%"
  };
}

function summarize(rows, variantKey, horizon) {
  const allSignals = (rows || []).filter(row => row.zoneAB && row.zoneAB[variantKey] &&
    ["UP", "DOWN"].includes(row.zoneAB[variantKey].side));
  const eligible = allSignals.filter(row => row.outcomes && row.outcomes[horizon] &&
    ["UP", "DOWN", "FLAT"].includes(row.outcomes[horizon].actual));
  const decisive = eligible.filter(row => ["UP", "DOWN"].includes(row.outcomes[horizon].actual));
  const correct = decisive.filter(row => row.zoneAB[variantKey].side === row.outcomes[horizon].actual).length;
  const accuracyPct = decisive.length ? Number((100 * correct / decisive.length).toFixed(2)) : null;
  return { signals: allSignals.length, resolved: eligible.length, decisive: decisive.length, correct,
    flat: eligible.length - decisive.length,
    accuracyPct,
    accuracyCI95: wilsonInterval(correct, decisive.length),
    signalCoveragePct: rows && rows.length ? Number((100 * allSignals.length / rows.length).toFixed(2)) : 0 };
}

function summarizePaired(rows, horizon) {
  const eligible = (rows || []).filter(row => {
    const control = row.zoneAB && row.zoneAB.withoutZones;
    const experimental = row.zoneAB && row.zoneAB.withZones;
    const actual = row.outcomes && row.outcomes[horizon] && row.outcomes[horizon].actual;
    return control && experimental && ["UP", "DOWN"].includes(control.side) &&
      ["UP", "DOWN"].includes(experimental.side) && ["UP", "DOWN"].includes(actual);
  });
  let controlCorrect = 0, experimentalCorrect = 0, experimentalWins = 0, controlWins = 0;
  for (const row of eligible) {
    const actual = row.outcomes[horizon].actual;
    const control = row.zoneAB.withoutZones.side === actual;
    const experimental = row.zoneAB.withZones.side === actual;
    if (control) controlCorrect++;
    if (experimental) experimentalCorrect++;
    if (experimental && !control) experimentalWins++;
    if (control && !experimental) controlWins++;
  }
  const n = eligible.length;
  return {
    comparableSamples: n,
    controlCorrect,
    experimentalCorrect,
    experimentalWins,
    controlWins,
    ties: n - experimentalWins - controlWins,
    pairedAccuracyLiftPts: n ? Number(((experimentalCorrect - controlCorrect) / n * 100).toFixed(2)) : null,
    note: "Same timestamps where both variants emitted a decisive signal; descriptive paired comparison, not a significance test."
  };
}

function buildZoneAbSample(snapshot) {
  if (!snapshot || snapshot.status !== "LIVE") return null;
  const withZones = variant(snapshot, true);
  const withoutZones = variant(snapshot, false);
  return { withZones, withoutZones,
    zoneContribution: Number(((withZones.score || 0) - (withoutZones.score || 0)).toFixed(1)),
    sampledAt: snapshot.sampledAt || null };
}

function buildZoneAbReport(rows = []) {
  const samples = rows.filter(row => row.zoneAB);
  const horizons = {};
  for (const horizon of ["15s", "60s"]) {
    horizons[horizon] = {
      control: summarize(samples, "withoutZones", horizon),
      experimental: summarize(samples, "withZones", horizon),
      paired: summarizePaired(samples, horizon)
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
    caveats: "Overlapping time samples are correlated. Wilson intervals are descriptive and do not correct for serial dependence. Per-arm accuracy is conditional on that variant emitting a signal; paired accuracy lift includes only timestamps where both variants emitted a decisive signal. This is XRP direction markout, not Kalshi fill profitability. The 100-sample threshold is a minimum reporting screen, not proof of statistical significance.",
    paperOnly: true };
}

module.exports = { buildZoneAbSample, buildZoneAbReport, wilsonInterval, summarizePaired };
