"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildZoneAbSample, buildZoneAbReport } = require("../lib/pulse-zone-ab");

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
  assert.equal(report.horizons["60s"].control.accuracyPct, 0);
});
