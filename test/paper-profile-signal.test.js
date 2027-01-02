"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { getProfileSignal } = require("../lib/paper-profile-signal");

const profiles = {
  conservative: { one:0.0200, gap:0.000080 },
  balanced: { one:0.0100, gap:0.000040 },
  aggressive: { one:0.0030, gap:0.000015 }
};

test("a moderate down impulse qualifies balanced and aggressive, not conservative", () => {
  const args = { price:0.7198, strike:0.7202, oneMinPct:-0.012, };
  assert.equal(getProfileSignal({ ...args, profile:profiles.conservative }), "no");
  assert.equal(getProfileSignal({ ...args, profile:profiles.balanced }), "no");
  assert.equal(getProfileSignal({ ...args, profile:profiles.aggressive }), "no");
});
test("a 0.00833 percent down impulse only qualifies the aggressive profile", () => {
  const args = { price:0.7198, strike:0.7202, oneMinPct:-0.00833 };
  assert.equal(getProfileSignal({ ...args, profile:profiles.conservative }), null);
  assert.equal(getProfileSignal({ ...args, profile:profiles.balanced }), null);
  assert.equal(getProfileSignal({ ...args, profile:profiles.aggressive }), "no");
});
test("stronger momentum can qualify all three profiles", () => {
  const args = { price:0.7198, strike:0.7202, oneMinPct:-0.025 };
  for (const profile of Object.values(profiles)) assert.equal(getProfileSignal({ ...args, profile }), "no");
});
test("signal is blocked when price is on the wrong side of strike or gap is too small", () => {
  assert.equal(getProfileSignal({ price:0.7203, strike:0.7202, oneMinPct:-0.03, profile:profiles.aggressive }), null);
  assert.equal(getProfileSignal({ price:0.72021, strike:0.7202, oneMinPct:0.03, profile:profiles.conservative }), null);
});
test("invalid input cannot produce a signal", () => {
  assert.equal(getProfileSignal({ price:0, strike:0.72, oneMinPct:1, profile:profiles.aggressive }), null);
  assert.equal(getProfileSignal({ price:0.71, strike:0.72, oneMinPct:NaN, profile:profiles.aggressive }), null);
});
