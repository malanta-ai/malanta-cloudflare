# @malanta/cloudflare

Malanta Pre-Attack Intelligence & Prevention for Cloudflare Gateway.

- **The Worker** (`import ... from "@malanta/cloudflare"`): a Gateway Forward hook that checks each request's
  host against an in-memory index of Malanta's pre-attack indicators and blocks, warns or passes; a Workflow
  (`FeedLoad`) that builds the index from Malanta's TAXII server with the customer's API key; scheduled feed
  updates, health alerts, a status page and self-test pages.
- **The setup tool** (`npx @malanta/cloudflare setup`): checks the prerequisites and creates the allow list
  and the Forward policy in the customer's Zero Trust account.

Customers deploy the [template](../../template) and follow the [setup guide](../../docs/SETUP.md).

Development: `npm test`. After changing anything in `brand/`, run `npm run build:assets`.
The Funnel fonts in `brand/fonts` are under the SIL Open Font License (`brand/fonts/OFL.txt`).
