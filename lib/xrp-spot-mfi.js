"use strict";

const FEED_URL = "wss://ws-feed.exchange.coinbase.com";
const PRODUCT_ID = "XRP-USD";
const TIMEFRAMES = { "15s": 15000, "1m": 60000, "3m": 180000, "5m": 300000 };
const RETENTION_MS = 2 * 60 * 60 * 1000;

function finite(v) { return Number.isFinite(Number(v)); }
function typical(bar) { return (bar.high + bar.low + bar.close) / 3; }

function calculateMfi(bars, period = 14) {
  if (!Array.isArray(bars) || bars.length < period + 1) {
    return { value: null, ready: false, samples: Math.max(0, (bars || []).length - 1), required: period };
  }
  let positive = 0, negative = 0;
  for (let i = bars.length - period; i < bars.length; i++) {
    const current = bars[i], previous = bars[i - 1];
    const flow = typical(current) * current.volume;
    const delta = typical(current) - typical(previous);
    if (delta > 0) positive += flow;
    else if (delta < 0) negative += flow;
  }
  let value;
  if (positive === 0 && negative === 0) value = 50;
  else if (negative === 0) value = 100;
  else if (positive === 0) value = 0;
  else value = 100 - 100 / (1 + positive / negative);
  return { value: Number(value.toFixed(2)), ready: true, samples: period, required: period,
    positiveMoneyFlow: Number(positive.toFixed(4)), negativeMoneyFlow: Number(negative.toFixed(4)) };
}

