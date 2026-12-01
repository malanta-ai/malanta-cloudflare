import { test } from "node:test";
import assert from "node:assert/strict";
import { workerNameFrom, setupFromBuild } from "../src/build.js";

test("workerNameFrom reads wrangler.jsonc with comments, URLs in strings and trailing commas", () => {
  const jsonc = `{
    // a comment with a URL https://example.com/x
    "name": "acme-malanta", /* block */
    "main": "src/index.js",
    "vars": { "SUPPORT_CONTACT": "https://help.example.com/a//b" },
  }`;
  assert.equal(workerNameFrom(jsonc), "acme-malanta");
  assert.equal(workerNameFrom("not json"), "malanta-inline");
});

test("setupFromBuild: no MALANTA_SETUP_TOKEN means no setup and no API calls", async () => {
  const lines = [];
  const r = await setupFromBuild({ env: { CLOUDFLARE_API_TOKEN: "build-tok", CLOUDFLARE_ACCOUNT_ID: "acc" }, worker: "w", log: (l) => lines.push(l) });
  assert.equal(r.skipped, "no token");
  assert.ok(lines[0].includes("Nothing to do if the allow list and the policy exist"));
});

test("setupFromBuild: a token without Zero Trust rights skips setup without failing", async () => {
  const lines = [];
  const api = async (_m, path) => {
    if (path.endsWith("/gateway/configuration")) throw new Error("HTTP 403 Authentication error");
    return [];
  };
  const r = await setupFromBuild({ env: { CLOUDFLARE_ACCOUNT_ID: "acc" }, api, worker: "malanta-inline", log: (l) => lines.push(l) });
  assert.equal(r.skipped, "no Zero Trust permission");
  assert.ok(lines.some((l) => l.includes("needs Zero Trust: Edit")) && lines.some((l) => l.includes("Settings > Build")));
});

test("setupFromBuild: with Zero Trust rights it creates the list and a disabled policy; MALANTA_ENABLE_POLICY enables it", async () => {
  for (const [enableVar, expected] of [[undefined, false], ["true", true]]) {
    const writes = [];
    const api = async (method, path, body) => {
      if (method !== "GET") { writes.push({ method, path, body }); return { id: "1111-2222", ...body }; }
      if (path.endsWith("/workers/scripts")) return [{ id: "malanta-inline", tag: "t1" }];
      if (path.endsWith("/gateway/configuration")) return { settings: { tls_decrypt: { enabled: true } } };
      if (path.endsWith("/gateway/certificates")) return [{ in_use: true }];
      if (path.endsWith("/devices")) return [{ id: "d" }];
      return [];
    };
    const r = await setupFromBuild({ env: { CLOUDFLARE_ACCOUNT_ID: "acc", MALANTA_ENABLE_POLICY: enableVar }, api, worker: "malanta-inline", log: () => {} });
    assert.equal(r.ok, true);
    assert.equal(writes.length, 2);
    assert.equal(writes[1].body.enabled, expected);
  }
});

test("setupFromBuild: an API failure is reported, not thrown", async () => {
  const lines = [];
  const r = await setupFromBuild({ env: { CLOUDFLARE_ACCOUNT_ID: "acc" }, api: async (_m, path) => {
    if (path.endsWith("/gateway/configuration")) return {};
    throw new Error("HTTP 500 boom");
  }, worker: "w", log: (l) => lines.push(l) });
  assert.match(r.error, /boom/);
  assert.ok(lines.some((l) => l.includes("setup did not finish")));
});

test("setupFromBuild prefers MALANTA_SETUP_TOKEN over the build's own token", async () => {
  const lines = [];
  // No api injected: the token choice decides; neither is real, so stop at the first call.
  const realFetch = globalThis.fetch; const seen = [];
  globalThis.fetch = async (url, init) => { seen.push(init.headers.authorization); return { ok: false, status: 403, statusText: "Forbidden", json: async () => ({ success: false, errors: [] }) }; };
  try {
    await setupFromBuild({ env: { MALANTA_SETUP_TOKEN: "setup-tok", CLOUDFLARE_API_TOKEN: "build-tok", CLOUDFLARE_ACCOUNT_ID: "acc" }, worker: "w", log: (l) => lines.push(l) });
  } finally { globalThis.fetch = realFetch; }
  assert.equal(seen[0], "Bearer setup-tok");
  assert.ok(lines.some((l) => l.includes("MALANTA_SETUP_TOKEN can't manage Zero Trust")));
});
