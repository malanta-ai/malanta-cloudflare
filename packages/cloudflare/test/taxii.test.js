import { test } from "node:test";
import assert from "node:assert/strict";
import { parseIndicator, pageEntries, sortedUnique, mergeSorted, toBase64, fromBase64, concatSortedUnique,
         partialMayReplace } from "../src/taxii.js";
import { fingerprint } from "../src/index-store.js";

const ind = (domain, confidence, valid_until) => ({ type: "indicator", pattern: `[domain-name:value = '${domain}']`, confidence, valid_until });
const NOW = "2026-11-30T15:00:00";

test("parseIndicator: tier by confidence, active by valid_until", () => {
  assert.deepEqual(parseIndicator(ind("Evil.COM", 95), NOW), { domain: "evil.com", tier: "block", active: true });
  assert.deepEqual(parseIndicator(ind("odd.net", 80, "2027-01-01T00:00:00Z"), NOW), { domain: "odd.net", tier: "warn", active: true });
  assert.equal(parseIndicator(ind("old.org", 99, "2017-09-26T00:00:00Z"), NOW).active, false);
  assert.equal(parseIndicator({ type: "relationship" }, NOW), null);
  assert.equal(parseIndicator({ type: "indicator", pattern: "[ipv4-addr:value = '1.2.3.4']" }, NOW), null);
});

test("no public-suffix filter: suffix names are indexed as the feed sends them", () => {
  assert.deepEqual(parseIndicator(ind("github.io", 100), NOW), { domain: "github.io", tier: "block", active: true });
});

test("pageEntries splits active block/warn and withdrawn", async () => {
  const e = await pageEntries([ind("a.com", 95), ind("b.com", 75), ind("c.com", 95, "2020-01-01T00:00:00Z")], NOW);
  assert.equal(e.block.length, 1); assert.equal(e.warn.length, 1); assert.equal(e.withdrawn.length, 1);
  assert.equal(e.block[0], await fingerprint("a.com"));
});

test("mergeSorted adds, removes and keeps order", () => {
  const base = sortedUnique([5n, 1n, 9n, 3n]);
  const out = mergeSorted(base, sortedUnique([4n, 9n]), sortedUnique([3n]));
  assert.deepEqual(Array.from(out), [1n, 4n, 5n, 9n]);
});

test("base64 round trip of fingerprint lists", () => {
  const a = sortedUnique([2n ** 63n, 7n, 123456789n]);
  assert.deepEqual(Array.from(fromBase64(toBase64(a))), Array.from(a));
});

test("concatSortedUnique joins typed chunks, sorted and unique", () => {
  const out = concatSortedUnique([BigUint64Array.from([5n, 1n]), BigUint64Array.from([3n, 5n]), new BigUint64Array(0)]);
  assert.deepEqual(Array.from(out), [1n, 3n, 5n]);
});

test("a partial index never replaces a complete or bigger Malanta index", () => {
  const m = (partial, n) => ({ source: "malanta-taxii", partial, block_count: n, warn_count: 0 });
  assert.equal(partialMayReplace(null, 10), true);
  assert.equal(partialMayReplace({ version: 1, block_count: 99, warn_count: 99 }, 10), true); // not Malanta's
  assert.equal(partialMayReplace(m(false, 5), 10), false);
  assert.equal(partialMayReplace(m(true, 50), 10), false);
  assert.equal(partialMayReplace(m(true, 5), 10), true);
});

test("fetchPage puts the server's own error text in the error", async () => {
  const { fetchPage } = await import("../src/taxii.js");
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 400, text: async () => '{"title":"Bad request",\n "description":"something"}' });
  try {
    await assert.rejects(fetchPage("k"), (err) => err.status === 400 && /^TAXII HTTP 400: \{"title":"Bad request", "description":"something"\}$/.test(err.message));
  } finally { globalThis.fetch = realFetch; }
});
