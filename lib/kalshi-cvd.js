"use strict";

// Kalshi XRP contract trade-flow CVD. This measures YES-contract taker pressure,
// not exchange-wide XRP spot volume. Bid takers are aggressive buyers; ask takers
// are aggressive sellers. Trade prints are deduplicated by trade_id.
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
    const side = String(trade.taker_side || "").toLowerCase();
    const count = Number(trade.count);
    const price = Number(trade.price);
    const ts = Number(trade.ts_ms);
    if (!id || seen.has(id) || !["bid", "ask"].includes(side) ||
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
    const buys = rows.filter(t => t.side === "bid");
    const sells = rows.filter(t => t.side === "ask");
    const buyVolume = buys.reduce((s, t) => s + t.count, 0);
    const sellVolume = sells.reduce((s, t) => s + t.count, 0);
    const total = buyVolume + sellVolume;
    const delta = buyVolume - sellVolume;
    const first = rows[0], last = rows[rows.length - 1];
    const priceChange = first && last ? last.price - first.price : null;
    const divergence = total < 1 ? "INSUFFICIENT TRADES" :
      priceChange > 0 && delta < 0 ? "BEARISH DIVERGENCE" :
      priceChange < 0 && delta > 0 ? "BULLISH DIVERGENCE" : "NO DIVERGENCE";
    return {
      windowMs: window, trades: rows.length, buyTrades: buys.length, sellTrades: sells.length,
      buyContracts: Number(buyVolume.toFixed(2)), sellContracts: Number(sellVolume.toFixed(2)),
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
      instrument: "YES contract taker flow",
      marketTicker,
      status: last && now - last.time <= 15000 ? "LIVE" : trades.length ? "QUIET" : "WAITING",
      lastTradeAt: last ? new Date(last.time).toISOString() : null,
      lastTradeAgeMs: last ? Math.max(0, now - last.time) : null,
      windows: { "15s": summarize(15000, now), "1m": summarize(60000, now), "5m": summarize(300000, now) },
      paperOnly: true,
      note: "CVD is signed contract count from Kalshi taker_side; it is not XRP spot/exchange-wide volume."
    };
  }
  return { setMarket, recordTrade, snapshot };
}
module.exports = { createKalshiCvdEngine };
