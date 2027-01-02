"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const html = fs.readFileSync(require("node:path").join(__dirname, "../public/terminal.html"), "utf8");
const dashboardHtml = fs.readFileSync(require("node:path").join(__dirname, "../public/index.html"), "utf8");
test("Atlas terminal has the key live decision panels", () => {
  for (const id of ["price","action","healthChecks","cvdDelta","divergence","paperTrades","accuracy","executionState","mfi15","mfi1","mfi3","mfi5","mfiComparison"]) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.match(html, /\/api\/diagnostics/);
  assert.match(html, /\/api\/atlas-entry-exit/);
  assert.match(html, /\/api\/cvd/);
  assert.match(html, /id="mfiSource"/);
  assert.match(dashboardHtml, /LAST 1 HOUR/);
  assert.match(dashboardHtml, /window=1h/);
  assert.match(dashboardHtml, /id="mfiBar1m"/);
  assert.match(dashboardHtml, /id="cvdMfiReading"/);
  assert.match(dashboardHtml, /\/api\/spot-mfi/);
  assert.match(html, /\/live/);
});
test("Atlas terminal inline browser JavaScript parses", () => {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1, "expected one inline application script");
  assert.doesNotThrow(() => new vm.Script(scripts[0][1], { filename: "terminal-inline.js" }));
});


test("Atlas terminal starts the CF scorecard and checks live websocket freshness", () => {
  assert.match(html, /refreshCfScorecard\(\);/);
  assert.match(html, /setInterval\(refreshCfScorecard,30000\)/);
  assert.match(html, /SOCKET HEARTBEAT STALE/);
  assert.match(html, /LIVE FEED/);
});
