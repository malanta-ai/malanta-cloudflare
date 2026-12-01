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

test("runHealth: records the failure, alerts once a day, resolves once, posts Slack messages", async () => {
  const kv = new Map(), posts = [];
  const env = { SLACK_WEBHOOK_URL: "https://hooks.slack.com/services/T0/B0/abc", VERDICTS: {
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
    assert.match(posts[0].text, /^:rotating_light: \*Malanta for Cloudflare: Problem\.\* The delta feed load delta-1 errored/);
    assert.ok(kv.has(FAILURE_KEY) && kv.has(ALERT_PREFIX + "load_failed"));
    const fixed = { manifest: complete("2026-12-01T02:10:00Z"), current: { id: "delta-2", mode: "delta" }, status: "complete" };
    await runHealth(env, at("2026-12-01T02:15:00Z"), fixed);
    assert.equal(posts.length, 2);
    assert.match(posts[1].text, /^:white_check_mark: \*Malanta for Cloudflare: Resolved\.\*/);
    assert.ok(!kv.has(FAILURE_KEY) && !kv.has(ALERT_PREFIX + "load_failed"));
  } finally {
    globalThis.fetch = realFetch; console.log = realLog;
  }
});

test("alerts are Slack messages; a non-Slack URL isn't posted to; the test alert is rate-limited", async () => {
  const { slackMessage, notify, sendTestAlert } = await import("../src/health.js");
  assert.deepEqual(slackMessage("problem", { message: "The index is 50 hours old." }),
                   { text: ":rotating_light: *Malanta for Cloudflare: Problem.* The index is 50 hours old." });
  const posts = [], realFetch = globalThis.fetch, realLog = console.log;
  globalThis.fetch = async (url, init) => { posts.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 200 }; };
  console.log = () => {};
  try {
    const bad = await notify({ SLACK_WEBHOOK_URL: "https://example.com/hook" }, "test", { kind: "test", message: "x" });
    assert.equal(bad.sent, false); assert.match(bad.error, /not a Slack incoming webhook/); assert.equal(posts.length, 0);
    const kv = new Map();
    const env = { SLACK_WEBHOOK_URL: "https://hooks.slack.com/services/T0/B0/abc", VERDICTS: {
      get: async (k) => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v) } };
    const t0 = new Date("2026-12-01T15:00:00Z");
    assert.equal((await sendTestAlert(env, t0, "a@b.c")).sent, true);
    assert.deepEqual(Object.keys(posts[0].body), ["text"]);
    assert.match(posts[0].body.text, /Test alert from a@b\.c/);
    assert.equal((await sendTestAlert(env, new Date("2026-12-01T15:00:30Z"))).sent, false); // within a minute
    assert.equal(posts.length, 1);
  } finally { globalThis.fetch = realFetch; console.log = realLog; }
});
