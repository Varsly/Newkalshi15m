"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildZoneAbSample, buildZoneAbReport, wilsonInterval, summarizePaired } = require("../lib/pulse-zone-ab");

test("zone contribution can promote an otherwise unconfirmed setup in the experimental arm", () => {
  const snapshot = { status: "LIVE", sampledAt: new Date(1000).toISOString(),
    reversal: { score: 82, triggerReady: true, side: "UP", zoneConfluence: { score: 20 } },
    pullback: { score: 0, triggerReady: false, side: null } };
  const row = buildZoneAbSample(snapshot);
  assert.equal(row.withZones.side, "UP");
  assert.equal(row.withoutZones.side, null);
  assert.equal(row.withoutZones.setup, "WAIT");
});

test("report compares both variants on the same resolved outcomes", () => {
  const rows = [
    { zoneAB: { withoutZones: { side: "UP" }, withZones: { side: "UP" } },
      outcomes: { "15s": { actual: "UP" }, "60s": { actual: "DOWN" } } },
    { zoneAB: { withoutZones: { side: null }, withZones: { side: "DOWN" } },
      outcomes: { "15s": { actual: "DOWN" }, "60s": { actual: "DOWN" } } }
  ];
  const report = buildZoneAbReport(rows);
  assert.equal(report.sampleCount, 2);
  assert.equal(report.horizons["15s"].control.signals, 1);
  assert.equal(report.horizons["15s"].experimental.signals, 2);
  assert.equal(report.horizons["15s"].experimental.accuracyPct, 100);
  assert.equal(report.horizons["15s"].experimental.accuracyCI95.method, "Wilson score interval · 95%");
  assert.equal(report.horizons["15s"].paired.comparableSamples, 1);
  assert.equal(report.horizons["60s"].control.accuracyPct, 0);
});

test("Wilson interval is bounded and omitted when there are no decisive outcomes", () => {
  const interval = wilsonInterval(8, 10);
  assert.ok(interval.lowerPct > 0 && interval.lowerPct < 80);
  assert.ok(interval.upperPct > 80 && interval.upperPct < 100);
  assert.equal(wilsonInterval(0, 0), null);
});

test("paired comparison counts only timestamps where both variants emitted decisive signals", () => {
  const rows = [
    { zoneAB: { withoutZones: { side: "UP" }, withZones: { side: "DOWN" } }, outcomes: { "15s": { actual: "DOWN" } } },
    { zoneAB: { withoutZones: { side: "DOWN" }, withZones: { side: "UP" } }, outcomes: { "15s": { actual: "DOWN" } } },
    { zoneAB: { withoutZones: { side: null }, withZones: { side: "UP" } }, outcomes: { "15s": { actual: "UP" } } },
    { zoneAB: { withoutZones: { side: "UP" }, withZones: { side: "DOWN" } }, outcomes: { "15s": { actual: "FLAT" } } }
  ];
  const paired = summarizePaired(rows, "15s");
  assert.equal(paired.comparableSamples, 2);
  assert.equal(paired.experimentalWins, 1);
  assert.equal(paired.controlWins, 1);
  assert.equal(paired.ties, 0);
  assert.equal(paired.pairedAccuracyLiftPts, 0);
});
