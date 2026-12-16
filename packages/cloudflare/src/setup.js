// One-time setup for Malanta Pre-Attack Intelligence & Prevention on Cloudflare Gateway.
// Checks the prerequisites and creates, or brings up to date, the two objects the Worker needs in the
// customer's Zero Trust account:
//   - the "Malanta allow list" (Zero Trust list, type Domain), managed by the customer's admins afterwards;
//   - the Forward policy that sends HTTP requests to the Worker, excluding the allow list.
// It runs with a short-lived API token the customer deletes afterwards, so the Worker never holds one.
// Without `apply` it changes nothing and reports what it would do. Not bundled into the Worker.

export const LIST_NAME = "Malanta allow list";
export const LIST_DESCRIPTION =
  "Domains Malanta must never block or warn on. Excluded in the Malanta Pre-Attack Intelligence & Prevention policies. Managed by your admins.";
export const POLICY_NAME = "Malanta Pre-Attack Intelligence & Prevention (HTTP inline)";
export const POLICY_DESCRIPTION =
  "Sends HTTP requests to the Malanta Worker, which blocks or warns on Malanta pre-attack indicators (IoPAs). " +
  "Created by Malanta for Cloudflare. Disable this policy to bypass Malanta.";

// AI assistants whose own services skip the Worker, as Cloudflare application IDs (Gateway API /gateway/app_types;
// Cloudflare keeps each app's domains current). Their answers stream, and Gateway's Forward path holds a body
// until it is complete and fails a response that pauses for over 30 seconds (seen December 2026), which breaks
// them. Only these vendors' own services are skipped: any other domain an assistant or its agent connects to is
// still checked. Ordered by ID.
export const AI_ASSISTANT_APPS = [
  [1199, "ChatGPT"], [1339, "Microsoft Copilot (Enterprise)"], [1340, "Google Gemini"], [1937, "Perplexity"],
  [2430, "Claude"], [2465, "Cursor"], [2494, "Windsurf"], [2559, "GitHub Copilot"], [3096, "Microsoft Copilot (Free)"],
];

// All HTTP except the allow list and the AI assistants above. List IDs appear in expressions without dashes.
export function policyTraffic(listId) {
  return `http.request.host matches ".*" and not any(http.request.domains[*] in $${listId.replace(/-/g, "")})` +
         ` and not any(app.ids[*] in {${AI_ASSISTANT_APPS.map(([id]) => id).join(" ")}})`;
}

// Cloudflare rewrites expressions (for example "not any(...)" to "not(any(...))"), so compare loosely.
const sameExpression = (a, b) => (a || "").replace(/[\s()]/g, "") === (b || "").replace(/[\s()]/g, "");

