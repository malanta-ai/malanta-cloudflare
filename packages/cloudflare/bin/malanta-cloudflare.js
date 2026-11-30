#!/usr/bin/env node
// Setup for Malanta Pre-Attack Intelligence & Prevention on Cloudflare Gateway. See docs/SETUP.md.
//   CLOUDFLARE_API_TOKEN=<token> npx @malanta/cloudflare setup [options]
// The token needs Zero Trust: Edit and Workers Scripts: Read on the account. Delete it afterwards.
import { parseArgs } from "node:util";
import { setup, cloudflareApi } from "../src/setup.js";

const HELP = `Usage: malanta-cloudflare setup [options]

Checks the prerequisites, then creates or updates the "Malanta allow list" and the Forward policy
"Malanta Pre-Attack Intelligence & Prevention (HTTP inline)". Changes nothing without --apply.

Options:
  --account <id>      Cloudflare account ID (default: the token's only account)
  --worker <name>     the deployed Malanta Worker (default: malanta-inline)
  --apply             make the changes
  --enable            create or switch the policy on (default: created disabled)
  --precedence <n>    the policy's position (default: after your other HTTP policies)

Environment: CLOUDFLARE_API_TOKEN (Zero Trust: Edit, Workers Scripts: Read).`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    account: { type: "string" }, worker: { type: "string", default: "malanta-inline" },
    apply: { type: "boolean", default: false }, enable: { type: "boolean", default: false },
    precedence: { type: "string" }, help: { type: "boolean", default: false },
  },
});
if (values.help || (positionals[0] || "setup") !== "setup") {
  console.log(HELP);
  process.exit(values.help ? 0 : 1);
}
const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) {
  console.error("Set CLOUDFLARE_API_TOKEN to a token with Zero Trust: Edit and Workers Scripts: Read.");
  process.exit(1);
}

try {
  const api = cloudflareApi(token);
  let account = values.account;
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
  const r = await setup({ api, account, worker: values.worker, apply: values.apply, enable: values.enable,
                          precedence: values.precedence === undefined ? null : Number(values.precedence) });
  console.log(r.lines.join("\n"));
  process.exit(r.ok ? 0 : 2);
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}
