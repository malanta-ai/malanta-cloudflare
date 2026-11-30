import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compareVersions, checkForUpdate, LATEST_KEY } from "../src/update.js";
import { VERSION } from "../src/version.js";

test("src/version.js matches package.json", () => {
  assert.equal(VERSION, JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
});

test("compareVersions", () => {
  assert.equal(compareVersions("0.1.0", "0.2.0"), -1);
  assert.equal(compareVersions("0.10.0", "0.9.9"), 1);
  assert.equal(compareVersions("1.0.0", "1.0.0"), 0);
  assert.equal(compareVersions("1.0.0-beta.1", "1.0.0"), -1);
});

function fakeEnv() {
  const m = new Map();
  return { m, VERDICTS: { get: async (k, o) => (m.has(k) ? (o?.type === "json" ? JSON.parse(m.get(k)) : m.get(k)) : null),
                          put: async (k, v) => m.set(k, v) } };
}
const registry = (version, ok = true) => async () => ({ ok, json: async () => ({ version }) });

test("a newer version alerts once, checks at most daily, and an unpublished package stays quiet", async () => {
  const env = fakeEnv(), sent = [];
  const notify = async (state, p) => sent.push({ state, ...p });
  const t0 = new Date("2026-12-01T00:00:00Z");
  assert.deepEqual(await checkForUpdate(env, t0, notify, registry("9.0.0")), { latest: "9.0.0", notified: true });
  assert.equal(sent.length, 1); assert.equal(sent[0].kind, "update_available"); assert.match(sent[0].message, /9\.0\.0/);
  assert.equal(await checkForUpdate(env, new Date("2026-12-01T06:00:00Z"), notify, registry("9.0.0")), null); // not due
  await checkForUpdate(env, new Date("2026-12-02T00:15:00Z"), notify, registry("9.0.0"));
  assert.equal(sent.length, 1); // same version: no second alert
  const quiet = fakeEnv();
  await checkForUpdate(quiet, t0, notify, registry(null, false));
  assert.equal(sent.length, 1);
  assert.equal(JSON.parse(quiet.m.get(LATEST_KEY)).version, null);
  assert.equal(await checkForUpdate({ ...env, UPDATE_CHECK: "off" }, new Date("2026-12-09T00:00:00Z"), notify), null);
});
