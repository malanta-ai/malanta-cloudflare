// The feed load run by the Workflow (workflow.js), kept free of Workflow imports so tests can drive it.
// It builds the Forward Worker's index straight from Malanta's TAXII server with the customer's Malanta API
// key (secret MALANTA_API_KEY). No Malanta backend in between.
//   mode "full":  read the whole collection, a few pages per step. The index is published as it grows
//                 (after FIRST_PUBLISH pages, then every PUBLISH_EVERY pages) and once more at the end.
//   mode "delta": read what changed since the stored watermark and merge it into the current index.
//   maxPages N:   test run; stop after about N pages and write nothing.
// Rebuilds: Malanta's feed rebuild renumbers offset paging, so a read must not span one. The load records
// a marker of the feed's build (fetchMarker) when it starts and checks it before every step and once at
// the end; if it changed, the pages read so far are dropped and the read starts over (at most
// MAX_RESTARTS times). Nothing depends on when the rebuild happens.
// A partial index never replaces a complete Malanta index or a bigger partial one, so a weekly reload
// leaves the old index enforcing until the new one is complete.
// Each published version gets its own keys and the manifest switches last (see index-store.js).
import { fetchPage, fetchMarker, pageEntries, sortedUnique, mergeSorted, toBase64, fromBase64,
         concatSortedUnique, partialMayReplace } from "./taxii.js";
import { MANIFEST_KEY, indexKeys } from "./index-store.js";

export const PAGES_PER_STEP = 6;    // ~5 s per page today, so ~30 s of wall time per step
export const FIRST_PUBLISH = 60;    // first partial index after ~5 minutes
export const PUBLISH_EVERY = 300;   // then about every 25 minutes
export const MAX_RESTARTS = 3;
const RETRY = { retries: { limit: 5, delay: "30 seconds", backoff: "exponential" }, timeout: "10 minutes" };
const PUBLISH_RETRY = { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" }, timeout: "5 minutes" };

// step: the Workflow step API (step.do). io: TAXII access, replaceable in tests.
export async function runLoad(step, env, payload, io = { fetchPage, fetchMarker }) {
  const mode = payload?.mode || "delta";
  const maxPages = Number(payload?.maxPages) || 0;
  const key = env.MALANTA_API_KEY;
  const started = await step.do("start", async () => new Date().toISOString());
  const nowIso = started.slice(0, 19);
  let addedAfter = null;
  if (mode === "delta") {
    addedAfter = await step.do("watermark", async () => {
      const w = await env.VERDICTS.get("v1:idx:watermark");
      if (!w) throw new Error("no watermark: run a full load first");
      // One hour of overlap: merging is idempotent.
      return new Date(Date.parse(w) - 3600_000).toISOString();
    });
  }

  let marker = await step.do("marker", RETRY, () => io.fetchMarker(key));
  let restarts = 0, i = 0, published = 0;
  let chunks, next, more, read, publishAt;
  const reset = () => { chunks = []; next = null; more = true; read = 0; publishAt = FIRST_PUBLISH; };
  const restart = (m) => {
    if (++restarts > MAX_RESTARTS) throw new Error(`the feed changed during ${restarts} reads in a row; giving up`);
    marker = m;
    reset();
  };
  reset();

  for (;;) {
    if (more && !(maxPages && read >= maxPages)) {
      // Each step returns its entries as compact base64 fingerprint lists, or { rebuilt } with the new marker.
      const r = await step.do(`pages-${i++}`, RETRY, async () => {
        const now = await io.fetchMarker(key);
        if (now !== marker) return { rebuilt: true, marker: now };
        const acc = { block: [], warn: [], withdrawn: [] };
        let cursor = next, again = true, pages = 0;
        while (again && pages < PAGES_PER_STEP) {
          const page = await io.fetchPage(key, { next: cursor, addedAfter });
          const e = await pageEntries(page.objects, nowIso);
          acc.block.push(...e.block); acc.warn.push(...e.warn); acc.withdrawn.push(...e.withdrawn);
          cursor = page.next; again = page.more; pages++;
        }
        return { next: cursor, more: again, pages,
                 block: toBase64(sortedUnique(acc.block)), warn: toBase64(sortedUnique(acc.warn)),
                 // a full load ignores withdrawn names, so don't keep them in Workflow state
                 withdrawn: mode === "full" ? "" : toBase64(sortedUnique(acc.withdrawn)) };
      });
      if (r.rebuilt) { restart(r.marker); continue; }
      chunks.push(r);
      next = r.next; more = r.more; read += r.pages;
      if (mode === "full" && !maxPages && more && read >= publishAt) {
        await step.do(`publish-${published++}`, PUBLISH_RETRY,
                      () => publish(env, chunks, { mode, started, read, restarts, final: false }));
        publishAt = read + PUBLISH_EVERY;
      }
      continue;
    }
    // The read is done; check that the feed was not rebuilt during its last pages.
    const end = await step.do(`marker-end-${i++}`, RETRY, () => io.fetchMarker(key));
    if (end !== marker) { restart(end); continue; }
    break;
  }

  return await step.do("write-index", PUBLISH_RETRY,
                       () => publish(env, chunks, { mode, started, read, restarts, final: true, dryRun: Boolean(maxPages) }));
}

async function publish(env, chunks, { mode, started, read, restarts, final, dryRun = false }) {
  const kv = env.VERDICTS;
  const cur = await kv.get(MANIFEST_KEY, { type: "json" });
  const cat = (key) => concatSortedUnique(chunks.map((c) => fromBase64(c[key])));
  let block = cat("block"), warn = cat("warn");
  const withdrawn = cat("withdrawn");
  const none = new BigUint64Array(0);
  if (mode === "delta" && !dryRun) {
    const k = indexKeys(cur);
    const oldBlock = new BigUint64Array(await kv.get(k.block, { type: "arrayBuffer" }));
    const oldWarn = new BigUint64Array(await kv.get(k.warn, { type: "arrayBuffer" }));
    // Same rules as a full load: an active entry beats a withdrawn one, and block beats warn.
    block = mergeSorted(oldBlock, block, mergeSorted(concatSortedUnique([withdrawn, warn]), none, block));
    warn = mergeSorted(oldWarn, warn, mergeSorted(mergeSorted(withdrawn, none, warn), block, none));
  } else {
    warn = mergeSorted(warn, none, block); // a name in both tiers stays block
  }
  const base = { format: "v1-fp64-le-sorted", source: "malanta-taxii", mode, pages: read, restarts, partial: !final,
                 block_count: block.length, warn_count: warn.length };
  if (dryRun) return { ...base, dry_run: true, withdrawn_count: withdrawn.length };
  if (!final && !partialMayReplace(cur, block.length + warn.length)) {
    return { ...base, skipped: "the current index is complete or bigger" };
  }

  const version = Date.now();
  const keys = { block_key: `v1:idx:block:${version}`, warn_key: `v1:idx:warn:${version}`, urls_key: null };
  await kv.put(keys.block_key, block.buffer);
  await kv.put(keys.warn_key, warn.buffer);
  const manifest = { ...base, version, built_at: new Date().toISOString(), ...keys,
                     previous: cur?.block_key ? { block_key: cur.block_key, warn_key: cur.warn_key } : null };
  await kv.put(MANIFEST_KEY, JSON.stringify(manifest));
  if (final) await kv.put("v1:idx:watermark", started);
  // Keep the version just replaced for Worker copies and locations still seeing the old manifest;
  // delete the one before it.
  if (cur?.previous) await Promise.all([kv.delete(cur.previous.block_key), kv.delete(cur.previous.warn_key)]);
  return manifest;
}
