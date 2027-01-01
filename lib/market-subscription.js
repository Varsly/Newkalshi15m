"use strict";

const MARKET_CHANNELS = ["ticker", "orderbook_delta", "trade"];

function getMissingMarketChannels(channelSids = {}, pendingChannels = []) {
  const pending = pendingChannels instanceof Set ? pendingChannels : new Set(pendingChannels || []);
  return MARKET_CHANNELS.filter(channel => channelSids[channel] == null && !pending.has(channel));
}

module.exports = { MARKET_CHANNELS, getMissingMarketChannels };
