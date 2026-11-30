import { test } from "node:test";
import assert from "node:assert/strict";
import { fingerprint, contains, decideIndex } from "../src/index-store.js";

async function sorted(names) {
  const fps = await Promise.all(names.map(fingerprint));
  return BigUint64Array.from(fps.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
}

test("fingerprint is the first 8 bytes of SHA-256, big-endian", async () => {
  // SHA-256("example.com") starts with a379a6f6eeafb9a5
  assert.equal((await fingerprint("example.com")).toString(16), "a379a6f6eeafb9a5");
});

test("contains finds members and rejects others", async () => {
  const s = await sorted(["a.com", "b.com", "c.com", "example.com"]);
  assert.equal(contains(s, await fingerprint("example.com")), true);
  assert.equal(contains(s, await fingerprint("example.org")), false);
});

test("decideIndex: names cover subdomains, block beats warn, URL prefixes on their host", async () => {
  const st = {
    block: await sorted(["example.com"]),
    warn: await sorted(["example.net", "www.example.com"]),
    urls: new Map([["site.org", [{ value: "site.org/bad", kind: "u", tier: "block", ref: "M-U" }]]]),
  };
  assert.equal((await decideIndex(st, "www.example.com", "/")).tier, "block");
  assert.equal((await decideIndex(st, "a.example.net", "/")).tier, "warn");
  assert.equal((await decideIndex(st, "site.org", "/bad/x")).ref, "M-U");
  assert.equal(await decideIndex(st, "site.org", "/badge"), null);
  assert.equal(await decideIndex(st, "example.org", "/"), null);
});
