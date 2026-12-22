import { test } from "node:test";
import assert from "node:assert/strict";
import { ackCookie } from "../src/ack.js";

test("the acknowledgment cookie is Secure over HTTPS only, so Continue also works on sites without HTTPS", () => {
  assert.equal(ackCookie("123.sig", true), "__malanta_ack=123.sig; Path=/; Max-Age=3600; Secure; HttpOnly; SameSite=Lax");
  assert.equal(ackCookie("123.sig", false), "__malanta_ack=123.sig; Path=/; Max-Age=3600; HttpOnly; SameSite=Lax");
});
