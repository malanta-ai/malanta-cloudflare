import { test } from "node:test";
import assert from "node:assert/strict";
import { runLoad, MAX_RESTARTS } from "../src/load.js";
import { markerOf, MARKER_SIZE } from "../src/taxii.js";
import { MANIFEST_KEY } from "../src/index-store.js";

const ind = (d, n) => ({ type: "indicator", id: `indicator--${n}`, pattern: `[domain-name:value = '${d}']`, confidence: 95 });
const build = (names, seed) => names.map((d, k) => ind(d, `${seed}-${k}`));

// A fake TAXII collection served 2 objects per page with offset paging, which can be rebuilt mid-read.
function fakeFeed(first) {
  const feed = { objects: first, pagesServed: 0, onPage: null };
  feed.io = {
    fetchMarker: async () => markerOf(feed.objects.slice(0, MARKER_SIZE)),
    fetchPage: async (_key, { next }) => {
      const at = Number(next || 0);
      feed.pagesServed++;
      if (feed.onPage) feed.onPage(feed);
      return { objects: feed.objects.slice(at, at + 2), next: String(at + 2), more: at + 2 < feed.objects.length };
    },
  };
  return feed;
}
function fakeEnv() {
  const m = new Map();
  return { m, MALANTA_API_KEY: "k", VERDICTS: {
    get: async (k, o) => (m.has(k) ? (o?.type === "json" ? JSON.parse(m.get(k)) : m.get(k)) : null),
    put: async (k, v) => m.set(k, v), delete: async (k) => m.delete(k) } };
}
const fakeStep = (names) => ({ do: async (name, cfg, fn) => { names.push(name); return (fn || cfg)(); } });
const domains = (n) => Array.from({ length: n }, (_, k) => `d${k}.example`);

test("a read without a rebuild publishes the whole feed, no restarts", async () => {
  const feed = fakeFeed(build(domains(80), "a")), env = fakeEnv(), names = [];
  const m = await runLoad(fakeStep(names), env, { mode: "full" }, feed.io);
  assert.equal(m.block_count, 80); assert.equal(m.restarts, 0); assert.equal(m.partial, false);
  assert.equal(new Set(names).size, names.length); // step names are unique
});

test("a rebuild in the middle of the read restarts it, and the index is the new build's", async () => {
  const feed = fakeFeed(build(domains(80), "a")), env = fakeEnv(), names = [];
  const rebuilt = build([...domains(80)].reverse().concat("new.example"), "b"); // renumbered, one added
  feed.onPage = (f) => { if (f.pagesServed === 9) { f.objects = rebuilt; f.onPage = null; } };
  const m = await runLoad(fakeStep(names), env, { mode: "full" }, feed.io);
  assert.equal(m.restarts, 1);
  assert.equal(m.block_count, 81);
  assert.equal(JSON.parse(env.m.get(MANIFEST_KEY)).block_count, 81);
  assert.equal(new Set(names).size, names.length);
});

test("a rebuild during the last pages is caught by the final check", async () => {
  const feed = fakeFeed(build(domains(80), "a")), env = fakeEnv(), names = [];
  feed.onPage = (f) => { if (f.pagesServed === 40) { f.objects = build(domains(81), "b"); f.onPage = null; } };
  const m = await runLoad(fakeStep(names), env, { mode: "full" }, feed.io);
  assert.equal(m.restarts, 1); assert.equal(m.block_count, 81);
  assert.ok(names.some((n) => n.startsWith("marker-end-")));
});

test("a feed that keeps changing gives up after MAX_RESTARTS", async () => {
  const feed = fakeFeed(build(domains(80), "a")), env = fakeEnv();
  let gen = 0;
  feed.onPage = (f) => { f.objects = build(domains(80), `g${++gen}`); };
  await assert.rejects(runLoad(fakeStep([]), env, { mode: "full" }, feed.io), /changed during/);
  assert.equal(env.m.has(MANIFEST_KEY), false);
  assert.ok(MAX_RESTARTS === 3);
});
