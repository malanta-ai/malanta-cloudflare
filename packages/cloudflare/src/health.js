// Health of the feed loads, checked on the 15-minute cron, with alerts to a Slack channel through a Slack incoming
// webhook (secret SLACK_WEBHOOK_URL, https://hooks.slack.com/services/...; ALERT_WEBHOOK_URL is read as an older
// name). Slack is the only supported destination.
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
export const TEST_ALERT_KEY = "v1:alert:test-last";
const SLACK_URL = /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+$/;
const ICON = { problem: ":rotating_light:", resolved: ":white_check_mark:", info: ":information_source:", test: ":wave:" };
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

export function slackWebhook(env) {
  return env.SLACK_WEBHOOK_URL || env.ALERT_WEBHOOK_URL || null;
}

// The Slack message: plain text with an icon, which every Slack incoming webhook accepts.
export function slackMessage(state, p) {
  const label = { problem: "Problem", resolved: "Resolved", info: "Notice", test: "Test" }[state] || state;
  return { text: `${ICON[state] || ""} *Malanta for Cloudflare: ${label}.* ${p.message}`.trim() };
}

// Logs the alert, then posts it to Slack if a webhook is set. Returns { sent, status?, error? } (used by the test alert).
export async function notify(env, state, p) {
  console.log(JSON.stringify({ worker: "malanta", ts: new Date().toISOString(), event: "alert",
                               state, kind: p.kind, message: p.message }));
  const url = slackWebhook(env);
  if (!url) return { sent: false, error: "no SLACK_WEBHOOK_URL set" };
  if (!SLACK_URL.test(url)) {
    const error = "SLACK_WEBHOOK_URL is not a Slack incoming webhook (https://hooks.slack.com/services/...)";
    console.log(JSON.stringify({ worker: "malanta", ts: new Date().toISOString(), event: "error", stage: "alert_webhook", error }));
    return { sent: false, error };
  }
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
                                   body: JSON.stringify(slackMessage(state, p)) });
    if (!res.ok) throw new Error(`Slack answered HTTP ${res.status}: ${(await res.text()).slice(0, 100)}`);
    return { sent: true, status: res.status };
  } catch (err) {
    console.log(JSON.stringify({ worker: "malanta", ts: new Date().toISOString(), event: "error",
                                 stage: "alert_webhook", error: String(err) }));
    return { sent: false, error: String(err.message || err) };
  }
}

// A test alert from the status page, at most once a minute.
export async function sendTestAlert(env, now, user) {
  const last = await env.VERDICTS.get(TEST_ALERT_KEY);
  if (last && now - Date.parse(last) < 60_000) return { sent: false, error: "a test alert was sent less than a minute ago" };
  await env.VERDICTS.put(TEST_ALERT_KEY, now.toISOString());
  return notify(env, "test", { kind: "test", message: `Test alert${user ? ` from ${user}` : ""}: Malanta's alerts reach this channel.` });
}
