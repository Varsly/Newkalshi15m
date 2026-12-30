"use strict";

// Research challenger for 15-minute binary XRP markets.
// Inspired by open prediction-market replay/validation projects; independently authored.
// This is a heuristic score, NOT a trained or calibrated probability and never places orders.

function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
function evaluateResearchChallenger(input = {}) {
  const price = Number(input.price), strike = Number(input.strike);
  const r1 = Number(input.return1mPct), r3 = Number(input.return3mPct);
  const imbalance = Number(input.orderBookImbalance);
  const yesBid = Number(input.yesBid), yesAsk = Number(input.yesAsk);
  const secondsLeft = Number(input.secondsLeft);
  const trusted = input.bookTrusted === true;
  const valid = [price, strike, r1, r3, yesBid, yesAsk, secondsLeft].every(Number.isFinite) &&
    price > 0 && strike > 0 && yesBid > 0 && yesAsk < 1 && yesAsk >= yesBid &&
    secondsLeft > 0 && trusted;
  if (!valid) return { status: "WAIT", direction: "NEUTRAL", scoreYes: null, marketYes: null, edgePts: null, reason: "Need valid spot/strike, fresh returns, trusted uncrossed book and executable quote." };

  const marketYes = (yesBid + yesAsk) * 50;
  const distancePct = (price / strike - 1) * 100;
  // Directional heuristic: price-vs-strike anchors; multi-horizon momentum confirms;
  // imbalance is a small secondary input, deliberately capped against noisy depth.
  const raw = distancePct * 2.8 + r1 * 13 + r3 * 8 + (Number.isFinite(imbalance) ? clamp(imbalance, -0.35, 0.35) * 12 : 0);
  const scoreYes = clamp(50 + raw, 5, 95);
  const executableYes = yesAsk * 100;
  const executableNo = (1 - yesBid) * 100;
  const yesEdge = scoreYes - executableYes;
  const noEdge = (100 - scoreYes) - executableNo;
  const best = yesEdge >= noEdge ? { direction: "YES", edgePts: yesEdge } : { direction: "NO", edgePts: noEdge };
  const timeWindow = secondsLeft >= 120 && secondsLeft <= 840;
  const signal = timeWindow && best.edgePts >= 8 ? best.direction : "NEUTRAL";
  return {
    status: signal === "NEUTRAL" ? "NO_EDGE" : "RESEARCH_CANDIDATE",
    direction: signal, scoreYes: Number(scoreYes.toFixed(2)), marketYes: Number(marketYes.toFixed(2)),
    edgePts: Number(best.edgePts.toFixed(2)), distanceToStrikePct: Number(distancePct.toFixed(5)),
    executableYesCents: Number(executableYes.toFixed(2)), executableNoCents: Number(executableNo.toFixed(2)),
    timeWindow, reason: !timeWindow ? "Outside minute 1–13 entry research window." :
      best.edgePts < 8 ? "Heuristic advantage below 8-point research threshold." :
      "Candidate only; score is uncalibrated and not approved for paper entries."
  };
}
module.exports = { evaluateResearchChallenger };
