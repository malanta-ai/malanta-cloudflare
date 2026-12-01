// Block and warn pages, branded "Malanta Pre-Attack Intelligence & Prevention" (brand tokens as on
// iopa.malanta.ai: off-white, lavender, peach, Funnel Sans/Display, square corners).
// Self-contained: the logo and fonts are inlined, so a blocked page makes no further requests.
// The customer can name their organization (ORG_NAME) and a security-team contact (SUPPORT_CONTACT,
// a mailto: or https: link). The assets come in as an argument so the pages render outside the Worker too.

export const PRODUCT = "Malanta Pre-Attack Intelligence & Prevention";

const CSS = `
:root{--bg:#f7f7f5;--card:#fff;--ink:#16181b;--ink-2:#484a4e;--muted:#77736b;--line:#ebe6df;--panel:#f2efe9;
--accent:#d6293c;--accent-bg:rgba(214,41,60,.08);--btn:#16181b;--btn-ink:#fff;--link:#5f57a8}
.warn{--accent:#a1501f;--accent-bg:rgba(255,141,101,.18)}
.status{--accent:#7e78c1;--accent-bg:rgba(126,120,193,.14)}.status.bad{--accent:#d6293c;--accent-bg:rgba(214,41,60,.08)}
@media (prefers-color-scheme:dark){:root{--bg:#16181b;--card:#1c1e21;--ink:#f7f7f5;--ink-2:#ddd8cf;--muted:#99958d;
--line:#43454a;--panel:#25272b;--accent:#ff6b7a;--accent-bg:rgba(255,107,122,.12);--btn:#f7f7f5;--btn-ink:#16181b;--link:#b3aef0}
.warn{--accent:#ffb37f;--accent-bg:rgba(255,179,127,.14)}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;padding:56px 16px 32px;
background:var(--bg);color:var(--ink);font:17px/1.55 "Funnel Sans",system-ui,sans-serif}
.brand,main,footer{width:100%;max-width:600px}
.brand{color:var(--ink);margin-bottom:20px}.brand svg{display:block;height:22px;width:auto}
main{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--accent);padding:32px}
.tag{display:inline-block;padding:6px 8px;background:var(--accent-bg);color:var(--accent);
font-size:12px;font-weight:700;line-height:1;letter-spacing:.08em;text-transform:uppercase}
h1{margin:16px 0 12px;font:700 30px/1.2 "Funnel Display","Funnel Sans",system-ui,sans-serif;letter-spacing:-.01em}
p{margin:0 0 12px;color:var(--ink-2)}
.host{color:var(--ink);font-weight:700;overflow-wrap:anywhere}
.actions{display:flex;flex-wrap:wrap;align-items:center;gap:12px 20px;margin:24px 0 4px}
.btn{display:inline-block;padding:12px 18px;border:0;background:var(--btn);color:var(--btn-ink);cursor:pointer;
font:700 16px/1.2 "Funnel Sans",system-ui,sans-serif;text-decoration:none}
.link{color:var(--link);font-weight:500}
dl{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin:24px 0 0;padding:16px;background:var(--panel);font-size:14px}
dt{color:var(--muted)}dd{margin:0;color:var(--ink);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
footer{margin-top:16px;color:var(--muted);font-size:13px}
.note{padding:12px 14px;margin:0 0 16px;border-left:4px solid var(--link);background:var(--panel);color:var(--ink)}
ul.problems{margin:0 0 12px;padding-left:20px;color:var(--ink)}
@media (max-width:480px){body{padding-top:28px}main{padding:24px 20px}h1{font-size:25px}}`;

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// A mailto: contact gets a subject naming the site and reference; an https: link is used as is.
export function contactHref(contact, host, ref) {
  if (!contact) return null;
  if (/^mailto:[^\s]+$/i.test(contact)) {
    const subject = encodeURIComponent(`Blocked site ${host} (${ref})`);
    return `${contact}${contact.includes("?") ? "&" : "?"}subject=${subject}`;
  }
  return /^https:\/\/[^\s]+$/i.test(contact) ? contact : null;
}

