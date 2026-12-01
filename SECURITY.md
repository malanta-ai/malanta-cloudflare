# Security policy

## Reporting a vulnerability

Please report security issues in this repository, the `@malanta/cloudflare` package or the Worker it deploys
privately to **security@malanta.ai**, not in a public issue or pull request. Include what you found, how to
reproduce it, and the version (`npx @malanta/cloudflare --version`, or the status page at
`/__malanta/status`). We'll confirm receipt and keep you informed while we fix it.

## How releases are made

Every version of `@malanta/cloudflare` is built by this repository's release workflow and published with npm
trusted publishing (no npm tokens) and a signed provenance statement, after a maintainer approves it with 2FA.
You can check a version's provenance on its npm page.

## Supported versions

Fixes go into the latest version. Deploy-button installs receive it as a Dependabot pull request; command-line
installs with `npx @malanta/cloudflare@latest upgrade`.
