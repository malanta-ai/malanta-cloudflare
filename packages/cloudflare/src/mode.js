// The Worker's mode (variable MODE) and what it does with a match.
//   report-only: log only;  warn: warning page on page loads, log the rest;
//   enforce: block block-tier matches, warn on warn-tier page loads, log the rest.
// Any other value, a typo for example, runs as report-only: an unrecognized setting must never start blocking.
export const MODES = ["report-only", "warn", "enforce"];

// { mode, invalid }: the mode the Worker runs in, and the unrecognized value if MODE was set to one.
export function modeOf(env) {
  const raw = env.MODE;
  if (raw === undefined || raw === null || String(raw).trim() === "") return { mode: "report-only", invalid: null };
  const m = String(raw).trim().toLowerCase();
  return MODES.includes(m) ? { mode: m, invalid: null } : { mode: "report-only", invalid: String(raw) };
}

export function chooseAction(mode, tier, navigation) {
  if (mode === "warn") return navigation ? "warn" : "log";
  if (mode === "enforce") {
    if (tier === "block") return "block";
    return navigation ? "warn" : "log";
  }
  return "log";
}
