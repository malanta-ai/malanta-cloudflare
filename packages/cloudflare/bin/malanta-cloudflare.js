#!/usr/bin/env node
// Command-line tool for Malanta Pre-Attack Intelligence & Prevention on Cloudflare Gateway. See docs/SETUP.md.
//   npx @malanta/cloudflare deploy     deploy the Worker (no GitHub needed)
//   npx @malanta/cloudflare setup      check prerequisites; create the allow list and the Forward policy
//   npx @malanta/cloudflare upgrade    deploy this version over an existing Worker, keeping its settings
//   malanta-cloudflare build           the template's deploy command in Workers Builds (deploy, then setup)
// The API token comes from CLOUDFLARE_API_TOKEN, or a hidden prompt. Delete the token afterwards.
import { parseArgs } from "node:util";
import { setup, cloudflareApi } from "../src/setup.js";
import { deployWorker, wranglerRunner } from "../src/deploy.js";
import { setupFromBuild, readWorkerName } from "../src/build.js";
import { VERSION } from "../src/version.js";

const HELP = `malanta-cloudflare ${VERSION}

Usage: malanta-cloudflare <command> [options]

Commands:
  deploy     Deploy the Malanta Worker to your Cloudflare account (first install, no GitHub needed).
             Asks for your Malanta API key (or set MALANTA_API_KEY). Starts in report-only mode.
  setup      Check the prerequisites, then create or update the "Malanta allow list" and the Forward
             policy "Malanta Pre-Attack Intelligence & Prevention (HTTP inline)". Changes nothing without --apply.
  upgrade    Deploy this version over the existing Worker, keeping its settings, secrets, data and schedule.
             Run with the latest version: npx @malanta/cloudflare@latest upgrade
  build      For Workers Builds (the template's deploy command): wrangler deploy, then setup with the build
             variable MALANTA_SETUP_TOKEN (Zero Trust: Edit, Workers Scripts: Read) if set; the policy is created
             disabled unless MALANTA_ENABLE_POLICY=true. Never fails the build because of setup.

Options:
  --account <id>      Cloudflare account ID (default: CLOUDFLARE_ACCOUNT_ID, or the token's only account)
  --worker <name>     the Malanta Worker's name (default: malanta-inline)
  --apply             setup: make the changes
  --enable            setup: create or switch the policy on (default: created disabled)
  --precedence <n>    setup: the policy's position (default: after your other HTTP policies)

API token permissions (account): Workers Scripts: Edit and Workers KV Storage: Edit (deploy, upgrade);
Zero Trust: Edit and Workers Scripts: Read (setup). One token with all four works for every command.`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    account: { type: "string" }, worker: { type: "string", default: "malanta-inline" },
    apply: { type: "boolean", default: false }, enable: { type: "boolean", default: false },
    precedence: { type: "string" }, help: { type: "boolean", default: false }, version: { type: "boolean", default: false },
  },
});
const command = positionals[0] || "setup";
if (values.version) { console.log(VERSION); process.exit(0); }
if (values.help || !["setup", "deploy", "upgrade", "build"].includes(command)) {
  console.log(HELP);
  process.exit(values.help ? 0 : 1);
}

// Reads a secret without echoing it (pasting works). Returns null when there is no terminal.
async function promptHidden(question) {
  if (!process.stdin.isTTY) return null;
  process.stdout.write(question);
  return new Promise((resolve) => {
    let value = "";
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off("data", onData);
          process.stdout.write("\n");
          resolve(value.trim());
          return;
        }
        if (ch === "\u0003") { process.stdout.write("\n"); process.exit(130); }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    process.stdin.on("data", onData);
  });
}

if (command === "build") {
  const deployed = wranglerRunner()(["deploy"]);
  if (deployed.status !== 0) process.exit(deployed.status || 1);
  await setupFromBuild({ worker: readWorkerName() });
  process.exit(0);
}

try {
  const token = process.env.CLOUDFLARE_API_TOKEN || await promptHidden("Cloudflare API token: ");
  if (!token) throw new Error("Set CLOUDFLARE_API_TOKEN (see --help for the permissions it needs).");
  const api = cloudflareApi(token);
  let account = values.account || process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!account) {
    const accounts = await api("GET", "/accounts");
    if (accounts.length !== 1) {
      console.error(`The token reaches ${accounts.length} accounts; pass --account with one of:`);
      for (const a of accounts) console.error(`  ${a.id}  ${a.name}`);
      process.exit(1);
    }
    account = accounts[0].id;
    console.log(`Account: ${accounts[0].name}`);
  }

  if (command === "setup") {
    const r = await setup({ api, account, worker: values.worker, apply: values.apply, enable: values.enable,
                            precedence: values.precedence === undefined ? null : Number(values.precedence) });
    console.log(r.lines.join("\n"));
    process.exit(r.ok ? 0 : 2);
  }

  const scripts = await api("GET", `/accounts/${account}/workers/scripts`);
  const exists = (scripts || []).some((s) => s.id === values.worker);
  if (command === "upgrade" && !exists) throw new Error(`Worker "${values.worker}" is not deployed; run deploy first.`);
  if (command === "deploy" && exists) console.log(`"${values.worker}" is already deployed; this upgrades it to ${VERSION}.`);
  const apiKey = exists ? process.env.MALANTA_API_KEY || null
                        : process.env.MALANTA_API_KEY || await promptHidden("Malanta API key: ");
  const r = await deployWorker({ api, account, name: values.worker, apiKey, run: wranglerRunner({ token, account }) });
  console.log(`\n${r.upgraded ? "Upgraded" : "Deployed"} "${values.worker}" to version ${VERSION}.`);
  if (!r.upgraded) {
    console.log("Next: npx @malanta/cloudflare setup        (checks, then shows what it will create)");
    console.log("      npx @malanta/cloudflare setup --apply");
  }
  process.exit(0);
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}
