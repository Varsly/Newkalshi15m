"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { regimeAdaptiveWeights, componentStats } = require("../lib/regime-adaptive-weights");

const components = ["momentum", "mfi14SpotFast"];
function row(regime, result, momentum, mfi) {
  return { regime, result, settlement: { ruleVersion: "cf-opening-average-v2" }, components: { momentum, mfi14SpotFast: mfi } };
}

test("keeps equal weights until each component reaches regime sample threshold", () => {
  const rows = Array.from({ length: 29 }, (_, i) => row("TREND", i % 2 ? "yes" : "no", i % 2 ? 70 : 30, 50));
  const report = regimeAdaptiveWeights(rows, { components, minimumSample: 30 });
  assert.equal(report.regimes.TREND.ready, false);
  assert.deepEqual(report.regimes.TREND.weights, { momentum: 0.5, mfi14SpotFast: 0.5 });
});

test("provides bounded regime-specific research weights after sufficient settled outcomes", () => {
  const rows = Array.from({ length: 40 }, (_, i) => {
    const result = i % 2 ? "yes" : "no";
    return row("TREND", result, result === "yes" ? 80 : 20, 50);
  });
  const report = regimeAdaptiveWeights(rows, { components, minimumSample: 30 });
  const trend = report.regimes.TREND;
  assert.equal(trend.ready, true);
  assert.ok(trend.weights.momentum > trend.weights.mfi14SpotFast);
  assert.ok(Math.abs(trend.weights.momentum + trend.weights.mfi14SpotFast - 1) < 0.001);
  assert.equal(report.appliedToLiveSignals, false);
});

test("does not mix outcomes across regimes", () => {
  const rows = [
    ...Array.from({ length: 30 }, () => row("TREND", "yes", 90, 50)),
    ...Array.from({ length: 30 }, () => row("RANGE", "no", 90, 50))
  ];
  const report = regimeAdaptiveWeights(rows, { components, minimumSample: 30 });
  assert.equal(report.regimes.TREND.components.momentum.samples, 30);
  assert.equal(report.regimes.RANGE.components.momentum.samples, 30);
  assert.notDeepEqual(report.regimes.TREND.components.momentum, report.regimes.RANGE.components.momentum);
});

test("uses neutral baseline when a component has no skill or observations", () => {
  assert.equal(componentStats([], "momentum").brier, null);
  const report = regimeAdaptiveWeights([], { components, minimumSample: 30 });
  assert.equal(report.regimes.UNLABELED.ready, false);
  assert.deepEqual(report.regimes.UNLABELED.weights, { momentum: 0.5, mfi14SpotFast: 0.5 });
});

test("legacy strike-only outcomes do not count toward adaptive weights", () => {
  const legacy = Array.from({ length: 40 }, (_, i) => ({
    regime: "TREND", result: i % 2 ? "yes" : "no",
    components: { momentum: 90, mfi14SpotFast: 50 }
  }));
  const report = regimeAdaptiveWeights(legacy, { components, minimumSample: 30 });
  assert.equal(report.regimes.TREND, undefined);
  assert.equal(report.regimes.UNLABELED.ready, false);
  assert.equal(report.regimes.UNLABELED.components.momentum.samples, 0);
});
