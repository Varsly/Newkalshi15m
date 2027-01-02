"use strict";

// MFI and VWAP for the active Kalshi XRP binary contract.
// Each Kalshi print supplies a YES price; the paired NO price is its complement.
// Contract count is used as volume for both outcome-side price series.
const TIMEFRAMES = { "15s": 15000, "1m": 60000, "3m": 180000, "5m": 300000 };
// Five-minute MFI needs 16 candles (75 minutes) for 14 money-flow comparisons.
// Keep a two-hour buffer so the slowest supported timeframe can actually warm up.
const RETENTION_MS = 2 * 60 * 60 * 1000;

function calculateMfi(bars, period = 14) {
  if (!Array.isArray(bars) || bars.length < period + 1) {
    return { value: null, ready: false, samples: Math.max(0, (bars || []).length - 1), required: period };
  }
  let positive = 0, negative = 0;
  const typical = b => (b.high + b.low + b.close) / 3;
  for (let i = bars.length - period; i < bars.length; i++) {
    const flow = typical(bars[i]) * bars[i].volume;
    const change = typical(bars[i]) - typical(bars[i - 1]);
    if (change > 0) positive += flow;
    else if (change < 0) negative += flow;
  }
  const value = positive === 0 && negative === 0 ? 50 : negative === 0 ? 100 :
    positive === 0 ? 0 : 100 - 100 / (1 + positive / negative);
  return { value: Number(value.toFixed(2)), ready: true, samples: period, required: period,
    positiveMoneyFlow: Number(positive.toFixed(4)), negativeMoneyFlow: Number(negative.toFixed(4)) };
}

function createKalshiContractIndicatorEngine(options = {}) {
  const retentionMs = options.retentionMs || RETENTION_MS;
  const trades = [];
  const seen = new Set();
  let marketTicker = null;
  function setMarket(ticker) {
    if (ticker !== marketTicker) { marketTicker = ticker || null; trades.length = 0; seen.clear(); }
  }
  function recordTrade(trade, now = Date.now()) {
    if (!trade || !marketTicker || trade.market_ticker !== marketTicker) return false;
    const id = String(trade.trade_id || "");
    const yesPrice = Number(trade.yes_price_dollars ?? trade.price_dollars ?? trade.price);
    const count = Number(trade.count_fp ?? trade.count);
    let time = Number(trade.ts_ms);
    if (!Number.isFinite(time) || time <= 0) time = Number(trade.ts) * 1000;
    if (!id || seen.has(id) || !(yesPrice > 0 && yesPrice < 1) || !(count > 0) ||
        !Number.isFinite(time) || time > now + 30000 || time < now - retentionMs) return false;
    trades.push({ id, time, count, yesPrice, noPrice: 1 - yesPrice });
    seen.add(id);
    while (trades.length && trades[0].time < now - retentionMs) {
      const old = trades.shift(); seen.delete(old.id);
    }
    return true;
  }
  function barsFor(side, interval, now) {
    const rows = trades.filter(t => t.time <= now && t.time >= now - retentionMs);
    if (!rows.length) return [];
    const priceKey = side === "yes" ? "yesPrice" : "noPrice";
    const grouped = new Map();
    for (const t of rows) {
      const bucket = Math.floor(t.time / interval) * interval, price = t[priceKey];
      let b = grouped.get(bucket);
      if (!b) grouped.set(bucket, b = { time: bucket, open: price, high: price, low: price, close: price, volume: t.count });
      else { b.high = Math.max(b.high, price); b.low = Math.min(b.low, price); b.close = price; b.volume += t.count; }
    }
    const actual = [...grouped.values()].sort((a,b) => a.time - b.time);
    const bars = [];
    for (let i = 0; i < actual.length; i++) {
      bars.push(actual[i]);
      if (i && actual[i].time - actual[i - 1].time > interval) {
        const prev = actual[i - 1], gap = Math.floor((actual[i].time - prev.time) / interval);
        for (let j = 1; j < gap && bars.length < 60; j++) bars.splice(bars.length - 1, 0,
          { time: prev.time + j * interval, open: prev.close, high: prev.close, low: prev.close, close: prev.close, volume: 0 });
      }
    }
    return bars.slice(-60);
  }
  function sideSnapshot(side, now) {
    const priceKey = side === "yes" ? "yesPrice" : "noPrice";
    const rows = trades.filter(t => t.time >= now - 60 * 60 * 1000 && t.time <= now);
    const volume = rows.reduce((s,t) => s + t.count, 0);
    const notional = rows.reduce((s,t) => s + t[priceKey] * t.count, 0);
    const last = rows[rows.length - 1];
    const vwapValue = volume > 0 ? notional / volume : null;
    const vwapReady = rows.length >= 10 && Number.isFinite(vwapValue) && vwapValue > 0 && !!last;
    const vwap = vwapReady ? {
      value: Number(vwapValue.toFixed(6)),
      deviationPct: Number(((last[priceKey] - vwapValue) / vwapValue * 100).toFixed(4)),
      volumeContracts: Number(volume.toFixed(2)), tradeCount: rows.length, ready: true, status: "LIVE"
    } : { value: null, deviationPct: null, volumeContracts: Number(volume.toFixed(2)),
      tradeCount: rows.length, ready: false, status: "WARMING" };
    const timeframes = {};
    for (const [name, interval] of Object.entries(TIMEFRAMES)) {
      const bars = barsFor(side, interval, now);
      timeframes[name] = { ...calculateMfi(bars, 14), barCount: bars.length, intervalMs: interval };
    }
    return { lastPrice: last ? Number(last[priceKey].toFixed(6)) : null, timeframes, vwap };
  }
  function snapshot(now = Date.now()) {
    while (trades.length && trades[0].time < now - retentionMs) {
      const old = trades.shift(); seen.delete(old.id);
    }
    const last = trades[trades.length - 1];
    return {
      source: "Kalshi XRP 15-minute contract trade prints",
      marketTicker, status: !last ? "WARMING" : now - last.time > 20000 ? "STALE" : "LIVE",
      lastTradeAt: last ? new Date(last.time).toISOString() : null,
      tradeAgeMs: last ? Math.max(0, now - last.time) : null,
      retainedTrades: trades.length,
      sides: { yes: sideSnapshot("yes", now), no: sideSnapshot("no", now) },
      paperOnly: true,
      note: "YES uses Kalshi YES contract trade prices; NO uses the complementary 1-YES price. Volume is matched contract count, not XRP spot volume. Each MFI timeframe requires 15 bars (14 money-flow comparisons); VWAP becomes ready after 10 valid prints."
    };
  }
  return { setMarket, recordTrade, snapshot };
}
module.exports = { calculateMfi, createKalshiContractIndicatorEngine, TIMEFRAMES };
