"use strict";

function finitePositive(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseAverage(value) {
  if (!value || typeof value !== "object") return null;
  const average = finitePositive(value.value);
  const windowSize = Number(value.window_size);
  const start = Number(value.window_start_ts_ms);
  const end = Number(value.window_end_ts_exclusive);
  if (average === null || !Number.isFinite(windowSize) || windowSize < 1 ||
      !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return {
    value: average,
    windowSize,
    windowStartMs: start,
    windowEndExclusiveMs: end,
    windowDurationMs: end - start
  };
}

function unwrapPayload(value) {
  let current = value;
  let merged = {};
  for (let depth = 0; depth < 4; depth++) {
    if (typeof current === "string") {
      try { current = JSON.parse(current); } catch { return null; }
    }
    if (!current || typeof current !== "object" || Array.isArray(current)) return null;
    merged = { ...merged, ...current };
    const nested = current.msg !== undefined ? current.msg : current.data;
    if (nested !== undefined && (typeof nested === "object" || typeof nested === "string")) {
      current = nested;
      continue;
    }
    return merged;
  }
  return merged;
}

function extractCfAverages(message) {
  const envelope = unwrapPayload(message);
  if (!envelope) return { indexId: null, rolling60s: null, finalMinute15m: null };
  return {
    indexId: envelope.index_id || envelope.indexId || null,
    rolling60s: parseAverage(envelope.avg_60s_data),
    finalMinute15m: parseAverage(envelope.last_60s_windowed_average_15min)
  };
}

function toMs(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function createCfSettlementTracker(options = {}) {
  const openingToleranceMs = Number(options.openingToleranceMs) || 1500;
  // Keep a bounded history across market rollovers. The active-market API can
  // advance to the next ticker several minutes after its open boundary; keeping
  // the 1Hz CF averages lets us recover the exact opening window when that
  // delayed rollover arrives instead of permanently losing the strike reference.
  const rollingHistory = [];
  const historyRetentionMs = 20 * 60 * 1000;
  const maxHistorySamples = 1800;

  let state = {
    ticker: null,
    openTimeMs: null,
    strike: null,
    rolling60s: null,
    opening60s: null,
    finalMinute15m: null,
    lastUpdatedAt: null
  };

  function findOpeningAverage(openTimeMs) {
    if (openTimeMs === null) return null;
    let best = null;
    let bestDistance = Infinity;
    for (const sample of rollingHistory) {
      const distance = Math.abs(sample.windowEndExclusiveMs - openTimeMs);
      if (sample.windowDurationMs >= 55000 && distance <= openingToleranceMs &&
          distance < bestDistance) {
        best = sample;
        bestDistance = distance;
      }
    }
    return best;
  }

  function rememberRollingAverage(sample) {
    if (!rollingHistory.some(item =>
      item.windowEndExclusiveMs === sample.windowEndExclusiveMs)) {
      rollingHistory.push(sample);
    }
    const newestEnd = rollingHistory.length
      ? rollingHistory[rollingHistory.length - 1].windowEndExclusiveMs
      : sample.windowEndExclusiveMs;
    while (rollingHistory.length > maxHistorySamples ||
      (rollingHistory.length &&
       newestEnd - rollingHistory[0].windowEndExclusiveMs > historyRetentionMs)) {
      rollingHistory.shift();
    }
  }

  function setMarket({ ticker, openTime, strike } = {}) {
    const nextTicker = ticker || null;
    if (nextTicker !== state.ticker) {
      const openTimeMs = toMs(openTime);
      state = {
        ticker: nextTicker,
        openTimeMs,
        strike: finitePositive(strike),
        rolling60s: rollingHistory.length ? rollingHistory[rollingHistory.length - 1] : null,
        opening60s: findOpeningAverage(openTimeMs),
        finalMinute15m: null,
        lastUpdatedAt: null
      };
      return;
    }
    state.openTimeMs = toMs(openTime) || state.openTimeMs;
    state.strike = finitePositive(strike) || state.strike;
    if (!state.opening60s) state.opening60s = findOpeningAverage(state.openTimeMs);
    if (!state.rolling60s && rollingHistory.length) {
      state.rolling60s = rollingHistory[rollingHistory.length - 1];
    }
  }

  function ingest(message, now = Date.now()) {
    const extracted = extractCfAverages(message);
    if (extracted.indexId !== "XRPUSD_RTI") return false;
    let changed = false;
    const rolling = extracted.rolling60s;
    if (rolling) {
      rememberRollingAverage(rolling);
      if (!state.rolling60s ||
          rolling.windowEndExclusiveMs > state.rolling60s.windowEndExclusiveMs) {
        state.rolling60s = rolling;
        changed = true;
      }
      const opening = findOpeningAverage(state.openTimeMs);
      if (opening && (!state.opening60s ||
          Math.abs(opening.windowEndExclusiveMs - state.openTimeMs) <
          Math.abs(state.opening60s.windowEndExclusiveMs - state.openTimeMs))) {
        state.opening60s = opening;
        changed = true;
      }
    }
    const finalAverage = extracted.finalMinute15m;
    if (finalAverage && (!state.finalMinute15m ||
        finalAverage.windowEndExclusiveMs > state.finalMinute15m.windowEndExclusiveMs)) {
      state.finalMinute15m = finalAverage;
      changed = true;
    }
    if (changed) state.lastUpdatedAt = new Date(now).toISOString();
    return changed;
  }

  function snapshot(now = Date.now()) {
    const age = sample => sample ? Math.max(0, now - sample.windowEndExclusiveMs) : null;
    const opening = state.opening60s;
    const final = state.finalMinute15m;
    const current = state.rolling60s;
    const delta = opening && final ? final.value - opening.value : null;
    return {
      ticker: state.ticker,
      strike: state.strike,
      marketOpenTime: state.openTimeMs === null ? null : new Date(state.openTimeMs).toISOString(),
      rolling60s: current ? { ...current, ageMs: age(current) } : null,
      opening60s: opening ? { ...opening, ageMs: age(opening) } : null,
      finalMinute15m: final ? { ...final, ageMs: age(final) } : null,
      finalVsOpening: delta === null ? null : Number(delta.toFixed(8)),
      openingVsStrike: opening && state.strike ? Number((opening.value - state.strike).toFixed(8)) : null,
      finalVsStrike: final && state.strike ? Number((final.value - state.strike).toFixed(8)) : null,
      openingCaptured: !!opening,
      finalMinuteAvailable: !!final,
      finalMinuteComplete: !!(final && final.windowDurationMs >= 55000),
      status: !current ? "WAITING_FOR_CF_AVERAGE" :
        !opening ? "OPENING_AVERAGE_NOT_CAPTURED" :
        !final ? "TRACKING_TO_SETTLEMENT" :
        final.windowDurationMs >= 55000 ? "SETTLEMENT_AVERAGES_AVAILABLE" : "FINAL_MINUTE_IN_PROGRESS",
      lastUpdatedAt: state.lastUpdatedAt,
      note: "CF Benchmarks averages are preserved separately from the 5Hz spot tick. Opening capture requires a live 60s average ending within the configured tolerance of market open; missing history is never fabricated."
    };
  }

  return { setMarket, ingest, snapshot };
}

module.exports = { parseAverage, extractCfAverages, createCfSettlementTracker };
