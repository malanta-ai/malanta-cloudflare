import { test } from "node:test";
import assert from "node:assert/strict";
import { loadIndex, refreshIndex, indexState, MANIFEST_KEY } from "../src/index-store.js";

// A fake KV namespace: values are kept as given; gets return ArrayBuffer, JSON or text by type.
function fakeKv() {
  const m = new Map();
  return {
    m,
    async get(key, opts = {}) {
      if (!m.has(key)) return null;
      const v = m.get(key);
      if (opts.type === "json") return JSON.parse(v);
      return v;
    },
  };
}
const list = (...v) => BigUint64Array.from(v).buffer;

test("versioned keys load, and a newer manifest is swapped in by refresh", async () => {
  const kv = fakeKv(), logs = [];
  const log = (e) => logs.push(e);
  kv.m.set(MANIFEST_KEY, JSON.stringify({ version: 1, block_count: 1, warn_count: 1, block_key: "b1", warn_key: "w1", urls_key: null }));
  kv.m.set("b1", list(1n)); kv.m.set("w1", list(2n));
  const env = { VERDICTS: kv };
  const st = await loadIndex(env, log);
  assert.equal(st.version, 1);
  assert.deepEqual(Array.from(st.block), [1n]);

  assert.equal(refreshIndex(env, log, 60_000), null); // not due yet
  kv.m.set("b2", list(1n, 3n)); kv.m.set("w2", list(2n));
  kv.m.set(MANIFEST_KEY, JSON.stringify({ version: 2, partial: true, block_count: 2, warn_count: 1, block_key: "b2", warn_key: "w2", urls_key: null }));
  await refreshIndex(env, log, 0);
  assert.equal(indexState().version, 2);
  assert.equal(indexState().partial, true);
  assert.deepEqual(Array.from(indexState().block), [1n, 3n]);
  assert.ok(logs.some((e) => e.event === "index_swapped" && e.from === 1));

  // An older or equal manifest is ignored; a broken newer one keeps the current index.
  kv.m.set(MANIFEST_KEY, JSON.stringify({ version: 3, block_count: 9, warn_count: 1, block_key: "b2", warn_key: "w2", urls_key: null }));
  await refreshIndex(env, log, 0);
  assert.equal(indexState().version, 2);
  assert.ok(logs.some((e) => e.stage === "index_refresh"));
});
