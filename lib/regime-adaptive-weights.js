"use strict";

const DEFAULT_COMPONENTS = ["momentum", "meanReversion", "mfi14SpotFast", "priceActionFast", "macdFast", "orderFlow", "marketImplied"];

function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }

function componentStats(rows, component) {
  const valid = rows.filter(row => (row.result === "yes" || row.result === "no") &&
    row.settlement && row.settlement.ruleVersion === "cf-opening-average-v2" &&
    row.components && Number.isFinite(Number(row.components[component])));
  if (!valid.length) return { samples: 0, brier: null, skillVs50: null };
  const brier = valid.reduce((sum, row) => {
    const p = clamp(Number(row.components[component]) / 100, 0, 1);
    const y = row.result === "yes" ? 1 : 0;
    return sum + (p - y) ** 2;
  }, 0) / valid.length;
  return { samples: valid.length, brier: Number(brier.toFixed(5)),
    skillVs50: Number((0.25 - brier).toFixed(5)) };
}

function regimeAdaptiveWeights(rows = [], options = {}) {
  const components = Array.isArray(options.components) && options.components.length
    ? options.components : DEFAULT_COMPONENTS;
  const minimumSample = Number.isInteger(options.minimumSample) && options.minimumSample > 0
    ? options.minimumSample : 30;
  const eligibleRows = (Array.isArray(rows) ? rows : []).filter(row =>
    (row.result === "yes" || row.result === "no") &&
    row.settlement && row.settlement.ruleVersion === "cf-opening-average-v2");
  const regimes = [...new Set(eligibleRows.map(row => {
    const label = row && row.regime;
    return typeof label === "string" ? label : label && typeof label.regime === "string" ? label.regime : "UNLABELED";
  }))].sort();
  if (!regimes.length) regimes.push("UNLABELED");

  const output = {};
  for (const regime of regimes) {
    const group = eligibleRows.filter(row => {
      const label = row && row.regime;
      const value = typeof label === "string" ? label : label && typeof label.regime === "string" ? label.regime : "UNLABELED";
      return value === regime;
    });
    const stats = Object.fromEntries(components.map(name => [name, componentStats(group, name)]));
    const ready = components.every(name => stats[name].samples >= minimumSample);
    const positiveSkill = components.map(name => Math.max(0, stats[name].skillVs50 || 0));
    const skillTotal = positiveSkill.reduce((sum, value) => sum + value, 0);
    const prior = 1 / components.length;
    const raw = Object.fromEntries(components.map((name, index) => {
      const skillShare = skillTotal > 0 ? positiveSkill[index] / skillTotal : prior;
      // Blend a conservative equal-weight prior with empirical skill. No component
      // can exceed 2x or fall below 0.5x the equal-weight prior.
      const blended = ready ? 0.5 * prior + 0.5 * skillShare : prior;
      return [name, clamp(blended, prior * 0.5, prior * 2)];
    }));
    const total = Object.values(raw).reduce((sum, value) => sum + value, 0);
    const weights = Object.fromEntries(components.map(name => [name, Number((raw[name] / total).toFixed(4))]));
    output[regime] = { samples: group.filter(row => row.result === "yes" || row.result === "no").length,
      ready, minimumSample, weights, components: stats,
      state: ready ? "RESEARCH WEIGHTS AVAILABLE · NOT APPLIED" : "COLLECTING REGIME-SPECIFIC OUTCOMES" };
  }
  return { method: "regime-brier-skill-blend-v1", regimes: output,
    components, minimumSample, appliedToLiveSignals: false, autoPromotion: false,
    note: "Only outcomes graded against the CF opening-average rule are eligible. Equal-weight prior is retained until every component reaches the minimum sample in a regime. Positive skill is measured against a 50% Brier baseline; weights are bounded and normalized. No production signal or paper-entry score is changed." };
}

module.exports = { regimeAdaptiveWeights, componentStats, DEFAULT_COMPONENTS };
