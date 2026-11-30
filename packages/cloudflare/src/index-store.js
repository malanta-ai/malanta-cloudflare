// In-memory fingerprint index of Malanta's feed, loaded from KV by each Worker copy.
// KV holds "v1:idx:manifest" (JSON) and the values it names: block and warn lists (sorted little-endian
// uint64 fingerprints) and an optional URL list (lines "<host/path>\t<tier>\t<ref>"). The loader writes
// each version under its own keys and switches the manifest last, so a reader never mixes versions.
// fingerprint(name) = first 8 bytes of SHA-256(name), read big-endian (same convention as bucketOf).
// Each Worker copy (isolate) loads the index once; concurrent requests share that one load. Afterwards
// it checks the manifest every few minutes and swaps in a newer version in the background.
import { candidateNames } from "./names.js";

export const MANIFEST_KEY = "v1:idx:manifest";
const REFRESH_MS = 300_000;

let state = null;
let loading = null;
let checking = null;
let lastCheck = 0;

export function indexState() {
  return state;
}

// The keys of one index version. A manifest written before versioned keys uses the fixed ones;
// urls_key null means the index has no URL entries.
export function indexKeys(manifest) {
  return {
    block: manifest.block_key || "v1:idx:block",
    warn: manifest.warn_key || "v1:idx:warn",
    urls: "urls_key" in manifest ? manifest.urls_key : "v1:idx:urls",
  };
}

async function readIndex(env, manifest, started) {
  const k = indexKeys(manifest);
  const cacheTtl = manifest.block_key ? 3600 : 300; // versioned values never change
  const [block, warn, urls] = await Promise.all([
    env.VERDICTS.get(k.block, { type: "arrayBuffer", cacheTtl }),
    env.VERDICTS.get(k.warn, { type: "arrayBuffer", cacheTtl }),
    k.urls ? env.VERDICTS.get(k.urls, { type: "text", cacheTtl }) : null,
  ]);
  if (!block || !warn) throw new Error("index values missing");
  if (block.byteLength !== manifest.block_count * 8 || warn.byteLength !== manifest.warn_count * 8) {
    throw new Error("index size does not match the manifest");
  }
  return {
    block: new BigUint64Array(block),
    warn: new BigUint64Array(warn),
    urls: parseUrls(urls),
    version: manifest.version,
    partial: Boolean(manifest.partial),
    loadMs: Date.now() - started,
    bytes: block.byteLength + warn.byteLength,
  };
}

export function loadIndex(env, log) {
  if (state) return Promise.resolve(state);
  if (!loading) {
    const started = Date.now();
    loading = (async () => {
      const manifest = await env.VERDICTS.get(MANIFEST_KEY, { type: "json", cacheTtl: 60 });
      if (!manifest) throw new Error("index manifest missing");
      state = await readIndex(env, manifest, started);
      lastCheck = Date.now();
      log({ event: "index_loaded", ms: state.loadMs, bytes: state.bytes, block: manifest.block_count,
            warn: manifest.warn_count, index_version: state.version, partial: state.partial });
      return state;
    })().catch((err) => {
      loading = null; // let a later request retry
      throw err;
    });
  }
  return loading;
}

// Called by requests once an index is loaded. At most every refreshMs it re-reads the manifest; if that
// names a newer version, it loads it and swaps it in. Requests keep using the current index meanwhile.
// Returns the background promise (for waitUntil), or null when no check is due.
export function refreshIndex(env, log, refreshMs = REFRESH_MS) {
  if (!state || checking || Date.now() - lastCheck < refreshMs) return null;
  lastCheck = Date.now();
  const started = Date.now();
  checking = (async () => {
    const manifest = await env.VERDICTS.get(MANIFEST_KEY, { type: "json", cacheTtl: 60 });
    if (!manifest || !(manifest.version > state.version)) return;
    const from = state.version;
    state = await readIndex(env, manifest, started);
    log({ event: "index_swapped", from, index_version: state.version, ms: state.loadMs,
          block: manifest.block_count, warn: manifest.warn_count, partial: state.partial });
  })().catch((err) => log({ event: "error", stage: "index_refresh", error: String(err) }))
    .finally(() => { checking = null; });
  return checking;
}

export async function fingerprint(name) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(name));
  return new DataView(digest).getBigUint64(0, false);
}

export function contains(sorted, value) {
  let lo = 0, hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = sorted[mid];
    if (v === value) return true;
    if (v < value) lo = mid + 1; else hi = mid - 1;
  }
  return false;
}

// Names match as "the name and its subdomains" (kind d), because the walk checks the host and every
// parent domain. URL entries match a path prefix on their host. Block beats warn.
export async function decideIndex(st, host, path) {
  let best = null;
  for (const name of candidateNames(host)) {
    const f = await fingerprint(name);
    const tier = contains(st.block, f) ? "block" : contains(st.warn, f) ? "warn" : null;
    if (tier && (!best || (tier === "block" && best.tier === "warn"))) {
      best = { value: name, kind: "d", tier, ref: `F-${f.toString(16).padStart(16, "0").slice(0, 10)}` };
    }
  }
  const target = `${host}${path}`;
  for (const e of st.urls.get(host) || []) {
    const hit = target === e.value || target.startsWith(e.value.endsWith("/") ? e.value : `${e.value}/`);
    if (hit && (!best || (e.tier === "block" && best.tier === "warn"))) best = e;
  }
  return best;
}

function parseUrls(text) {
  const byHost = new Map();
  for (const line of (text || "").split("\n")) {
    if (!line) continue;
    const [value, tier, ref] = line.split("\t");
    const host = value.split("/")[0];
    if (!byHost.has(host)) byHost.set(host, []);
    byHost.get(host).push({ value, kind: "u", tier, ref });
  }
  return byHost;
}
