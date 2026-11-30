// Health of the feed loads, checked on the 15-minute cron, with alerts to the customer's webhook
// (ALERT_WEBHOOK_URL; the JSON carries a "text" field, so Slack, Teams and Google Chat webhooks accept it).
// There is no Malanta backend, so these alerts and the status page are how anyone learns that loads broke.
// Problems:
//   load_failed:      a load errored or was terminated, and no complete index has been built since;
//   index_stale:      the complete index is older than STALE_HOURS (default 48);
//   index_incomplete: still no complete index a day after the first load started.
// Each problem alerts once, again every 24 hours while it lasts, and once more when it clears.
// Every alert is also written to the Worker's log, the fallback when no webhook is set.

export const KINDS = ["load_failed", "index_stale", "index_incomplete"];
export const ALERT_PREFIX = "v1:alert:";
export const FAILURE_KEY = "v1:load:last-failure";
export const FIRST_KEY = "v1:load:first";
export const FAILED = new Set(["errored", "terminated"]);
const DAY_MS = 24 * 3600_000;

const complete = (m) => m?.source === "malanta-taxii" && !m.partial;

// Pure: the open problems, from the load state. lastFailure: { id, mode, status, at }; first: ISO time.
export function assessHealth({ now, manifest, lastFailure, first, staleHours = 48 }) {
  const problems = [];
  const builtAt = manifest?.built_at ? Date.parse(manifest.built_at) : 0;
  if (lastFailure && !(complete(manifest) && builtAt > Date.parse(lastFailure.at))) {
    problems.push({ kind: "load_failed",
                    message: `The ${lastFailure.mode} feed load ${lastFailure.id} ${lastFailure.status}. It is retried within an hour.` });
  }
  if (complete(manifest)) {
    const hours = (now - builtAt) / 3600_000;
    if (hours > staleHours) {
      problems.push({ kind: "index_stale", message: `The Malanta index is ${Math.floor(hours)} hours old (limit ${staleHours}).` });
    }
  } else if (first && now - Date.parse(first) > DAY_MS) {
    problems.push({ kind: "index_incomplete",
                    message: "There is still no complete Malanta index, more than a day after the first feed load started." });
  }
  return problems;
}

// Reads the state, records a newly failed load, sends alerts and resolutions. Returns the open problems.
export async function runHealth(env, now, { manifest, current, status }) {
  const kv = env.VERDICTS;
  let lastFailure = await kv.get(FAILURE_KEY, { type: "json" });
  if (current && FAILED.has(status) && lastFailure?.id !== current.id) {
    lastFailure = { id: current.id, mode: current.mode, status, at: now.toISOString() };
    await kv.put(FAILURE_KEY, JSON.stringify(lastFailure));
  }
  const first = await kv.get(FIRST_KEY);
  const problems = assessHealth({ now, manifest, lastFailure, first, staleHours: Number(env.STALE_HOURS || 48) });
  const open = new Set(problems.map((p) => p.kind));

  for (const p of problems) {
    const sent = await kv.get(ALERT_PREFIX + p.kind, { type: "json" });
    if (!sent || now - Date.parse(sent.at) >= DAY_MS) {
      await notify(env, "problem", p);
      await kv.put(ALERT_PREFIX + p.kind, JSON.stringify({ at: now.toISOString(), message: p.message }));
    }
  }
  for (const kind of KINDS) {
    if (open.has(kind)) continue;
    const sent = await kv.get(ALERT_PREFIX + kind, { type: "json" });
    if (!sent) continue;
    await notify(env, "resolved", { kind, message: `Resolved: ${sent.message}` });
    await kv.delete(ALERT_PREFIX + kind);
    if (kind === "load_failed") await kv.delete(FAILURE_KEY);
  }
  return problems;
}

export async function notify(env, state, p) {
  console.log(JSON.stringify({ worker: "malanta", ts: new Date().toISOString(), event: "alert",
                               state, kind: p.kind, message: p.message }));
  if (!env.ALERT_WEBHOOK_URL) return;
  try {
    const res = await fetch(env.ALERT_WEBHOOK_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: `Malanta for Cloudflare, ${state}: ${p.message}`,
                             source: "malanta-cloudflare", state, kind: p.kind, message: p.message }),
    });
    if (!res.ok) throw new Error(`webhook HTTP ${res.status}`);
  } catch (err) {
    console.log(JSON.stringify({ worker: "malanta", ts: new Date().toISOString(), event: "error",
                                 stage: "alert_webhook", error: String(err) }));
  }
}
