const test = require("node:test");
const assert = require("node:assert/strict");
const { createSettlementCheckScheduler } = require("../lib/settlement-check-scheduler");

test("settlement checks are deduplicated while in flight", () => {
  const scheduler = createSettlementCheckScheduler();
  assert.equal(scheduler.begin("KXXRP15M-TEST", 1000), true);
  assert.equal(scheduler.begin("KXXRP15M-TEST", 1001), false);
  assert.equal(scheduler.isInFlight("KXXRP15M-TEST"), true);
  scheduler.finish("KXXRP15M-TEST", { now: 1002 });
  assert.equal(scheduler.isInFlight("KXXRP15M-TEST"), false);
});

test("normal settlement checks are limited to one per interval per ticker", () => {
  const scheduler = createSettlementCheckScheduler({ intervalMs: 60000 });
  assert.equal(scheduler.begin("A", 1000), true);
  scheduler.finish("A", { now: 1000 });
  assert.equal(scheduler.begin("A", 60999), false);
  assert.equal(scheduler.begin("A", 61000), true);
});

test("HTTP 429 applies the longer rate-limit cooldown", () => {
  const scheduler = createSettlementCheckScheduler({ intervalMs: 60000, rateLimitMs: 120000 });
  assert.equal(scheduler.begin("A", 1000), true);
  scheduler.finish("A", { rateLimited: true, now: 1000 });
  assert.equal(scheduler.begin("A", 120999), false);
  assert.equal(scheduler.begin("A", 121000), true);
});

test("different tickers can be checked independently", () => {
  const scheduler = createSettlementCheckScheduler();
  assert.equal(scheduler.begin("A", 1000), true);
  assert.equal(scheduler.begin("B", 1000), true);
});
