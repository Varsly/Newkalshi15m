"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { indicatorCombinationTournament, modelTournament } = require("../lib/model-lab-intelligence");

const names = ["momentum", "meanReversion", "mfi14SpotFast", "priceActionFast", "macdFast", "orderFlow", "marketImplied"];
function makeRow(result, values, yesProbability = 50) {
  return { result, yesProbability, settlement: { ruleVersion: "cf-opening-average-v2" }, components: Object.fromEntries(names.map((name, i) => [name, values[i]])) };
}

test("enumerates all 2- and 3-component combinations", () => {
  const report = indicatorCombinationTournament([]);
  assert.equal(report.candidateCount, 56);
  assert.equal(report.status, "COLLECTING · INSUFFICIENT COMPLETE-CASE SAMPLE");
});

test("scores every combination on the same complete-case settled sample", () => {
  const rows = Array.from({ length: 40 }, (_, i) => {
    const yes = i % 2 === 1;
    return makeRow(yes ? "yes" : "no", yes ? [80, 75, 70, 65, 60, 55, 52] : [20, 25, 30, 35, 40, 45, 48], yes ? 70 : 30);
  });
  const report = indicatorCombinationTournament(rows);
  assert.equal(report.completeCaseSamples, 40);
  assert.equal(report.top10[0].samples, 40);
  assert.equal(report.top10[0].brier, 0.05062);
  assert.equal(report.benchmark.championBrier, 0.09);
  assert.equal(report.appliedToLiveSignals, false);
});

test("excludes incomplete component rows consistently rather than changing sample per combination", () => {
  const rows = Array.from({ length: 31 }, (_, i) => makeRow(i % 2 ? "yes" : "no", [70, 65, 60, 55, 50, 45, 50]));
  rows.push({ result: "yes", components: { momentum: 90 } });
  const report = indicatorCombinationTournament(rows);
  assert.equal(report.completeCaseSamples, 31);
  assert.ok(report.top10.every(item => item.samples === 31));
});

test("ignores unsettled and invalid outcomes", () => {
  const rows = [
    makeRow("yes", [70, 70, 70, 70, 70, 70, 70]),
    makeRow("pending", [70, 70, 70, 70, 70, 70, 70]),
    makeRow("no", [70, 70, 70, 70, 70, 70, 70])
  ];
  const report = indicatorCombinationTournament(rows);
  assert.equal(report.completeCaseSamples, 2);
});

test("component tournament excludes legacy strike-only settlement labels", () => {
  const rows = [
    { result: "yes", settlement: { ruleVersion: "cf-opening-average-v2" }, components: { momentum: 80 } },
    { result: "no", settlement: { ruleVersion: "cf-opening-average-v2" }, components: { momentum: 20 } },
    { result: "yes", components: { momentum: 99 } }
  ];
  const report = modelTournament(rows);
  assert.equal(report.models.momentum.samples, 2);
  assert.equal(report.models.momentum.accuracy, 100);
});
