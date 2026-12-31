"use strict";

function buildAtlasHealth(input = {}, now = Date.now()) {
  const age = value => value == null || value === "" || !Number.isFinite(Number(value)) ? null : Math.max(0, now - Number(value));
  const tickAgeMs = age(input.tickAt);
  const messageAgeMs = age(input.lastMessageAt);
  const orderbookAgeMs = age(input.orderbookAt);
  const strikeAgeMs = age(input.strikeAt);
  const quoteValues = [input.yesBid, input.yesAsk, input.noBid, input.noAsk].map(Number);
  const rawQuotes = [input.yesBid, input.yesAsk, input.noBid, input.noAsk];
  const quotesPresent = rawQuotes.every(v => v !== null && v !== undefined && v !== "") &&
    quoteValues.every(Number.isFinite) && quoteValues.every(v => v >= 0 && v < 1);
  const quotesOrdered = quotesPresent && Number(input.yesBid) < Number(input.yesAsk) &&
    Number(input.noBid) < Number(input.noAsk);
  const bookTrusted = input.bookTrusted === true && input.orderbookStatus === "trusted";
  const checks = [
    { id: "websocket", label: "Kalshi websocket", status: input.connected ? "ok" : "warning",
      detail: input.connected ? "Connected" : "Disconnected / reconnecting" },
    { id: "websocket_activity", label: "Websocket activity", status: messageAgeMs !== null && messageAgeMs <= 30000 ? "ok" : "warning",
      ageMs: messageAgeMs, detail: messageAgeMs === null ? "No messages received" : "Last message " + Math.round(messageAgeMs / 1000) + "s ago" },
    { id: "benchmark", label: "XRP benchmark", status: tickAgeMs !== null && tickAgeMs >= 0 && tickAgeMs <= 15000 ? "ok" : "blocked",
      ageMs: tickAgeMs, detail: tickAgeMs === null ? "No valid benchmark tick" : "Last valid tick " + Math.round(tickAgeMs / 1000) + "s ago" },
    { id: "cf_5hz", label: "XRP 5Hz subscription", status: input.cf5hzSubscribed ? "ok" : "warning",
      detail: input.cf5hzSubscribed ? "Subscribed" : "Subscription not confirmed" },
    { id: "cf_1hz", label: "XRP 1Hz subscription", status: input.cf1hzSubscribed ? "ok" : "warning",
      detail: input.cf1hzSubscribed ? "Subscribed" : "Subscription not confirmed" },
    { id: "market", label: "Active Kalshi contract", status: input.marketTicker && Number(input.strike) > 0 ? "ok" : "blocked",
      detail: input.marketTicker ? input.marketTicker + " · strike " + input.strike : "No active ticker / strike" },
    { id: "strike_freshness", label: "Strike metadata freshness", status: strikeAgeMs !== null && strikeAgeMs <= 120000 ? "ok" : "warning",
      ageMs: strikeAgeMs, detail: strikeAgeMs === null ? "Strike update time unavailable" : "Last refreshed " + Math.round(strikeAgeMs / 1000) + "s ago" },
    { id: "orderbook_subscription", label: "Orderbook subscription", status: input.orderbookSubscribed ? "ok" : "warning",
      detail: input.orderbookSubscribed ? "Subscribed" : "Subscription not confirmed" },
    { id: "orderbook", label: "Orderbook integrity", status: bookTrusted && quotesOrdered && orderbookAgeMs !== null && orderbookAgeMs <= 30000 ? "ok" : "blocked",
      ageMs: orderbookAgeMs, detail: !bookTrusted ? (input.orderbookNote || "Book not synchronized / trusted") :
        !quotesOrdered ? "Quotes missing, invalid, or crossed" : orderbookAgeMs === null ? "No trusted book update time" : "Trusted book · " + Math.round(orderbookAgeMs / 1000) + "s old" },
    { id: "trade_subscription", label: "Trade-flow subscription", status: input.tradeSubscribed ? "ok" : "warning",
      detail: input.tradeSubscribed ? "Subscribed · CVD can receive prints" : "Trade subscription not confirmed" }
  ];
  const blockers = checks.filter(x => x.status === "blocked").map(x => x.id);
  const warnings = checks.filter(x => x.status === "warning").map(x => x.id);
  const overall = blockers.length ? "blocked" : warnings.length ? "degraded" : "healthy";
  return { at: new Date(now).toISOString(), overall, entriesAllowed: blockers.length === 0,
    checks, blockers, warnings, paperOnly: true,
    note: "Feed integrity is a prerequisite, not evidence of a profitable strategy." };
}

module.exports = { buildAtlasHealth };
