# Malanta for Cloudflare

**Malanta Pre-Attack Intelligence & Prevention for Cloudflare Gateway** blocks or warns on infrastructure
that [Malanta](https://www.malanta.ai) observed while it was being prepared for attacks: domains set up for
phishing, malware delivery and command-and-control, caught before the attacks they serve are launched.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/malanta-ai/malanta-cloudflare/tree/main/template)

## How it works

- A Worker in **your** Cloudflare account reads Malanta's feed of pre-attack indicators (STIX 2.1 over TAXII)
  with your Malanta API key, and keeps an index of it in memory.
- A Gateway HTTP policy with the **Forward** action sends each web request to the Worker, which blocks it,
  shows a warning, or lets it through.
- There is no Malanta service in the path. Your traffic, your users' identities and the logs stay in your
  Cloudflare account; only the Worker's requests to Malanta's feed leave it.

Features:

- **Modes:** report-only (the default: log, block nothing), warn (with a one-hour "continue" per user and site),
  and enforce (block high-confidence indicators, warn on the rest).
- **Allow list:** a Zero Trust list your admins manage, excluded in the policy itself.
- **Feed updates:** daily, plus a weekly full reload; protection starts about 20 minutes after deployment and
  grows as the first load reads the feed; loads ride out feed outages and resume where they stopped.
- **Self-test and status pages** at `/__malanta/test-block` and `/__malanta/status` on any site behind your
  Gateway, and **alerts** to a Slack channel if feed loads fail or the index goes stale, with a test button.
- **Updates:** the Worker alerts when a new version is out; Deploy-button installs get a Dependabot pull
  request, command-line installs run `npx @malanta/cloudflare@latest upgrade`.

Built on Cloudflare's Gateway Forward action, so it shares its limits: HTTPS needs TLS decryption, WebSocket
connections bypass it, and streamed responses are held until complete, so the policy skips the services of a few AI
assistants. See [What it doesn't cover](docs/SETUP.md#what-it-doesnt-cover).

## Requirements

- Cloudflare Gateway with HTTP filtering and TLS decryption (devices on WARP, trusting the Gateway certificate)
- Workers Paid
- A Malanta API key

## Setup

Follow the [setup guide](docs/SETUP.md). In short:

1. **Deploy.** Either with the button above (tick **Create private Git repository**, set **Preview command** to
   `npm run preview`, and paste your Malanta API key), or without GitHub: `npx @malanta/cloudflare deploy`.
2. **Create the allow list and the Gateway policy.** In the same Deploy-button step, by adding a short-lived
   Cloudflare token as the encrypted variable `MALANTA_SETUP_TOKEN`; or afterwards with
   `npx @malanta/cloudflare setup --apply`; or by hand in the dashboard.
3. **Turn the policy on and test:** open `https://example.com/__malanta/test-block` from a device behind your
   Gateway. The Worker starts in report-only mode; switch to enforce when you're ready.

## Repository

| Path | What it is |
|---|---|
| [`packages/cloudflare`](packages/cloudflare) | The `@malanta/cloudflare` package: the Worker, the feed-load Workflow, and the setup tool |
| [`template`](template) | What the Deploy button copies into your account: a thin Worker on the package |
| [`docs/SETUP.md`](docs/SETUP.md) | The setup guide |

Development: `npm install`, then `npm test`.

## Support

Questions and problems: **support@malanta.ai**. Security issues: **security@malanta.ai** (see
[SECURITY.md](SECURITY.md)).

## License

[MIT](LICENSE). The Funnel fonts in `packages/cloudflare/brand/fonts` are under the SIL Open Font License.
