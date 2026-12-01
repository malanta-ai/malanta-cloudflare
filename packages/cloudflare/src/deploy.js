// Deploy and upgrade the Worker from the command line, for customers who don't use the Deploy button
// (no GitHub or GitLab repository needed). Runs wrangler with a generated configuration:
//   - first deploy: creates the Worker, its KV namespace and the feed-load Workflow, sets MODE=report-only,
//     and stores the Malanta API key as a secret;
//   - upgrade (the Worker exists): deploys this package's version and keeps the customer's settings:
//     variables (keep_vars), secrets, the KV namespace (inherited by binding name) and the cron times.
// Not bundled into the Worker.
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

export const DEFAULT_CRONS = ["*/15 * * * *", "0 1 * * *"];
export const WORKFLOW_NAME = "malanta-feed-load";
const WORKER_ENTRY = fileURLToPath(new URL("./worker.js", import.meta.url));

// Pure: the wrangler configuration for this deploy.
export function deployConfig({ name, firstDeploy, crons = DEFAULT_CRONS, entry = WORKER_ENTRY }) {
  const config = {
    name,
    main: entry,
    compatibility_date: "2026-11-30",
    workers_dev: false,
    preview_urls: false,
    observability: { enabled: true },
    version_metadata: { binding: "CF_VERSION_METADATA" },
    workflows: [{ name: WORKFLOW_NAME, binding: "TAXII_LOAD", class_name: "FeedLoad" }],
    kv_namespaces: [{ binding: "VERDICTS" }],
    triggers: { crons },
    keep_vars: true,
  };
  if (firstDeploy) config.vars = { MODE: "report-only", ORG_NAME: "", SUPPORT_CONTACT: "", ADMIN_EMAILS: "" };
  return config;
}

// api: cloudflareApi (setup.js). run: (args, { input }) => { status }, wrangler with the account's token.
export async function deployWorker({ api, account, name = "malanta-inline", apiKey = null, run, log = console.log }) {
  const scripts = await api("GET", `/accounts/${account}/workers/scripts`);
  const exists = (scripts || []).some((s) => s.id === name);
  if (!exists && !apiKey) throw new Error("First deploy: set MALANTA_API_KEY to your Malanta API key.");
  let crons = DEFAULT_CRONS;
  if (exists) {
    const sched = await api("GET", `/accounts/${account}/workers/scripts/${name}/schedules`).catch(() => null);
    const kept = (sched?.schedules || []).map((s) => s.cron).filter(Boolean);
    if (kept.length) crons = kept;
  }
  log(exists ? `Upgrading "${name}" (keeping its settings, secrets, data and schedule)` : `Deploying "${name}" (first deploy, report-only mode)`);
  if (exists) log("wrangler may warn that the dashboard's settings or the KV namespace differ from its configuration: they are kept.");

  const dir = mkdtempSync(join(tmpdir(), "malanta-deploy-"));
  try {
    const configPath = join(dir, "wrangler.json");
    writeFileSync(configPath, JSON.stringify(deployConfig({ name, firstDeploy: !exists, crons }), null, 2));
    if (run(["deploy", "--config", configPath]).status !== 0) throw new Error("wrangler deploy failed (see above)");
    if (apiKey) {
      if (run(["secret", "put", "MALANTA_API_KEY", "--config", configPath], { input: apiKey }).status !== 0) {
        throw new Error("storing MALANTA_API_KEY failed (see above)");
      }
      log("Stored MALANTA_API_KEY as a Worker secret.");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return { upgraded: exists, crons };
}

// The path of this package's wrangler command-line entry.
export function wranglerBin() {
  const pkg = createRequire(import.meta.url).resolve("wrangler/package.json"); // bin/ isn't in its exports
  return join(dirname(pkg), "bin", "wrangler.js");
}

// Runs this package's wrangler with the token and account in its environment (the current environment's
// when not given, as in Workers Builds). Without a terminal on stdin, so wrangler never stops to ask: on an
// upgrade it would otherwise ask to confirm overriding dashboard settings that keep_vars in fact keeps.
// Wrangler's usage telemetry is off unless the customer turned it on themselves (WRANGLER_SEND_METRICS).
export function wranglerRunner({ token, account } = {}) {
  const bin = wranglerBin();
  const env = { ...process.env, WRANGLER_SEND_METRICS: process.env.WRANGLER_SEND_METRICS ?? "false" };
  if (token) env.CLOUDFLARE_API_TOKEN = token;
  if (account) env.CLOUDFLARE_ACCOUNT_ID = account;
  return (args, { input } = {}) => spawnSync(process.execPath, [bin, ...args], {
    env, input, stdio: [input === undefined ? "ignore" : "pipe", "inherit", "inherit"],
  });
}
