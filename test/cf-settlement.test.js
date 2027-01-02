"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createCfSettlementTracker, extractCfAverages } = require("../lib/cf-settlement");

const avg = (value, end, size = 60) => ({
  value: String(value), window_size: size,
  window_start_ts_ms: end - 60000, window_end_ts_exclusive: end
});

test("extracts Kalshi CF trailing and final-minute XRP averages", () => {
  const result = extractCfAverages({ msg: {
    index_id: "XRPUSD_RTI",
    avg_60s_data: avg("2.10", 100000),
    last_60s_windowed_average_15min: avg("2.12", 100000, 60)
  }});
  assert.equal(result.indexId, "XRPUSD_RTI");
  assert.equal(result.rolling60s.value, 2.1);
  assert.equal(result.rolling60s.windowDurationMs, 60000);
  assert.equal(result.finalMinute15m.value, 2.12);
});

test("decodes stringified nested CF payloads and preserves outer index id", () => {
  const payload = {
    index_id: "XRPUSD_RTI",
    data: JSON.stringify({
      avg_60s_data: avg("2.20", 100000),
      last_60s_windowed_average_15min: avg("2.21", 100000)
    })
  };
  const result = extractCfAverages(payload);
  assert.equal(result.indexId, "XRPUSD_RTI");
  assert.equal(result.rolling60s.value, 2.2);
  assert.equal(result.finalMinute15m.value, 2.21);
});

test("preserves averages on the outer envelope when nested data contains the live tick", () => {
  const tracker = createCfSettlementTracker();
  tracker.setMarket({ ticker: "KXXRP15M-OUTER", openTime: 100000, strike: 2.1 });
  const payload = {
    index_id: "XRPUSD_RTI",
    avg_60s_data: avg("2.10", 100000),
    data: { type: "cfbenchmarks_value", time: 100000, id: "XRPUSD_RTI", value: "2.11" }
  };
  assert.equal(tracker.ingest(payload, 100000), true);
  assert.equal(tracker.snapshot(100000).rolling60s.value, 2.1);
  assert.equal(tracker.snapshot(100000).openingCaptured, true);
});

test("captures opening average only at the market-open boundary", () => {
  const tracker = createCfSettlementTracker();
  tracker.setMarket({ ticker: "KXXRP15M-TEST", openTime: 100000, strike: 2.1 });
  assert.equal(tracker.ingest({ msg: { index_id: "XRPUSD_RTI", avg_60s_data: avg(2.1, 99000) }}, 100000), true);
  assert.equal(tracker.snapshot(100000).openingCaptured, true);
  assert.equal(tracker.snapshot(100000).openingVsStrike, 0);
});

test("recovers the opening average when the next market rollover is delayed", () => {
  const tracker = createCfSettlementTracker();
  tracker.setMarket({ ticker: "KXXRP15M-PREVIOUS", openTime: 40000, strike: 2.0 });

  // The CF stream observes the next contract's opening boundary while the
  // market API still reports the previous ticker.
  tracker.ingest({
    msg: { index_id: "XRPUSD_RTI", avg_60s_data: avg(2.11, 100000) }
  }, 100000);

  // The active-market endpoint does not advance to the next ticker until later.
  tracker.setMarket({
    ticker: "KXXRP15M-NEXT", openTime: 100000, strike: 2.11
  });

  const snapshot = tracker.snapshot(280000);
  assert.equal(snapshot.openingCaptured, true);
  assert.equal(snapshot.opening60s.value, 2.11);
  assert.equal(snapshot.openingVsStrike, 0);
  assert.equal(snapshot.status, "TRACKING_TO_SETTLEMENT");
});

test("does not infer opening average when the opening window was missed", () => {
  const tracker = createCfSettlementTracker();
  tracker.setMarket({ ticker: "KXXRP15M-TEST", openTime: 100000, strike: 2.1 });
  tracker.ingest({ msg: { index_id: "XRPUSD_RTI", avg_60s_data: avg(2.2, 110000) }}, 110000);
  assert.equal(tracker.snapshot(110000).openingCaptured, false);
});

test("keeps final-minute settlement average distinct from rolling average", () => {
  const tracker = createCfSettlementTracker();
  tracker.setMarket({ ticker: "KXXRP15M-TEST", openTime: 100000, strike: 2.1 });
  tracker.ingest({ msg: { index_id: "XRPUSD_RTI", avg_60s_data: avg(2.1, 100000) }}, 100000);
  tracker.ingest({ msg: { index_id: "XRPUSD_RTI", last_60s_windowed_average_15min: avg(2.15, 999000) }}, 999000);
  const snap = tracker.snapshot(1000000);
  assert.equal(snap.finalMinute15m.value, 2.15);
  assert.equal(snap.finalVsStrike, 0.05);
});

test("ignores other CF indexes and malformed averages", () => {
  const tracker = createCfSettlementTracker();
  assert.equal(tracker.ingest({ msg: { index_id: "ETHUSD_RTI", avg_60s_data: avg(2.1, 100000) }}), false);
  assert.equal(tracker.ingest({ msg: { index_id: "XRPUSD_RTI", avg_60s_data: { value: "bad" } }}), false);
  assert.equal(tracker.snapshot().rolling60s, null);
});
