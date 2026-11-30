import { test } from "node:test";
import assert from "node:assert/strict";
import { assessHealth, runHealth, ALERT_PREFIX, FAILURE_KEY, FIRST_KEY } from "../src/health.js";

const at = (iso) => new Date(iso);
const complete = (built_at) => ({ source: "malanta-taxii", partial: false, built_at });

test("assessHealth: failed load until a complete index is built after it; stale; incomplete after a day", () => {
  const fail = { id: "delta-x", mode: "delta", status: "errored", at: "2026-12-01T01:30:00Z" };
  const now = at("2026-12-01T03:00:00Z");
  assert.deepEqual(assessHealth({ now, manifest: complete("2026-11-30T21:00:00Z"), lastFailure: fail }).map((p) => p.kind), ["load_failed"]);
  assert.deepEqual(assessHealth({ now, manifest: complete("2026-12-01T02:30:00Z"), lastFailure: fail }), []);
  assert.deepEqual(assessHealth({ now: at("2026-12-03T00:00:00Z"), manifest: complete("2026-11-30T21:00:00Z") }).map((p) => p.kind), ["index_stale"]);
  assert.deepEqual(assessHealth({ now, manifest: { source: "malanta-taxii", partial: true }, first: "2026-11-29T15:00:00Z" }).map((p) => p.kind), ["index_incomplete"]);
  assert.deepEqual(assessHealth({ now, manifest: null, first: "2026-12-01T02:00:00Z" }), []);
});

test("runHealth: records the failure, alerts once a day, resolves once, posts a text field to the webhook", async () => {
  const kv = new Map(), posts = [];
  const env = { ALERT_WEBHOOK_URL: "https://hooks.example/x", VERDICTS: {
    get: async (k, o) => (kv.has(k) ? (o?.type === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null),
    put: async (k, v) => kv.set(k, v), delete: async (k) => kv.delete(k) } };
  const realFetch = globalThis.fetch, realLog = console.log;
  globalThis.fetch = async (url, init) => { posts.push(JSON.parse(init.body)); return { ok: true }; };
  console.log = () => {};
  try {
    const state = { manifest: complete("2026-11-30T21:00:00Z"), current: { id: "delta-1", mode: "delta" }, status: "errored" };
    await runHealth(env, at("2026-12-01T01:30:00Z"), state);
    await runHealth(env, at("2026-12-01T01:45:00Z"), state);           // same problem, within a day: no new alert
    assert.equal(posts.length, 1);
    assert.match(posts[0].text, /^Malanta for Cloudflare, problem: The delta feed load delta-1 errored/);
    assert.ok(kv.has(FAILURE_KEY) && kv.has(ALERT_PREFIX + "load_failed"));
    const fixed = { manifest: complete("2026-12-01T02:10:00Z"), current: { id: "delta-2", mode: "delta" }, status: "complete" };
    await runHealth(env, at("2026-12-01T02:15:00Z"), fixed);
    assert.equal(posts.length, 2);
    assert.equal(posts[1].state, "resolved");
    assert.ok(!kv.has(FAILURE_KEY) && !kv.has(ALERT_PREFIX + "load_failed"));
  } finally {
    globalThis.fetch = realFetch; console.log = realLog;
  }
});
