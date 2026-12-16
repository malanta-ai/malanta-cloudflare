import { test } from "node:test";
import assert from "node:assert/strict";
import { forwarder, closedWhileForwarded } from "../src/forward.js";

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
