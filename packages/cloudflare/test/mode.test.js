import { test } from "node:test";
import assert from "node:assert/strict";
import { modeOf, chooseAction } from "../src/mode.js";

test("MODE: the three modes, case and spaces forgiven; unset means report-only", () => {
  assert.deepEqual(modeOf({}), { mode: "report-only", invalid: null });
  assert.deepEqual(modeOf({ MODE: "" }), { mode: "report-only", invalid: null });
  assert.deepEqual(modeOf({ MODE: "warn" }), { mode: "warn", invalid: null });
  assert.deepEqual(modeOf({ MODE: " Enforce " }), { mode: "enforce", invalid: null });
});

test("an unrecognized MODE runs as report-only and is reported, never as enforce", () => {
  for (const v of ["report only", "enforced", "block", "on"]) {
    assert.deepEqual(modeOf({ MODE: v }), { mode: "report-only", invalid: v });
    assert.equal(chooseAction(modeOf({ MODE: v }).mode, "block", true), "log");
  }
});

test("actions by mode, tier and page load", () => {
  assert.equal(chooseAction("report-only", "block", true), "log");
  assert.equal(chooseAction("warn", "block", true), "warn");
  assert.equal(chooseAction("warn", "block", false), "log");
  assert.equal(chooseAction("enforce", "block", false), "block");
  assert.equal(chooseAction("enforce", "warn", true), "warn");
  assert.equal(chooseAction("enforce", "warn", false), "log");
});
