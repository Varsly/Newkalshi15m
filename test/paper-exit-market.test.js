"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { canManagePaperExit } = require("../lib/paper-exit-market");

test("allows exit management only for the active contract", () => {
  assert.equal(canManagePaperExit("KXXRP15M-A", "KXXRP15M-A"), true);
});
test("blocks an older contract from using the new market orderbook", () => {
  assert.equal(canManagePaperExit("KXXRP15M-A", "KXXRP15M-B"), false);
});
test("blocks missing or invalid ticker identities", () => {
  for (const [trade, active] of [[null, "KXXRP15M-A"], ["", "KXXRP15M-A"], ["KXXRP15M-A", null], ["KXXRP15M-A", ""]]) {
    assert.equal(canManagePaperExit(trade, active), false);
  }
});
