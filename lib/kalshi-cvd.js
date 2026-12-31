"use strict";

// Directional Kalshi XRP contract CVD. Positive = YES-side taker exposure (UP);
// negative = NO-side taker exposure (DOWN). This is contract flow, not spot XRP volume.
function createKalshiCvdEngine(options = {}) {
  const windowMs = options.windowMs || 300000;
  const maxTrades = options.maxTrades || 10000;
  let marketTicker = null;
  let trades = [];
  const seen = new Set();

  function setMarket(ticker) {
    if (ticker !== marketTicker) { marketTicker = ticker || null; trades = []; seen.clear(); }
  }

  function recordTrade(trade, now = Date.now()) {
    if (!trade || !marketTicker || trade.market_ticker !== marketTicker) return false;
    const id = String(trade.trade_id || "");
    // Current Kalshi schema: count_fp, taker_outcome_side and taker_book_side.
    // Keep legacy aliases for older payload variants.
    const rawSide = String(trade.taker_book_side || trade.taker_outcome_side || trade.taker_side || "").toLowerCase();
    const side = ["bid", "yes"].includes(rawSide) ? "up" : ["ask", "no"].includes(rawSide) ? "down" : "";
    const count = Number(trade.count_fp ?? trade.count);
    const price = Number(trade.yes_price_dollars ?? trade.price_dollars ?? trade.price);
    let ts = Number(trade.ts_ms);
    if (!Number.isFinite(ts) || ts <= 0) ts = Number(trade.ts) * 1000;
    if (!id || seen.has(id) || !side ||
        !Number.isFinite(count) || count <= 0 || !Number.isFinite(price) ||
        price <= 0 || price >= 1 || !Number.isFinite(ts) || ts <= 0 ||
        ts > now + 30000 || ts < now - windowMs) return false;

    trades.push({ id, side, count, price, time: ts });
    seen.add(id);
    while (trades.length > maxTrades) {
      const removed = trades.shift();
      seen.delete(removed.id);
    }
    const cutoff = now - windowMs;
    while (trades.length && trades[0].time < cutoff) {
      const removed = trades.shift();
      seen.delete(removed.id);
    }
    return true;
  }

  function summarize(window, now) {
    const rows = trades.filter(t => t.time >= now - window && t.time <= now);
    const ups = rows.filter(t => t.side === "up");
    const downs = rows.filter(t => t.side === "down");
    const upVolume = ups.reduce((s, t) => s + t.count, 0);
    const downVolume = downs.reduce((s, t) => s + t.count, 0);
    const total = upVolume + downVolume;
    const delta = upVolume - downVolume;
    const first = rows[0], last = rows[rows.length - 1];
    const priceChange = first && last ? last.price - first.price : null;
    const divergence = total < 1 ? "INSUFFICIENT TRADES" :
      priceChange > 0 && delta < 0 ? "BEARISH DIVERGENCE" :
      priceChange < 0 && delta > 0 ? "BULLISH DIVERGENCE" : "NO DIVERGENCE";
    return {
      windowMs: window, trades: rows.length, upTrades: ups.length, downTrades: downs.length,
      buyContracts: Number(upVolume.toFixed(2)), sellContracts: Number(downVolume.toFixed(2)),
      upContracts: Number(upVolume.toFixed(2)), downContracts: Number(downVolume.toFixed(2)),
      deltaContracts: Number(delta.toFixed(2)), pressurePct: total ? Number((delta / total * 100).toFixed(1)) : null,
      firstPrice: first ? first.price : null, lastPrice: last ? last.price : null,
      priceChange: priceChange === null ? null : Number(priceChange.toFixed(4)),
      divergence, lastTradeAt: last ? new Date(last.time).toISOString() : null
    };
  }

  function snapshot(now = Date.now()) {
    trades = trades.filter(t => t.time >= now - windowMs && t.time <= now);
    const last = trades[trades.length - 1];
    return {
      source: "Kalshi public XRP contract trade prints",
      instrument: "YES/NO taker directional flow",
      marketTicker,
      status: last && now - last.time <= 15000 ? "LIVE" : trades.length ? "QUIET" : "WAITING",
      lastTradeAt: last ? new Date(last.time).toISOString() : null,
      lastTradeAgeMs: last ? Math.max(0, now - last.time) : null,
      windows: { "15s": summarize(15000, now), "1m": summarize(60000, now), "5m": summarize(300000, now) },
      paperOnly: true,
      note: "Positive delta = YES-side taker flow (UP); negative = NO-side taker flow (DOWN). Contract flow is not XRP spot/exchange-wide volume."
    };
  }
  return { setMarket, recordTrade, snapshot };
}
module.exports = { createKalshiCvdEngine };
