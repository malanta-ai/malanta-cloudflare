# @malanta/cloudflare

Malanta Pre-Attack Intelligence & Prevention for Cloudflare Gateway.

- **The Worker** (`import ... from "@malanta/cloudflare"`): a Gateway Forward hook that checks each request's
  host against an in-memory index of Malanta's pre-attack indicators and blocks, warns or passes; a Workflow
  (`FeedLoad`) that builds the index from Malanta's TAXII server with the customer's API key; scheduled feed
  updates, health alerts, a status page and self-test pages.
- **The command-line tool** (`npx @malanta/cloudflare <deploy|setup|upgrade>`): deploys or upgrades the
  Worker without the Deploy button (keeping settings, secrets, data and schedule on upgrade), and checks the
  prerequisites and creates the allow list and the Forward policy.

Customers deploy the [template](../../template) and follow the [setup guide](../../docs/SETUP.md).

Development: `npm test`. After changing anything in `brand/`, run `npm run build:assets`.
Release: `npm version <patch|minor|major>` (it also updates `src/version.js`), then publish.
The Funnel fonts in `brand/fonts` are under the SIL Open Font License (`brand/fonts/OFL.txt`).