// kind "block" or "warn". d: { host, ref, time, org, contact, continueLink, test: { mode } }.
// A self-test page (d.test) carries a notice that nothing was really blocked.
// assets: { logoSvg, fonts: { sans400, sans700, display700 } }, fonts as base64 woff2.
export function renderPage(kind, d, assets) {
  const host = escapeHtml(d.host);
  const ref = escapeHtml(d.ref || "none");
  const org = escapeHtml(d.org || "Your organization");
  const details = `<dl><dt>Site</dt><dd>${host}</dd><dt>Reference</dt><dd>${ref}</dd>` +
                  `<dt>Time</dt><dd>${escapeHtml(d.time)} UTC</dd></dl>`;
  const notice = d.test
    ? `<p class="note">This is a Malanta self-test page, not a real ${kind === "block" ? "block" : "warning"}. ` +
      `The Malanta Worker is running in <b>${escapeHtml(d.test.mode)}</b> mode.</p>`
    : "";
  let title, body;
  if (kind === "block") {
    const href = contactHref(d.contact, d.host, d.ref || "none");
    title = `Blocked: ${host}`;
    body = `${notice}<span class="tag">Blocked</span><h1>This site is blocked</h1>
<p><span class="host">${host}</span> is part of infrastructure Malanta observed while it was being prepared for attacks. ${org} blocks it to keep you safe.</p>
<p>If you think this is a mistake, contact your security team and give them the reference below.</p>
${href ? `<div class="actions"><a class="btn" href="${escapeHtml(href)}">Contact your security team</a></div>` : ""}${details}`;
  } else {
    title = `Caution: ${host}`;
    body = `${notice}<span class="tag">Caution</span><h1>This site may be unsafe</h1>
<p><span class="host">${host}</span> matches infrastructure Malanta observed while it was being prepared for attacks.</p>
<p>Go back unless you trust this site. If you continue, you won't be asked about it again for one hour.</p>
<div class="actions"><button class="btn" onclick="history.length>1?history.back():location.replace('about:blank')">Go back</button>
<a class="link" href="${escapeHtml(d.continueLink)}">Continue to the site</a></div>${details}`;
  }
  return shell(kind, title, body, assets);
}

// The status page. st: { mode, worker_version, index: {...} | null, copy: {...} | null, load: {...} | null,
// problems: [{ kind, message }], webhook, checked_at }. Values are shown as given (escaped).
export function renderStatus(st, assets) {
  const row = (k, v) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v ?? "none")}</dd>`;
  const ix = st.index;
  const indexRows = ix
    ? row("Built", `${ix.built_at} UTC (${ix.age_hours} h ago)`) + row("State", ix.partial ? `partial, ${ix.pages} pages read so far` : "complete") +
      row("Entries", `${ix.block.toLocaleString("en-US")} block, ${ix.warn.toLocaleString("en-US")} warn`) + row("Index version", ix.version)
    : row("Index", "not built yet");
  const load = st.load ? row("Load", `${st.load.mode} ${st.load.id}: ${st.load.status}`) + row("Started", `${st.load.started} UTC`) : row("Load", "none yet");
  const copy = st.copy ? row("This Worker copy", `index version ${st.copy.version}${st.copy.partial ? " (partial)" : ""}`) : row("This Worker copy", "index not loaded yet");
  const bad = st.problems.length > 0;
  const body = `<span class="tag">${bad ? "Needs attention" : "Healthy"}</span><h1>Malanta status</h1>
${bad ? `<ul class="problems">${st.problems.map((p) => `<li>${escapeHtml(p.message)}</li>`).join("")}</ul>` : "<p>Feed loads are running and the index is current.</p>"}
<dl>${row("Mode", st.mode)}${indexRows}${load}${copy}${row("Alerts", st.webhook ? "Slack webhook set" : "no Slack webhook (Worker log only); set the secret SLACK_WEBHOOK_URL")}${row("Version", `${st.package_version || "?"}${st.latest_version ? ` (${st.latest_version} available: npx @malanta/cloudflare@latest upgrade)` : ""}`)}${row("Worker deployment", st.worker_version)}${row("Checked", `${st.checked_at} UTC`)}</dl>
<div class="actions"><a class="link" href="/__malanta/test-block">Block test</a><a class="link" href="/__malanta/test-warn">Warn test</a><a class="link" href="/__malanta/status?format=json">JSON</a></div>
${st.webhook ? `<form method="post" action="/__malanta/test-alert"><button class="btn" type="submit">Send a test alert to Slack</button></form>` : ""}`;
  return shell(`status${bad ? " bad" : ""}`, "Malanta status", body, assets);
}

// A short result page (the test alert).
export function renderNotice(title, message, ok, assets) {
  const body = `<span class="tag">${ok ? "Done" : "Not done"}</span><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>
<div class="actions"><a class="link" href="/__malanta/status">Back to the status page</a></div>`;
  return shell(`status${ok ? "" : " bad"}`, title, body, assets);
}

function shell(bodyClass, title, body, assets) {
  const f = assets.fonts;
  const face = (family, weight, b64) =>
    `@font-face{font-family:"${family}";font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${b64}) format("woff2")}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${title}</title><style>${face("Funnel Sans", 400, f.sans400)}${face("Funnel Sans", 700, f.sans700)}${face("Funnel Display", 700, f.display700)}${CSS}</style></head>
<body class="${bodyClass}"><div class="brand">${assets.logoSvg}</div><main>${body}</main>
<footer>Protected by ${escapeHtml(PRODUCT)}</footer></body></html>`;
}