// api(method, path, body) returns the response's `result` and throws on failure (see cloudflareApi).
export async function setup({ api, account, worker = "malanta-inline", apply = false, enable = false, precedence = null }) {
  const lines = [];
  const ok = (m) => lines.push(`  ok    ${m}`);
  const warn = (m) => lines.push(`  warn  ${m}`);
  const fail = (m) => lines.push(`  FAIL  ${m}`);
  let pending = 0;
  const act = (m) => { pending++; lines.push(`  ${apply ? "done " : "would"} ${m}`); };
  const A = `/accounts/${account}`;

  lines.push("Prerequisites");
  const scripts = await api("GET", `${A}/workers/scripts`);
  const script = (scripts || []).find((s) => s.id === worker);
  if (script) ok(`Worker "${worker}" is deployed`);
  else fail(`Worker "${worker}" is not deployed in this account. Deploy it first (Deploy button or wrangler deploy).`);
  const config = await api("GET", `${A}/gateway/configuration`);
  const tls = Boolean(config?.settings?.tls_decrypt?.enabled);
  if (tls) ok("Gateway TLS decryption is on");
  else fail("Gateway TLS decryption is off. Turn it on in Gateway's traffic settings, or Gateway cannot pass HTTPS requests to the Worker.");
  const certs = await api("GET", `${A}/gateway/certificates`);
  if ((certs || []).some((c) => c.in_use)) ok("A Gateway certificate is in use (devices must trust it)");
  else fail("No Gateway certificate is in use. Activate one and deploy it to devices.");
  const devices = await api("GET", `${A}/devices`);
  if ((devices || []).length) ok(`WARP devices are enrolled (${devices.length}${devices.length >= 20 ? "+" : ""})`);
  else warn("No WARP devices are enrolled yet. The policy applies only to traffic that reaches Gateway.");
  lines.push("  note  Workers Paid is required (the feed load runs as a Workflow); this tool cannot check the plan.");
  if (!script || !tls) {
    lines.push("Stopped: fix the failures above and run again.");
    return { ok: false, lines };
  }

  lines.push("Zero Trust objects");
  const lists = await api("GET", `${A}/gateway/lists`);
  let list = (lists || []).find((l) => l.name === LIST_NAME);
  const n = list?.count ?? 0;
  if (list) ok(`"${LIST_NAME}" exists (${n} ${n === 1 ? "entry" : "entries"}); your admins manage its entries`);
  else {
    act(`create "${LIST_NAME}" (type Domain, empty)`);
    if (apply) list = await api("POST", `${A}/gateway/lists`, { name: LIST_NAME, type: "DOMAIN", description: LIST_DESCRIPTION, items: [] });
  }

  const rules = await api("GET", `${A}/gateway/rules`);
  const existing = (rules || []).find((r) => r.name === POLICY_NAME);
  const http = (rules || []).filter((r) => (r.filters || []).includes("http"));
  const newAt = precedence ?? (http.length ? Math.max(...http.map((r) => r.precedence || 0)) + 1000 : 10000);
  const ours = existing ? (precedence ?? existing.precedence) : newAt;
  const listId = list?.id || "00000000-0000-0000-0000-000000000000"; // placeholder in a dry run
  const desired = {
    name: POLICY_NAME, description: POLICY_DESCRIPTION, action: "forward", filters: ["http"],
    traffic: policyTraffic(listId), rule_settings: { forward: { worker_id: script.tag } },
  };
  if (existing) {
    const drift = [];
    if (existing.action !== "forward") drift.push("action");
    if (!sameExpression(existing.traffic, desired.traffic)) drift.push("traffic");
    if (existing.rule_settings?.forward?.worker_id !== script.tag) drift.push("Worker");
    if (existing.description !== POLICY_DESCRIPTION) drift.push("description");
    if (precedence !== null && existing.precedence !== precedence) drift.push("precedence");
    const enabled = enable || existing.enabled;
    if (enabled !== existing.enabled) drift.push("enabled");
    if (!drift.length) ok(`"${POLICY_NAME}" is up to date (${existing.enabled ? "enabled" : "disabled"}, precedence ${existing.precedence})`);
    else {
      act(`update "${POLICY_NAME}": ${drift.join(", ")}`);
      if (apply) {
        await api("PUT", `${A}/gateway/rules/${existing.id}`, {
          ...desired, enabled, precedence: precedence ?? existing.precedence,
          identity: existing.identity || "", device_posture: existing.device_posture || "" });
      }
    }
  } else {
    act(`create "${POLICY_NAME}" (${enable ? "enabled" : "disabled"}, precedence ${newAt}, after your other HTTP policies)`);
    if (apply) await api("POST", `${A}/gateway/rules`, { ...desired, enabled: enable, precedence: newAt });
  }
  // Gateway runs only the first matching Forward policy, and Do Not Inspect traffic skips Forward altogether.
  const names = (rs) => rs.map((r) => `"${r.name}"`).join(", ");
  const earlier = http.filter((r) => r.action === "forward" && r.enabled && r.name !== POLICY_NAME && (r.precedence || 0) < ours);
  if (earlier.length) {
    warn(`Gateway runs only the first matching Forward policy: ${names(earlier)} comes first, so the Malanta Worker won't run for the traffic it matches. Narrow it, or move the Malanta policy before it (--precedence).`);
  }
  const dni = http.filter((r) => r.action === "off" && r.enabled);
  if (dni.length) lines.push(`  note  Traffic matching your Do Not Inspect policies (${names(dni)}) bypasses the Malanta Worker.`);

  lines.push("Next");
  if (!apply && pending) lines.push("  Run again with --apply to make these changes.");
  if (!(enable || existing?.enabled)) lines.push("  Enable the policy when ready: run with --enable, or switch it on in Gateway's HTTP policies.");
  lines.push("  From a device with WARP, open https://example.com/__malanta/test-block (block page, marked as a test)");
  lines.push("  and https://example.com/__malanta/status (feed load and index status).");
  lines.push("  Then delete the API token you used for this setup.");
  return { ok: true, lines };
}

export function cloudflareApi(token, fetchImpl = fetch) {
  return async (method, path, body) => {
    const res = await fetchImpl(`https://api.cloudflare.com/client/v4${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.success) {
      const why = (json.errors || []).map((e) => e.message).join("; ") || res.statusText;
      throw new Error(`${method} ${path}: HTTP ${res.status} ${why}`);
    }
    return json.result;
  };
}
