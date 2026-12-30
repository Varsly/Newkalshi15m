"use strict";

function inspectBinaryBook(yesBid, noBid) {
  const yes = Number(yesBid), no = Number(noBid);
  if (!Number.isFinite(yes) || !Number.isFinite(no) || yes <= 0 || no <= 0) {
    return { status: "incomplete", tradable: false, combinedBid: null, excess: null };
  }
  const combinedBid = yes + no;
  const excess = combinedBid - 1;
  if (combinedBid > 1.005) {
    return { status: "crossed_severe", tradable: false, combinedBid, excess };
  }
  if (combinedBid > 1) {
    return { status: "crossed_minor", tradable: false, combinedBid, excess };
  }
  return { status: "clean", tradable: true, combinedBid, excess };
}

module.exports = { inspectBinaryBook };
