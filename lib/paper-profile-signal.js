"use strict";

// Convert the live one-minute XRP momentum and strike gap into a profile-specific
// direction. Thresholds are percentages (e.g. 0.01 means 0.01%).
function getProfileSignal({ price, strike, oneMinPct, profile } = {}) {
  const p = Number(price), k = Number(strike), momentum = Number(oneMinPct);
  const threshold = Number(profile && profile.one);
  const minGap = Number(profile && profile.gap);
  if (![p, k, momentum, threshold, minGap].every(Number.isFinite) ||
      p <= 0 || k <= 0 || threshold < 0 || minGap < 0) return null;
  const strikeGap = Math.abs(p - k) / k;
  if (strikeGap < minGap) return null;
  if (p > k && momentum >= threshold) return "yes";
  if (p < k && momentum <= -threshold) return "no";
  return null;
}

module.exports = { getProfileSignal };
