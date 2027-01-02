"use strict";

function summarizeMarketEvents(trades) {
  const rows = Array.isArray(trades) ? trades : [];
  const events = new Map();

  for (const trade of rows) {
    if (!trade || trade.calibrationMode || trade.modeledFill) continue;
    const ticker = String(trade.marketEventId || trade.ticker || "").trim();
    // Legacy records without a ticker remain separate rather than being merged
    // into one unknown event.
    const key = ticker || String(trade.id || "unkeyed-" + events.size);
    const current = events.get(key) || { marketEventId: key, tradeRecords: 0, netPnl: 0 };
    current.tradeRecords += 1;
    current.netPnl += Number(trade.pnl || 0);
    events.set(key, current);
  }

  const values = [...events.values()];
  const wins = values.filter(event => event.netPnl > 0).length;
  const losses = values.filter(event => event.netPnl < 0).length;
  const flat = values.length - wins - losses;
  return {
    independentMarketEvents: values.length,
    correlatedTradeRecords: values.reduce((sum, event) => sum + Math.max(0, event.tradeRecords - 1), 0),
    eventLevelWins: wins,
    eventLevelLosses: losses,
    eventLevelFlat: flat,
    eventLevelWinRate: values.length ? Number((wins / values.length * 100).toFixed(2)) : null,
    eventLevelNetPnl: Number(values.reduce((sum, event) => sum + event.netPnl, 0).toFixed(4))
  };
}

module.exports = { summarizeMarketEvents };
