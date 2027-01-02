"use strict";

// Champion vs Challenger scorecard for settled, timestamped research forecasts.
// Both models are evaluated on the same contract outcomes. This is evaluation only:
// no model is promoted and no paper/live order is created by this module.
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function score(rows, field) {
  const valid = rows.filter(r => (r.result === "yes" || r.result === "no") && r[field] !== null && r[field] !== undefined && Number.isFinite(Number(r[field])));
  if (!valid.length) return { samples: 0, brier: null, directionalAccuracy: null, directionalSamples: 0 };
  const brier = valid.reduce((sum, r) => {
    const p = clamp(Number(r[field]) / 100, 0, 1);
    return sum + (p - (r.result === "yes" ? 1 : 0)) ** 2;
  }, 0) / valid.length;
  const directional = valid.filter(r => Number(r[field]) >= 55 || Number(r[field]) <= 45);
  const correct = directional.filter(r => (Number(r[field]) >= 55 ? "yes" : "no") === r.result).length;
  return { samples: valid.length, brier: Number(brier.toFixed(5)),
    directionalAccuracy: directional.length ? Number((correct / directional.length * 100).toFixed(2)) : null,
    directionalSamples: directional.length };
}
function walkForward(rows, field) {
  const valid = rows.filter(r => (r.result === "yes" || r.result === "no") && r[field] !== null && r[field] !== undefined && Number.isFinite(Number(r[field])))
    .sort((a,b) => Number(a.sampledAt || a.bucket || 0) - Number(b.sampledAt || b.bucket || 0));
  if (valid.length < 20) return { status: "WARMING", samples: valid.length, trainCount: 0, testCount: 0, testBrier: null, note: "Need 20+ resolved observations before chronological holdout scoring." };
  const split = Math.floor(valid.length * 0.7), test = valid.slice(split);
  const metric = score(test, field);
  return { status: "HOLDOUT ONLY · NOT RETRAINED", samples: valid.length, trainCount: split,
    testCount: test.length, testBrier: metric.brier, testDirectionalAccuracy: metric.directionalAccuracy,
    note: "Chronological 70/30 split; holdout is later data. Training portion is descriptive only; no parameter fitting or promotion." };
}
function regimeBreakdown(rows, field) {
  const labels = [...new Set(rows.map(r => r.regime || "UNLABELED"))];
  return labels.map(regime => ({ regime, ...score(rows.filter(r => (r.regime || "UNLABELED") === regime), field) }));
}
function championChallenger(rows) {
  const resolved = (Array.isArray(rows) ? rows : []).filter(r =>
    (r.result === "yes" || r.result === "no") &&
    r.settlement && r.settlement.ruleVersion === "cf-opening-average-v2");
  const champion = score(resolved, "yesProbability");
  const challenger = score(resolved, "challengerScoreYes");
  const indicatorFusion = score(resolved, "technicalScoreYes");
  const walkForwardResults = { champion: walkForward(resolved, "yesProbability"), challenger: walkForward(resolved, "challengerScoreYes"), indicatorFusion: walkForward(resolved, "technicalScoreYes") };
  const byRegime = { champion: regimeBreakdown(resolved, "yesProbability"), challenger: regimeBreakdown(resolved, "challengerScoreYes"), indicatorFusion: regimeBreakdown(resolved, "technicalScoreYes") };
  let verdict = "COLLECTING EVIDENCE";
  if (challenger.samples >= 30 && champion.samples >= 30 && challenger.brier !== null && champion.brier !== null) {
    const delta = challenger.brier - champion.brier;
    verdict = delta < -0.005 ? "CHALLENGER AHEAD · RESEARCH ONLY" :
      delta > 0.005 ? "CHAMPION AHEAD" : "NO MATERIAL DIFFERENCE";
  }
  return { champion: { name: "Shadow Ensemble v1", ...champion },
    challenger: { name: "Research Challenger v1", ...challenger },
    indicatorFusion: { name: "Technical Fusion v2", ...indicatorFusion },
    brierDeltaChallengerMinusChampion: challenger.brier === null || champion.brier === null ? null : Number((challenger.brier - champion.brier).toFixed(5)),
    verdict, minimumComparisonSample: 30, walkForward: walkForwardResults, byRegime,
    promotion: "DISABLED",
    indicatorFusionPromotion: "DISABLED",
    note: "Shared sample restricted to outcomes graded against the CF opening-average rule; research heuristic scores are not calibrated probabilities. No automatic promotion, weight changes, or order authorization." };
}
module.exports = { championChallenger };
