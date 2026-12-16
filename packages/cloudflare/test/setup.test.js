import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, policyTraffic, POLICY_NAME, POLICY_DESCRIPTION, LIST_NAME } from "../src/setup.js";

// A fake Cloudflare API holding one account's state; records writes.
function fakeApi({ tls = true, worker = true, lists = [], rules = [] } = {}) {
  const writes = [];
  const state = { lists: [...lists], rules: [...rules] };
  const api = async (method, path, body) => {
    if (method !== "GET") writes.push({ method, path, body });
    if (path.endsWith("/workers/scripts")) return worker ? [{ id: "malanta-inline", tag: "abc123" }] : [];
    if (path.endsWith("/gateway/configuration")) return { settings: { tls_decrypt: { enabled: tls } } };
    if (path.endsWith("/gateway/certificates")) return [{ in_use: true }];
    if (path.endsWith("/devices")) return [{ id: "d1" }];
    if (path.endsWith("/gateway/lists") && method === "GET") return state.lists;
    if (path.endsWith("/gateway/lists") && method === "POST") { const l = { id: "1111-2222", ...body }; state.lists.push(l); return l; }
    if (path.endsWith("/gateway/rules") && method === "GET") return state.rules;
    if (method === "POST" || method === "PUT") return body;
    throw new Error(`unexpected ${method} ${path}`);
  };
  return { api, writes };
}

test("a dry run changes nothing and says what it would create", async () => {
  const { api, writes } = fakeApi();
  const r = await setup({ api, account: "acc" });
  assert.equal(r.ok, true); assert.equal(writes.length, 0);
  assert.ok(r.lines.some((l) => l.includes(`would create "${LIST_NAME}"`)));
  assert.ok(r.lines.some((l) => l.includes(`would create "${POLICY_NAME}" (disabled`)));
});

test("apply on a fresh account creates the list, then a disabled Forward policy after other HTTP policies", async () => {
  const { api, writes } = fakeApi({ rules: [{ name: "Do Not Inspect", filters: ["http"], precedence: 0 }, { name: "Block x", filters: ["http"], precedence: 4000 }] });
  await setup({ api, account: "acc", apply: true });
  assert.equal(writes[0].path, "/accounts/acc/gateway/lists");
  const rule = writes[1].body;
  assert.equal(rule.action, "forward"); assert.equal(rule.enabled, false); assert.equal(rule.precedence, 5000);
  assert.equal(rule.traffic, 'http.request.host matches ".*" and not any(http.request.domains[*] in $11112222)' +
                             ' and not any(app.ids[*] in {1199 1339 1340 1937 2430 2465 2494 2559 3096})');
  assert.deepEqual(rule.rule_settings, { forward: { worker_id: "abc123" } });
});

test("a second run finds everything up to date, even after Cloudflare rewrote the expression", async () => {
  const list = { id: "1111-2222", name: LIST_NAME, count: 3 };
  const rule = { id: "r1", name: POLICY_NAME, description: POLICY_DESCRIPTION, action: "forward", filters: ["http"], enabled: true,
                 precedence: 5000, rule_settings: { forward: { worker_id: "abc123" } },
                 traffic: 'http.request.host matches ".*" and not(any(http.request.domains[*] in $11112222))' +
                          ' and not(any(app.ids[*] in {1199 1339 1340 1937 2430 2465 2494 2559 3096}))' };
  const { api, writes } = fakeApi({ lists: [list], rules: [rule] });
  const r = await setup({ api, account: "acc", apply: true });
  assert.equal(writes.length, 0);
  assert.ok(r.lines.some((l) => l.includes("is up to date (enabled, precedence 5000)")));
});

test("TLS decryption off or no Worker stops before any change", async () => {
  for (const opts of [{ tls: false }, { worker: false }]) {
    const { api, writes } = fakeApi(opts);
    const r = await setup({ api, account: "acc", apply: true });
    assert.equal(r.ok, false); assert.equal(writes.length, 0);
  }
  assert.equal(policyTraffic("a-b"), 'http.request.host matches ".*" and not any(http.request.domains[*] in $ab)' +
                                     ' and not any(app.ids[*] in {1199 1339 1340 1937 2430 2465 2494 2559 3096})');
});

test("setup warns about an earlier Forward policy and notes Do Not Inspect policies", async () => {
  const { api } = fakeApi({ rules: [
    { name: "Do Not Inspect", filters: ["http"], action: "off", enabled: true, precedence: 0 },
    { name: "Vendor X forward", filters: ["http"], action: "forward", enabled: true, precedence: 100 },
  ] });
  const r = await setup({ api, account: "acc" });
  assert.ok(r.lines.some((l) => l.includes("warn") && l.includes('"Vendor X forward" comes first')));
  assert.ok(r.lines.some((l) => l.includes('Do Not Inspect policies ("Do Not Inspect")')));
});

test("an existing policy without the AI-assistant exclusion is updated, keeping its users and devices", async () => {
  const list = { id: "1111-2222", name: LIST_NAME, count: 0 };
  const rule = { id: "r1", name: POLICY_NAME, description: POLICY_DESCRIPTION, action: "forward", filters: ["http"], enabled: true,
                 precedence: 5000, rule_settings: { forward: { worker_id: "abc123" } }, identity: 'identity.email in {"a@x.example"}',
                 traffic: 'http.request.host matches ".*" and not(any(http.request.domains[*] in $11112222))' };
  const { api, writes } = fakeApi({ lists: [list], rules: [rule] });
  const r = await setup({ api, account: "acc", apply: true });
  assert.ok(r.lines.some((l) => l.includes(`update "${POLICY_NAME}": traffic`)));
  assert.equal(writes.length, 1);
  assert.match(writes[0].body.traffic, /not any\(app\.ids\[\*\] in \{1199 .* 3096\}\)$/);
  assert.equal(writes[0].body.identity, 'identity.email in {"a@x.example"}');
  assert.equal(writes[0].body.enabled, true);
});
