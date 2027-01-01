"use strict";

// A paper position may only be marked against quotes for its own contract.
function canManagePaperExit(tradeTicker, activeTicker) {
  return typeof tradeTicker === "string" && tradeTicker.length > 0 &&
    typeof activeTicker === "string" && activeTicker.length > 0 &&
    tradeTicker === activeTicker;
}

module.exports = { canManagePaperExit };
