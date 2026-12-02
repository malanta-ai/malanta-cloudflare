// Reading Malanta's TAXII server and turning indicators into index entries. Rules: domain indicators
// only; active = no valid_until or one in the future; tier = block when confidence >= BLOCK_MIN, else warn.
import { fingerprint } from "./index-store.js";

export const TAXII_OBJECTS =
  "https://app.malanta.ai/feeds/taxii2/default/collections/pre-attack-indicators/objects";
export const BLOCK_MIN = 90;
export const MARKER_SIZE = 50;
const PREFIX = "[domain-name:value = '";

export async function fetchPage(apiKey, { next = null, addedAfter = null, limit = 2000 } = {}) {
  const q = new URLSearchParams({ limit: String(limit), "match[type]": "indicator" });
  if (next) q.set("next", next);
  if (addedAfter) q.set("added_after", addedAfter);
  const res = await fetch(`${TAXII_OBJECTS}?${q}`, {
    headers: { "x-api-key": apiKey, accept: "application/taxii+json;version=2.1",
               "user-agent": "malanta-cloudflare-worker/0.1" },
  });
  if (!res.ok) {
    // The server's own words, shortened, so an unexpected answer can be diagnosed from the Workflow's error.
    const text = (await res.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 200);
    throw Object.assign(new Error(`TAXII HTTP ${res.status}${text ? `: ${text}` : ""}`), { status: res.status });
  }
  const env = await res.json();
  return { objects: env.objects || [], next: env.next || null, more: Boolean(env.more && env.next) };
}

// A marker for the feed's current build: a hash of the first MARKER_SIZE object IDs. Malanta's rebuild
// renumbers offset paging, so a marker that changes during a read means the read crossed a rebuild.
// Nothing here depends on when the rebuild happens.
export async function fetchMarker(apiKey) {
  return markerOf((await fetchPage(apiKey, { limit: MARKER_SIZE })).objects);
}

export async function markerOf(objects) {
  const ids = objects.map((o) => o.id).join("\n");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ids)));
  return Array.from(digest.subarray(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

// One indicator -> { domain, tier, active } or null (not a domain indicator).
export function parseIndicator(o, nowIso) {
  if (o.type !== "indicator") return null;
  const p = o.pattern || "";
  if (!p.startsWith(PREFIX)) return null;
  const domain = p.slice(PREFIX.length).replace(/'\]\s*$/, "").trim().toLowerCase();
  if (!domain) return null;
  const active = !o.valid_until || o.valid_until > nowIso;
  const tier = Number(o.confidence) >= BLOCK_MIN ? "block" : "warn";
  return { domain, tier, active };
}

// Page objects -> fingerprints of active entries by tier, plus fingerprints withdrawn in this page.
export async function pageEntries(objects, nowIso) {
  const out = { block: [], warn: [], withdrawn: [] };
  for (const o of objects) {
    const e = parseIndicator(o, nowIso);
    if (!e) continue;
    const f = await fingerprint(e.domain);
    if (!e.active) out.withdrawn.push(f);
    else out[e.tier].push(f);
  }
  return out;
}

export function sortedUnique(values) {
  const a = (values instanceof BigUint64Array ? values.slice() : BigUint64Array.from(values)).sort();
  let n = 0;
  for (let i = 0; i < a.length; i++) if (i === 0 || a[i] !== a[i - 1]) a[n++] = a[i];
  return a.slice(0, n);
}

// Apply a delta to a sorted list: drop `remove`, add `add`. All inputs sorted and unique.
export function mergeSorted(base, add, remove) {
  const out = new BigUint64Array(base.length + add.length);
  let i = 0, j = 0, k = 0, n = 0;
  const removed = (v) => {
    while (k < remove.length && remove[k] < v) k++;
    return k < remove.length && remove[k] === v;
  };
  while (i < base.length || j < add.length) {
    let v;
    if (j >= add.length || (i < base.length && base[i] < add[j])) v = base[i++];
    else if (i >= base.length || add[j] < base[i]) v = add[j++];
    else { v = base[i++]; j++; }
    if (!removed(v)) out[n++] = v;
  }
  return out.slice(0, n);
}

export function toBase64(u64) {
  const bytes = new Uint8Array(u64.buffer, u64.byteOffset, u64.byteLength);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(b64) {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return new BigUint64Array(bytes.buffer);
}

// Concatenate typed-array chunks into one array, then sort and dedupe in place (no per-value JS objects).
export function concatSortedUnique(chunks) {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const all = new BigUint64Array(total);
  let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.length; }
  all.sort();
  let n = 0;
  for (let i = 0; i < all.length; i++) if (i === 0 || all[i] !== all[i - 1]) all[n++] = all[i];
  return all.slice(0, n);
}

// A partial index may replace the current one only if there is none, it isn't a Malanta TAXII index,
// or it is a smaller partial one. A complete index is replaced only by another complete one.
export function partialMayReplace(cur, entries) {
  if (!cur || cur.source !== "malanta-taxii") return true;
  return Boolean(cur.partial) && cur.block_count + cur.warn_count < entries;
}
