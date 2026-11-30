# Malanta Pre-Attack Intelligence & Prevention for Cloudflare Gateway

Blocks or warns on infrastructure that [Malanta](https://www.malanta.ai) observed while it was being
prepared for attacks, in your own Cloudflare account, through a Cloudflare Gateway HTTP policy.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/malanta-ai/malanta-cloudflare/tree/main/template)

- Runs entirely in your Cloudflare account. The Worker reads Malanta's feed with your Malanta API key;
  none of your traffic or user data is sent to Malanta.
- Needs Cloudflare Gateway with HTTP filtering and TLS decryption, and Workers Paid.
- Starts in report-only mode: it logs what it would block until you switch it to enforce.

Setup takes about 15 minutes: follow the
[setup guide](https://github.com/malanta-ai/malanta-cloudflare/blob/main/docs/SETUP.md).
