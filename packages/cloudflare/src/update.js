// Once a day the Worker asks the npm registry for the package's latest version (version metadata only;
// nothing from the customer's account is sent). When a newer version exists, it alerts once per version,
// through the same webhook and log as health alerts, and the status page shows it. UPDATE_CHECK=off
// turns this off.
import { VERSION } from "./version.js";

export const LATEST_KEY = "v1:update:latest";
const REGISTRY = "https://registry.npmjs.org/@malanta%2fcloudflare/latest";
const DAY_MS = 24 * 3600_000;

// -1, 0 or 1 for plain x.y.z versions (pre-release suffixes sort before the release).
export function compareVersions(a, b) {
  const parse = (v) => String(v).split("-")[0].split(".").map((n) => Number(n) || 0);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;
  const [pa, pb] = [String(a).includes("-"), String(b).includes("-")];
  return pa === pb ? 0 : pa ? -1 : 1;
}

export function upgradeMessage(latest) {
  return `Version ${latest} of the Malanta Worker is available (this one runs ${VERSION}). ` +
         "Merge the Dependabot pull request in your repository, or run: npx @malanta/cloudflare@latest upgrade";
}

// Returns { latest, notified } or null when no check was due. notify(state, problem) sends the alert.
export async function checkForUpdate(env, now, notify, fetchImpl = fetch) {
  if ((env.UPDATE_CHECK || "").toLowerCase() === "off") return null;
  const kv = env.VERDICTS;
  const seen = await kv.get(LATEST_KEY, { type: "json" });
  if (seen && now - Date.parse(seen.checked_at) < DAY_MS) return null;
  let latest = seen?.version || null;
  try {
    const res = await fetchImpl(REGISTRY, { headers: { accept: "application/json" } });
    if (res.ok) latest = (await res.json()).version || latest;
  } catch {
    // The registry is unreachable or the package is unpublished: try again tomorrow.
  }
  const newer = latest && compareVersions(VERSION, latest) < 0;
  const notified = newer && seen?.notified !== latest;
  if (notified) await notify("info", { kind: "update_available", message: upgradeMessage(latest) });
  await kv.put(LATEST_KEY, JSON.stringify({ version: latest, checked_at: now.toISOString(),
                                           notified: notified ? latest : seen?.notified || null }));
  return { latest, notified };
}
