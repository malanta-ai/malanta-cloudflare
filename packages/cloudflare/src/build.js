// `malanta-cloudflare build`: the template's deploy command, run by Workers Builds on every push to the
// production branch. It deploys the Worker with wrangler, then runs setup in build mode:
//   - with MALANTA_SETUP_TOKEN, an encrypted build variable the customer adds on the Deploy page (a token of
//     their own with Zero Trust: Edit and Workers Scripts: Read), so the allow list and the Forward policy are
//     created in the same step. Workers Builds only offers its own tokens for the build itself, and those can't
//     manage Zero Trust. Without MALANTA_SETUP_TOKEN (the normal case once setup is done), setup isn't run;
//   - creating only what is missing, and the policy disabled unless MALANTA_ENABLE_POLICY=true (a build variable);
//   - never failing the build: a token that can't manage Zero Trust gets a note on how to fix it.
// Keeping this in the package (not the template's scripts) lets updates change it through Dependabot.
import { readFileSync, existsSync } from "node:fs";
import { setup, cloudflareApi } from "./setup.js";

// The Worker name from the repository's wrangler.jsonc or wrangler.json (comments allowed), else the default.
export function workerNameFrom(text, fallback = "malanta-inline") {
  let out = "", inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (inString) {
      out += c;
      if (c === "\\") { out += n ?? ""; i++; } else if (c === '"') inString = false;
    } else if (c === '"') { inString = true; out += c; }
    else if (c === "/" && n === "/") { while (i < text.length && text[i] !== "\n") i++; out += "\n"; }
    else if (c === "/" && n === "*") { i += 2; while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++; i++; }
    else out += c;
  }
  try {
    return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1")).name || fallback;
  } catch {
    return fallback;
  }
}

export function readWorkerName(dir = process.cwd()) {
  for (const f of ["wrangler.jsonc", "wrangler.json"]) {
    const p = `${dir}/${f}`;
    if (existsSync(p)) return workerNameFrom(readFileSync(p, "utf8"));
  }
  return "malanta-inline";
}

// Setup as the build runs it. Returns the lines to print; never throws.
export async function setupFromBuild({ env = process.env, api = null, worker, log = console.log }) {
  const say = (m) => log(`[malanta] ${m}`);
  if (!env.MALANTA_SETUP_TOKEN && !api) {
    say("Zero Trust setup not run (no MALANTA_SETUP_TOKEN build variable). Nothing to do if the allow list and the policy exist.");
    return { skipped: "no token" };
  }
  api = api || cloudflareApi(env.MALANTA_SETUP_TOKEN);
  try {
    let account = env.CLOUDFLARE_ACCOUNT_ID;
    if (!account) {
      const accounts = await api("GET", "/accounts");
      if (accounts.length !== 1) { say("setup skipped: set CLOUDFLARE_ACCOUNT_ID for this build."); return { skipped: "account" }; }
      account = accounts[0].id;
    }
    // A Workers-only build token can't read Zero Trust settings: say how to finish, without failing the build.
    try {
      await api("GET", `/accounts/${account}/gateway/configuration`);
    } catch {
      say("setup skipped: MALANTA_SETUP_TOKEN can't manage Zero Trust; it needs Zero Trust: Edit and Workers Scripts: Read.");
      say("Fix the token (Settings > Build > Variables and secrets) and redeploy, run `npx @malanta/cloudflare setup --apply`,");
      say("or follow the guide's dashboard steps.");
      return { skipped: "no Zero Trust permission" };
    }
    const r = await setup({ api, account, worker, apply: true, enable: env.MALANTA_ENABLE_POLICY === "true" });
    for (const line of r.lines) say(line.trim());
    if (r.ok) say("Setup is done: delete the MALANTA_SETUP_TOKEN build variable and that token now. Later builds skip setup without it.");
    return { ok: r.ok };
  } catch (err) {
    say(`setup did not finish: ${err.message}. The Worker is deployed; run \`npx @malanta/cloudflare setup\` to finish.`);
    return { error: err.message };
  }
}
