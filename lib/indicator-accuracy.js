"use strict";

function calculateIndicatorAccuracy(rows, horizon, field, source) {
  const eligible = (Array.isArray(rows) ? rows : []).filter(row => {
    if (!row || !row.outcomes || !row.outcomes[horizon]) return false;
    if (!["UP", "DOWN"].includes(row.outcomes[horizon].actual)) return false;
    const value = row[field];
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return false;
    if (source && row[field.startsWith("spotMfi") ? "spotMfiSource" : "mfiSource"] !== source) return false;
    return true;
  });
  const correct = eligible.filter(row => (Number(row[field]) >= 50 ? "UP" : "DOWN") === row.outcomes[horizon].actual).length;
  return { samples: eligible.length, correct,
    accuracyPct: eligible.length ? Number((correct / eligible.length * 100).toFixed(1)) : null,
    rule: "Above or equal to 50 = UP; below 50 = DOWN; flat outcomes excluded." };
}

module.exports = { calculateIndicatorAccuracy };
