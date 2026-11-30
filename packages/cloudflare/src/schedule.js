// Starts the feed-load Workflow on a schedule. Two cron triggers (wrangler.jsonc):
//   every 15 minutes: if there is no complete Malanta index and no load running, start a full load. That covers
//                     the first install and a full load that stopped (at most one attempt per hour). A failed
//                     daily delta is retried the same way, an hour after it started;
//   the daily trigger (01:00 UTC by default; any cron other than the 15-minute one): a delta load; on Sundays
//                     a full reload instead.
// Only one load runs at a time: the current run is recorded in KV and its status checked before starting another.
// No time window guards against Malanta's feed rebuild: the load itself detects a rebuild and restarts (load.js).
import { MANIFEST_KEY } from "./index-store.js";
import { FAILED, FIRST_KEY } from "./health.js";

export const BOOTSTRAP_CRON = "*/15 * * * *";
export const DAILY_CRON = "0 1 * * *"; // the default; the daily trigger is whichever cron isn't BOOTSTRAP_CRON
export const CURRENT_KEY = "v1:load:current";
const RETRY_AFTER_MS = 3600_000;
const ACTIVE = new Set(["queued", "running", "waiting", "paused", "waitingForPause"]);

// Pure decision: which load to start now, or null. `current` is the recorded run ({ id, mode, started }).
export function chooseLoad({ cron, now, manifest, current, currentActive, currentFailed }) {
  if (current && currentActive) return null;
  const complete = manifest?.source === "malanta-taxii" && !manifest.partial;
  if (cron !== BOOTSTRAP_CRON) return complete && now.getUTCDay() !== 0 ? "delta" : "full";
  const due = !current || now - Date.parse(current.started) >= RETRY_AFTER_MS;
  if (complete) return current?.mode === "delta" && currentFailed && due ? "delta" : null;
  return due ? "full" : null;
}

// The load state both the scheduler and the health check need, read once per cron run.
export async function readLoadState(env) {
  const kv = env.VERDICTS;
  const [current, manifest] = await Promise.all([
    kv.get(CURRENT_KEY, { type: "json" }),
    kv.get(MANIFEST_KEY, { type: "json" }),
  ]);
  return { current, manifest, status: current ? await instanceStatus(env, current.id) : null };
}

export async function onSchedule(cron, env, now = new Date(), state = null) {
  const kv = env.VERDICTS;
  const { current, manifest, status } = state || await readLoadState(env);
  const mode = chooseLoad({ cron, now, manifest, current, currentActive: ACTIVE.has(status),
                            currentFailed: FAILED.has(status) });
  if (!mode) return { action: current && ACTIVE.has(status) ? "skip" : "none", running: current?.id, status };
  const id = `${mode}-${now.toISOString().slice(0, 16).replace(/[:T]/g, "-")}`;
  await env.TAXII_LOAD.create({ id, params: { mode } });
  await kv.put(CURRENT_KEY, JSON.stringify({ id, mode, started: now.toISOString(), cron }));
  if (!(await kv.get(FIRST_KEY))) await kv.put(FIRST_KEY, now.toISOString());
  return { action: "start", mode, id, previous: current?.id, previous_status: status };
}

export async function instanceStatus(env, id) {
  try {
    return (await (await env.TAXII_LOAD.get(id)).status()).status;
  } catch {
    return "unknown"; // no such instance (expired from history, or never created)
  }
}
