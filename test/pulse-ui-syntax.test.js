"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("all inline dashboard scripts parse as JavaScript", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  const scripts = html.split("<script").slice(1).map(block => block.slice(block.indexOf(">") + 1).split("</script>")[0]);
  assert.ok(scripts.length > 0, "expected at least one inline script");
  scripts.forEach((source, index) => {
    assert.doesNotThrow(() => new vm.Script(source, { filename: "public/index.html:inline-" + index }));
  });
});
