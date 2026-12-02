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
// TAXII errors: each step retries for about an hour (RETRY), so an outage of tens of minutes doesn't fail
// the load. Only a rejected API key (HTTP 401 or 403) stops it at once (io.permanent). Malanta's TAXII server
// also answers HTTP 400 now and then for a request that succeeds when repeated, so 400 is retried like a 5xx.
// Resume: every partial publish records where the read stands (RESUME_KEY). If a full load fails anyway, the
// next one continues from that position, on top of the published partial index, as long as the feed's build
// marker is unchanged. (A weekly reload doesn't publish partial indexes while a complete one exists, so a
// failed reload starts over; the complete index keeps enforcing meanwhile.)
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
export const RESUME_KEY = "v1:load:resume";
const BASE_KEYS = { block: "v1:load:resume-base:block", warn: "v1:load:resume-base:warn" };
// 10 retries 1, 2, ..., 10 minutes apart: about 55 minutes before a step gives up.
const RETRY = { retries: { limit: 10, delay: "1 minute", backoff: "linear" }, timeout: "10 minutes" };
const PUBLISH_RETRY = { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" }, timeout: "5 minutes" };
const PERMANENT = new Set([401, 403]);

// step: the Workflow step API (step.do). io: TAXII access and the not-retried error, replaceable in tests.
export async function runLoad(step, env, payload, io = {}) {
  io = { fetchPage, fetchMarker, permanent: (m) => new Error(m), ...io };
  const mode = payload?.mode || "delta";
  const maxPages = Number(payload?.maxPages) || 0;
  const key = env.MALANTA_API_KEY;
  // A TAXII call; an answer that retrying won't change becomes a permanent error.
  const taxii = async (call) => {
    try {
      return await call();
    } catch (err) {
      if (PERMANENT.has(err.status)) {
        throw io.permanent(`Malanta's TAXII server rejected the API key (HTTP ${err.status}); not retrying: check MALANTA_API_KEY`);
      }
      throw err;
    }
  };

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

  let marker = await step.do("marker", RETRY, () => taxii(() => io.fetchMarker(key)));
  let resumed = null;
  if (mode === "full" && !maxPages) resumed = await step.do("resume", PUBLISH_RETRY, () => takeResume(env, marker));

  let restarts = 0, i = 0, published = 0;
  let chunks, next, more, read, publishAt, base;
  const reset = (from = null) => {
    chunks = []; next = from?.next ?? null; more = true; read = from?.read ?? 0; base = Boolean(from);
    publishAt = from ? read + PUBLISH_EVERY : FIRST_PUBLISH;
  };
  const restart = (m) => {
    if (++restarts > MAX_RESTARTS) throw new Error(`the feed changed during ${restarts} reads in a row; giving up`);
    marker = m;
    reset(); // a rebuilt feed is read from the start, without the resumed base
  };
  reset(resumed);

  for (;;) {
    if (more && !(maxPages && read >= maxPages)) {
      // Each step returns its entries as compact base64 fingerprint lists, or { rebuilt } with the new marker.
      const r = await step.do(`pages-${i++}`, RETRY, async () => {
        const now = await taxii(() => io.fetchMarker(key));
        if (now !== marker) return { rebuilt: true, marker: now };
        const acc = { block: [], warn: [], withdrawn: [] };
        let cursor = next, again = true, pages = 0;
        while (again && pages < PAGES_PER_STEP) {
          const page = await taxii(() => io.fetchPage(key, { next: cursor, addedAfter }));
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
                      () => publish(env, chunks, { mode, started, read, restarts, base, marker, next, final: false }));
        publishAt = read + PUBLISH_EVERY;
      }
      continue;
    }
    // The read is done; check that the feed was not rebuilt during its last pages.
    const end = await step.do(`marker-end-${i++}`, RETRY, () => taxii(() => io.fetchMarker(key)));
    if (end !== marker) { restart(end); continue; }
    break;
  }

  return await step.do("write-index", PUBLISH_RETRY,
                       () => publish(env, chunks, { mode, started, read, restarts, base, marker, next,
                                                    final: true, dryRun: Boolean(maxPages) }));
}

// The position a failed full load reached, if the feed is still the same build. Its published partial index
// is copied to keys that version rotation never deletes, to serve as the base of the resumed read.
async function takeResume(env, marker) {
  const kv = env.VERDICTS;
  const r = await kv.get(RESUME_KEY, { type: "json" });
  if (!r || r.marker !== marker) return null;
  const [block, warn] = await Promise.all([
    kv.get(r.block_key, { type: "arrayBuffer" }), kv.get(r.warn_key, { type: "arrayBuffer" })]);
  if (!block || !warn) return null;
  await kv.put(BASE_KEYS.block, block);
  await kv.put(BASE_KEYS.warn, warn);
  return { next: r.next, read: r.read, from: r.run };
}

async function publish(env, chunks, { mode, started, read, restarts, base, marker, next, final, dryRun = false }) {
  const kv = env.VERDICTS;
  const cur = await kv.get(MANIFEST_KEY, { type: "json" });
  const baseList = async (tier) =>
    base ? [new BigUint64Array((await kv.get(BASE_KEYS[tier], { type: "arrayBuffer" })) || new ArrayBuffer(0))] : [];
  const cat = async (key, tier) =>
    concatSortedUnique([...(tier ? await baseList(tier) : []), ...chunks.map((c) => fromBase64(c[key]))]);
  let block = await cat("block", "block"), warn = await cat("warn", "warn");
  const withdrawn = await cat("withdrawn");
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
  const meta = { format: "v1-fp64-le-sorted", source: "malanta-taxii", mode, pages: read, restarts, partial: !final,
                 resumed: base || undefined, block_count: block.length, warn_count: warn.length };
  if (dryRun) return { ...meta, dry_run: true, withdrawn_count: withdrawn.length };
  if (!final && !partialMayReplace(cur, block.length + warn.length)) {
    return { ...meta, skipped: "the current index is complete or bigger" };
  }

  const version = Date.now();
  const keys = { block_key: `v1:idx:block:${version}`, warn_key: `v1:idx:warn:${version}`, urls_key: null };
  await kv.put(keys.block_key, block.buffer);
  await kv.put(keys.warn_key, warn.buffer);
  const manifest = { ...meta, version, built_at: new Date().toISOString(), ...keys,
                     previous: cur?.block_key ? { block_key: cur.block_key, warn_key: cur.warn_key } : null };
  await kv.put(MANIFEST_KEY, JSON.stringify(manifest));
  if (final) {
    await kv.put("v1:idx:watermark", started);
    await Promise.all([kv.delete(RESUME_KEY), kv.delete(BASE_KEYS.block), kv.delete(BASE_KEYS.warn)]);
  } else {
    await kv.put(RESUME_KEY, JSON.stringify({ marker, next, read, run: started, version, ...keys }));
  }
  // Keep the version just replaced for Worker copies and locations still seeing the old manifest;
  // delete the one before it.
  if (cur?.previous) await Promise.all([kv.delete(cur.previous.block_key), kv.delete(cur.previous.warn_key)]);
  return manifest;
}
