import { test } from "node:test";
import assert from "node:assert/strict";
import { forwarder, closedWhileForwarded, notStored } from "../src/forward.js";

test("recover passes the request on when nothing was passed on yet", async () => {
  const calls = [];
  const p = forwarder(async (r) => { calls.push(r); return new Response("site"); });
  const res = await p.recover("req");
  assert.equal(await res.text(), "site"); assert.deepEqual(calls, ["req"]); assert.equal(p.forwarded, true);
});

test("after a failed pass-on, recover answers 502 instead of sending the request again", async () => {
  const calls = [];
  const p = forwarder(async (r) => { calls.push(r); throw new Error("WebSocket closed before session completed (code 1006)"); });
  await assert.rejects(p.forward("post /form"));
  const res = await p.recover("post /form");
  assert.equal(res.status, 502);
  assert.equal(calls.length, 1); // sent once only
});

test("HEAD responses lose their body; other methods keep it", async () => {
  const { withoutBodyForHead } = await import("../src/forward.js");
  const head = withoutBodyForHead(new Request("https://a.example/", { method: "HEAD" }), new Response("page", { status: 403 }));
  assert.equal(head.status, 403); assert.equal(head.body, null);
  const get = withoutBodyForHead(new Request("https://a.example/"), new Response("page", { status: 403 }));
  assert.equal(await get.text(), "page");
});

test("a connection closed while the site had the request is recognized; other errors are not", () => {
  assert.equal(closedWhileForwarded(new Error("WebSocket closed before session completed (code 4499)")), true);
  assert.equal(closedWhileForwarded(new Error("WebSocket closed before session completed (code 1006)")), true);
  assert.equal(closedWhileForwarded(new Error("Worker exceeded memory limit.")), false);
  assert.equal(closedWhileForwarded(new Error("index manifest missing")), false);
});

test("a continued-to page is marked not to be stored; status, other headers and body are kept", async () => {
  const site = new Response("page", { status: 200, headers: { "cache-control": "public, max-age=86400",
    expires: "Wed, 21 Oct 2099 07:28:00 GMT", "content-type": "text/html", "set-cookie": "s=1" } });
  const r = notStored(site);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(r.headers.get("expires"), null);
  assert.equal(r.headers.get("content-type"), "text/html");
  assert.equal(r.headers.get("set-cookie"), "s=1");
  assert.equal(await r.text(), "page");
  const notModified = notStored(new Response(null, { status: 304, headers: { etag: "x" } }));
  assert.equal(notModified.status, 304); assert.equal(notModified.body, null);
  assert.equal(notModified.headers.get("cache-control"), "no-store");
});
