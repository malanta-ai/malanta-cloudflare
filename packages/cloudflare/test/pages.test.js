import { test } from "node:test";
import assert from "node:assert/strict";
import { renderPage, renderStatus, contactHref } from "../src/pages.js";

const assets = { logoSvg: "<svg></svg>", fonts: { sans400: "AA", sans700: "AA", display700: "AA" } };

test("pages escape the host and reference, and name the product", () => {
  const html = renderPage("block", { host: "<x>.com", ref: "F-1\"", time: "t" }, assets);
  assert.ok(!html.includes("<x>.com") && html.includes("&lt;x&gt;.com"));
  assert.ok(html.includes("F-1&quot;"));
  assert.ok(html.includes("Malanta Pre-Attack Intelligence &amp; Prevention"));
  assert.ok(html.includes("Your organization blocks it"));
});

test("contact links: mailto gets a subject, https as is, anything else dropped", () => {
  assert.equal(contactHref("mailto:sec@a.example", "x.com", "F-1"), "mailto:sec@a.example?subject=Blocked%20site%20x.com%20(F-1)");
  assert.equal(contactHref("https://help.a.example/ticket", "x.com", "F-1"), "https://help.a.example/ticket");
  assert.equal(contactHref("javascript:alert(1)", "x.com", "F-1"), null);
  assert.equal(contactHref("", "x.com", "F-1"), null);
});

test("the warn page carries the signed continue link", () => {
  const html = renderPage("warn", { host: "a.com", ref: "F-2", time: "t", continueLink: "/__malanta/continue?to=%2F&t=x" }, assets);
  assert.ok(html.includes('href="/__malanta/continue?to=%2F&amp;t=x"'));
});

test("self-test pages say nothing was really blocked; the status page lists problems", () => {
  const t = renderPage("block", { host: "example.com", ref: "TEST", time: "t", test: { mode: "report-only" } }, assets);
  assert.ok(t.includes("self-test page, not a real block") && t.includes("<b>report-only</b>"));
  const st = renderStatus({ mode: "enforce", worker_version: "v1", index: { version: 1, built_at: "2026-11-30 21:00:00", age_hours: 3,
    partial: false, pages: 3100, block: 1272162, warn: 1293585 }, load: null, copy: null,
    problems: [{ kind: "index_stale", message: "The Malanta index is 50 hours old (limit 48)." }], webhook: false, checked_at: "x" }, assets);
  assert.ok(st.includes("Needs attention") && st.includes("50 hours old") && st.includes("1,272,162 block"));
  assert.ok(st.includes('class="status bad"'));
});
