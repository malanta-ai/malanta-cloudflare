import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseLoad, onSchedule, BOOTSTRAP_CRON, DAILY_CRON, CURRENT_KEY } from "../src/schedule.js";

const complete = { source: "malanta-taxii", partial: false };
const partial = { source: "malanta-taxii", partial: true };
const at = (iso) => new Date(iso);
const MON_16 = at("2026-11-30T16:30:00Z"), MON_01 = at("2026-11-30T01:00:00Z"), SUN_01 = at("2026-12-06T01:00:00Z");

test("bootstrap: a full load when there is no complete index, nothing otherwise", () => {
  assert.equal(chooseLoad({ cron: BOOTSTRAP_CRON, now: MON_16, manifest: null }), "full");
  assert.equal(chooseLoad({ cron: BOOTSTRAP_CRON, now: MON_16, manifest: { version: 1 } }), "full"); // not Malanta's
  assert.equal(chooseLoad({ cron: BOOTSTRAP_CRON, now: MON_16, manifest: partial }), "full");
  assert.equal(chooseLoad({ cron: BOOTSTRAP_CRON, now: MON_16, manifest: complete }), null);
});

test("bootstrap: never while a load runs or within an hour of the last start; any time of day otherwise", () => {
  const cur = { id: "full-x", started: "2026-11-30T16:00:00Z" };
  assert.equal(chooseLoad({ cron: BOOTSTRAP_CRON, now: MON_16, manifest: null, current: cur, currentActive: true }), null);
  assert.equal(chooseLoad({ cron: BOOTSTRAP_CRON, now: MON_16, manifest: null, current: cur, currentActive: false }), null);
  assert.equal(chooseLoad({ cron: BOOTSTRAP_CRON, now: at("2026-11-30T17:01:00Z"), manifest: null, current: cur, currentActive: false }), "full");
  assert.equal(chooseLoad({ cron: BOOTSTRAP_CRON, now: at("2026-11-30T22:45:00Z"), manifest: null }), "full");
});

test("daily: whichever cron isn't the 15-minute one, so the time is set in config only", () => {
  assert.equal(chooseLoad({ cron: "30 3 * * *", now: at("2026-12-01T03:30:00Z"), manifest: complete }), "delta");
});

test("daily: delta on weekdays, full reload on Sundays, full when no complete index, skip while a load runs", () => {
  assert.equal(chooseLoad({ cron: DAILY_CRON, now: MON_01, manifest: complete }), "delta");
  assert.equal(chooseLoad({ cron: DAILY_CRON, now: SUN_01, manifest: complete }), "full");
  assert.equal(chooseLoad({ cron: DAILY_CRON, now: MON_01, manifest: partial }), "full");
  assert.equal(chooseLoad({ cron: DAILY_CRON, now: MON_01, manifest: complete, current: { id: "x" }, currentActive: true }), null);
});

test("onSchedule starts one Workflow with a dated id and records it", async () => {
  const kv = new Map(), created = [];
  const env = {
    VERDICTS: { get: async (k, o) => (kv.has(k) ? (o?.type === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null),
                put: async (k, v) => kv.set(k, v) },
    TAXII_LOAD: { create: async (o) => created.push(o), get: async () => ({ status: async () => ({ status: "running" }) }) },
  };
  const r = await onSchedule(BOOTSTRAP_CRON, env, MON_16);
  assert.deepEqual(created, [{ id: "full-2026-11-30-16-30", params: { mode: "full" } }]);
  assert.equal(JSON.parse(kv.get(CURRENT_KEY)).id, "full-2026-11-30-16-30");
  assert.equal(r.action, "start");
  const again = await onSchedule(BOOTSTRAP_CRON, env, at("2026-11-30T16:45:00Z")); // the first one still runs
  assert.equal(again.action, "skip");
  assert.equal(created.length, 1);
});

test("a failed daily delta is retried by the 15-minute check an hour after it started", () => {
  const cur = { id: "delta-x", mode: "delta", started: "2026-12-01T01:00:00Z" };
  assert.equal(chooseLoad({ cron: BOOTSTRAP_CRON, now: at("2026-12-01T01:30:00Z"), manifest: complete, current: cur, currentFailed: true }), null);
  assert.equal(chooseLoad({ cron: BOOTSTRAP_CRON, now: at("2026-12-01T02:00:00Z"), manifest: complete, current: cur, currentFailed: true }), "delta");
  assert.equal(chooseLoad({ cron: BOOTSTRAP_CRON, now: at("2026-12-01T02:00:00Z"), manifest: complete, current: cur, currentFailed: false }), null);
});