function createXrpSpotMfiEngine() {
  const trades = [];
  const seen = new Set();
  let socket = null, reconnectTimer = null, connected = false;
  let lastMessageAt = null, lastTradeAt = null, lastPrice = null;
  let reconnects = 0, errors = [];

  function recordTrade(trade) {
    const price = Number(trade && trade.price), size = Number(trade && trade.size);
    const time = Date.parse(trade && trade.time || "");
    const id = String(trade && trade.trade_id || trade && trade.sequence || "");
    if (!(price > 0) || !(size > 0) || !Number.isFinite(time) || time > Date.now() + 30000 || time < Date.now() - RETENTION_MS) return false;
    if (id && seen.has(id)) return false;
    if (id) {
      seen.add(id);
      if (seen.size > 50000) {
        const keep = trades.slice(-20000);
        seen.clear();
        for (const t of keep) if (t.id) seen.add(t.id);
      }
    }
    trades.push({ time, price, size, id });
    while (trades.length && trades[0].time < Date.now() - RETENTION_MS) {
      const removed = trades.shift();
      if (removed.id) seen.delete(removed.id);
    }
    if (trades.length > 100000) trades.splice(0, trades.length - 100000);
    lastTradeAt = time;
    lastPrice = price;
    return true;
  }

  function barsFor(interval, now) {
    if (!trades.length) return [];
    const firstBucket = Math.floor(trades[0].time / interval) * interval;
    const lastBucket = Math.floor(now / interval) * interval;
    const grouped = new Map();
    for (const t of trades) {
      const bucket = Math.floor(t.time / interval) * interval;
      const bar = grouped.get(bucket);
      if (!bar) grouped.set(bucket, { time: bucket, open: t.price, high: t.price, low: t.price, close: t.price, volume: t.size });
      else {
        bar.high = Math.max(bar.high, t.price);
        bar.low = Math.min(bar.low, t.price);
        bar.close = t.price;
        bar.volume += t.size;
      }
    }
    const bars = [];
    let previousClose = null;
    for (let bucket = firstBucket; bucket <= lastBucket; bucket += interval) {
      const actual = grouped.get(bucket);
      if (actual) {
        bars.push(actual);
        previousClose = actual.close;
      } else if (previousClose !== null) {
        bars.push({ time: bucket, open: previousClose, high: previousClose, low: previousClose, close: previousClose, volume: 0 });
      }
    }
    return bars.slice(-60);
  }

  function snapshot(now = Date.now()) {
    const age = lastTradeAt === null ? null : Math.max(0, now - lastTradeAt);
    const timeframes = {};
    for (const [name, interval] of Object.entries(TIMEFRAMES)) {
      const bars = barsFor(interval, now);
      const result = calculateMfi(bars, 14);
      timeframes[name] = { ...result, barCount: bars.length, intervalMs: interval,
        latestBarAt: bars.length ? new Date(bars[bars.length - 1].time).toISOString() : null };
    }
    const vwapWindowMs = 60 * 60 * 1000;
    const vwapTrades = trades.filter(t => t.time >= now - vwapWindowMs && t.time <= now);
    const vwapVolume = vwapTrades.reduce((sum, t) => sum + t.size, 0);
    const vwapNotional = vwapTrades.reduce((sum, t) => sum + t.price * t.size, 0);
    const vwapValue = vwapVolume > 0 ? vwapNotional / vwapVolume : null;
    const vwapReady = vwapTrades.length >= 10 && Number.isFinite(vwapValue) && vwapValue > 0 && Number.isFinite(lastPrice);
    const vwapDeviationPct = vwapReady ? (lastPrice - vwapValue) / vwapValue * 100 : null;
    return {
      source: "Coinbase Exchange XRP-USD spot trades", productId: PRODUCT_ID,
      volumeUnit: "XRP base-asset units", connected, status: !connected ? "DISCONNECTED" :
        age === null ? "WARMING" : age > 20000 ? "STALE" : "LIVE",
      lastMessageAt: lastMessageAt ? new Date(lastMessageAt).toISOString() : null,
      lastTradeAt: lastTradeAt ? new Date(lastTradeAt).toISOString() : null,
      tradeAgeMs: age, lastPrice, retainedTrades: trades.length, reconnects,
      errors: errors.slice(-3), period: 14, timeframes,
      vwap: { window: "rolling_60m", windowMs: vwapWindowMs, value: vwapReady ? Number(vwapValue.toFixed(8)) : null,
        deviationPct: vwapReady ? Number(vwapDeviationPct.toFixed(4)) : null,
        volumeXrp: Number(vwapVolume.toFixed(4)), tradeCount: vwapTrades.length, ready: vwapReady,
        status: vwapReady ? "LIVE" : "WARMING", source: "Coinbase XRP-USD spot trades" },
      note: "MFI uses Coinbase XRP-USD spot trade volume aggregated into OHLCV bars. Each timeframe needs 15 bars (14 money-flow comparisons). VWAP is a rolling 60-minute trade-size-weighted average from the same Coinbase spot feed; deviation is latest trade price versus VWAP. Coinbase venue data is not CF Benchmarks index-wide volume."
    };
  }

  function connect(WebSocket) {
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
    try {
      socket = new WebSocket(FEED_URL);
      socket.on("open", () => {
        connected = true;
        errors = [];
        console.log("XRP SPOT MFI FEED CONNECTED:", PRODUCT_ID, "via Coinbase Exchange");
        socket.send(JSON.stringify({ type: "subscribe", product_ids: [PRODUCT_ID], channels: ["matches"] }));
      });
      socket.on("message", raw => {
        lastMessageAt = Date.now();
        let msg;
        try { msg = JSON.parse(String(raw)); } catch (_) { return; }
        if (msg.type === "error") {
          const detail = String(msg.message || msg.reason || "Coinbase subscription error").slice(0, 180);
          errors.push(detail); errors = errors.slice(-3);
          console.warn("XRP SPOT MFI FEED MESSAGE ERROR:", detail);
        }
        if ((msg.type === "match" || msg.type === "last_match") && msg.product_id === PRODUCT_ID) {
          const firstTrade = lastTradeAt === null;
          const accepted = recordTrade({ trade_id: msg.trade_id, time: msg.time, price: msg.price, size: msg.size });
          if (accepted && firstTrade) console.log("XRP SPOT MFI FIRST TRADE:", JSON.stringify({ price: lastPrice, at: new Date(lastTradeAt).toISOString() }));
        }
      });
      socket.on("error", err => {
        errors.push(String(err && err.message || err).slice(0, 180));
        errors = errors.slice(-3);
        console.warn("XRP SPOT MFI FEED ERROR:", errors[errors.length - 1]);
      });
      socket.on("close", () => {
        connected = false;
        socket = null;
        reconnects++;
        console.warn("XRP SPOT MFI FEED CLOSED; reconnecting:", reconnects);
        if (!reconnectTimer) reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connect(WebSocket);
        }, Math.min(30000, 1000 * Math.pow(2, Math.min(reconnects, 5))));
        if (reconnectTimer.unref) reconnectTimer.unref();
      });
    } catch (err) {
      connected = false;
      errors.push(String(err && err.message || err).slice(0, 180));
      if (!reconnectTimer) reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect(WebSocket);
      }, 5000);
      if (reconnectTimer.unref) reconnectTimer.unref();
    }
  }

  return { recordTrade, snapshot, connect };
}

module.exports = { calculateMfi, createXrpSpotMfiEngine, TIMEFRAMES };