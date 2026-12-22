# Setup guide: Malanta Pre-Attack Intelligence & Prevention for Cloudflare Gateway

Malanta finds attack infrastructure while it is being prepared: domains registered and set up for phishing,
malware delivery and command-and-control, before the attacks they serve are launched. This integration
blocks or warns on those domains for your users, through your Cloudflare Gateway.

**How it works.** A Worker in your Cloudflare account reads Malanta's feed of pre-attack indicators with
your Malanta API key and keeps an index of it. A Gateway HTTP policy sends each web request to the Worker,
which blocks it, shows a warning, or lets it through.

**What leaves your account.** Only the Worker's requests to Malanta's feed, authenticated with your
Malanta API key. Your traffic, your users' identities and the Worker's logs stay in your Cloudflare account.

Setup takes about 15 minutes. Protection starts about 20 minutes after deployment and covers the full
feed within a few hours.

## Before you start

You need:

- **Cloudflare Gateway with HTTP filtering and TLS decryption.** Your devices send traffic to Gateway
  (usually with the WARP client) and trust the Gateway certificate. If you filter only DNS with Gateway,
  this integration does not apply yet; ask Malanta about the DNS option.
- **Workers Paid** on the same Cloudflare account. The feed load runs as a Cloudflare Workflow.
- **A Malanta API key.** Ask your Malanta contact if you don't have one.
- **For the Deploy button: a GitHub or GitLab account** (it creates a copy of the template in your account).
  Without one, install from the command line instead (Step 1, option B); that needs Node.js 20 or later.
- **Cloudflare permissions** to deploy Workers and to edit Zero Trust policies.

## Step 1: Deploy the Worker

### Option A: the Deploy button (GitHub or GitLab)

To finish Step 2 in the same deploy, first create a Cloudflare API token for your account with **Zero Trust:
Edit** and **Workers Scripts: Read**, expiring in a day, and copy its value. (You can also skip this and do
Step 2 afterwards.)

1. Sign in to the Cloudflare dashboard, then click the **Deploy to Cloudflare** button in the
   [template's README](https://github.com/malanta-ai/malanta-cloudflare/tree/main/template), or open
   `https://deploy.workers.cloudflare.com/?url=https://github.com/malanta-ai/malanta-cloudflare/tree/main/template`.
2. **Git account:** choose your GitHub or GitLab account, or connect one with **New GitHub connection**. If,
   after connecting, you land on a "Select a repository" page, open the link above again.
3. Tick **Create private Git repository**, and keep the project name `malanta-inline`.
4. KV namespace: keep **Create new**. When asked for `MALANTA_API_KEY`, paste your Malanta API key.
5. Set **Preview command** to `npm run preview` (it builds a pull request's version without deploying it, so
   update pull requests get a meaningful check; the default `npx wrangler preview` fails for this Worker). Leave
   the other build settings and the **API token** as they are.
6. If you created the setup token: under **Advanced settings**, add a variable named `MALANTA_SETUP_TOKEN`
   with the token as its value, and tick **Encrypt** (in the Worker's Build settings later, the same thing is a
   variable of type **Secret**). Optionally add `MALANTA_ENABLE_POLICY` = `true` to switch
   the policy on right away (otherwise it is created switched off).
7. Click **Deploy**. With the setup token, the build log ends with `[malanta]` lines: the prerequisite checks,
   then the allow list and the policy being created. Then delete the `MALANTA_SETUP_TOKEN` variable (Worker >
   Settings > Build > Variables and secrets) and the token itself, and continue at Step 3.

### Option B: from the command line (no GitHub needed)

1. In the Cloudflare dashboard, create an API token for your account with **Workers Scripts: Edit**,
   **Workers KV Storage: Edit** and **Zero Trust: Edit**. Give it a short expiry. The same token works for
   Step 2.
2. On any computer with Node.js 20 or later, run:

   ```sh
   npx @malanta/cloudflare deploy
   ```

   The first time, npx asks "Ok to proceed?" to download the tool: answer `y` (or run `npx --yes …`). It then
   asks for the token and your Malanta API key without showing them (or reads `CLOUDFLARE_API_TOKEN` and
   `MALANTA_API_KEY`). If the token reaches more than one account, add `--account <account ID>`.

Cloudflare creates the Worker, its storage (a KV namespace) and its feed-load Workflow. Within 15 minutes
the first feed load starts. Five minutes later the first part of the feed is indexed, and coverage grows
until the load finishes, a few hours later. After that, the feed updates daily at 01:00 UTC, with a full
reload on Sundays.

The Worker starts in **report-only** mode: it logs what it would block and blocks nothing.

The Worker has no public web address: `workers.dev`, preview URLs and routes are off, and Gateway calls it
internally through the Forward policy. So the dashboard's "This Worker is not protected by Access" notice doesn't
apply, and there's nothing to protect with Access.

## Step 2: Create the policy and the allow list

Skip this step if you added `MALANTA_SETUP_TOKEN` in Step 1 and the build log shows both objects created.
You can also do it that way later: add `MALANTA_SETUP_TOKEN` as a **Secret** under Worker > Settings > Build >
Variables and secrets, then redeploy (any commit to the repository); delete the secret afterwards.

Two objects connect the Worker to Gateway:

- **`Malanta allow list`**, a Zero Trust list of domains Malanta must never block or warn on. Your admins
  manage it like any other list.
- **`Malanta Pre-Attack Intelligence & Prevention (HTTP inline)`**, an HTTP policy with the **Forward**
  action that sends requests to the Worker, except for domains on the allow list and the services of a few AI
  assistants (see [Streaming apps](#streaming-apps-and-ai-assistants)).

### Option A: the setup tool (recommended)

The tool checks the prerequisites, then creates both objects (the policy disabled) or brings them up to date.
It changes nothing unless you pass `--apply`.

1. Use the token from Step 1, option B, or create one for your account with **Zero Trust: Edit** and
   **Workers Scripts: Read**. Give it a short expiry.
2. Run, on any computer with Node.js 20 or later:

   ```sh
   export CLOUDFLARE_API_TOKEN=<the token>
   npx @malanta/cloudflare setup            # checks, and shows what it would do
   npx @malanta/cloudflare setup --apply    # makes the changes
   ```

   If the token reaches more than one account, add `--account <account ID>`.
3. **Delete the token.** The Worker never needs one.

### Option B: by hand in the dashboard

1. Create a list named `Malanta allow list`, type **Domains**. It can stay empty.
2. Create a Gateway **HTTP** policy:
   - Name: `Malanta Pre-Attack Intelligence & Prevention (HTTP inline)`
   - Traffic, in the expression editor:
     `http.request.host matches ".*" and not any(http.request.domains[*] in $<allow list ID without dashes>)
     and not any(app.ids[*] in {1199 1339 1340 1937 2430 2465 2494 2559 3096})`
   - Action: **Forward**, to the Worker `malanta-inline`
   - Order: after your other HTTP policies
   - Leave it disabled for now.

## Step 3: Test

1. Enable the policy.
2. On a device that sends traffic through Gateway, open
   **`https://example.com/__malanta/test-block`**. You should see Malanta's block page, marked as a
   self-test. `https://example.com/__malanta/test-warn` shows the warning page. These test pages work in
   every mode and block nothing real.
3. Open **`https://example.com/__malanta/status`**. It shows the mode, the index (how much of the feed is
   loaded, and how old it is), the current feed load and any problems. Add `?format=json` for scripts.

If the test page doesn't appear, see [Troubleshooting](#troubleshooting).

## Step 4: Choose the mode

The mode is the Worker's `MODE` variable. Add or change it in the dashboard: Worker > Settings > **Variables and
Secrets** (the runtime section, not the one under **Build**, which only reaches the build), type **Text**, then
**Deploy**. Settings you make there survive updates, so you can ignore the dashboard's suggestion to copy them
into your Wrangler configuration (if you do copy them there, the file controls them from then on). If `MODE`
isn't set, or isn't one of the three values below, the Worker runs in `report-only`; the status page flags a value
it doesn't recognize.

| Mode | What users see |
|---|---|
| `report-only` (default) | Nothing. Matches are logged in the Worker's logs as `"event":"match"`. |
| `warn` | A warning page on matching sites, with a choice to continue for one hour. Pages a user continues to aren't kept in the browser's cache, so the warning returns after the hour. |
| `enforce` | High-confidence matches are blocked; the others get the warning page. |

A good path: a few days in `report-only`, review the matches in the Worker's logs (Workers > `malanta-inline` >
Observability), allow-list anything you must keep, then switch to `enforce`.

Optional settings, in the same place:

- `ORG_NAME`: your organization's name on the block page ("Acme Corp blocks it to keep you safe").
- `SUPPORT_CONTACT`: adds a "Contact your security team" button, either `mailto:security@example.com`
  (the email subject includes the site and reference) or the address of your ticket form (`https://...`).
- `ADMIN_EMAILS`: limits the status page to these users (comma-separated). Empty: anyone behind your Gateway.
- `SLACK_WEBHOOK_URL` (secret): a Slack incoming webhook for alerts (see [Alerts and status](#alerts-and-status)).

## Alerts and status

The Worker checks itself every 15 minutes and alerts when:

- a feed load fails (failed loads are retried within an hour);
- the index is more than 48 hours old;
- there is still no complete index a day after deployment.

Each problem alerts once, again daily while it lasts, and once when it clears. You're also told once when a new
version of the Worker is available. Alerts go to a Slack channel, if you set one up, and always to the Worker's
logs. The status page shows the same information. Slack is the only supported alert destination.

To send alerts to Slack:

1. In Slack, create an incoming webhook for the channel you want: create a Slack app (api.slack.com/apps) with
   **Incoming Webhooks** turned on, add a webhook to your workspace for that channel, and copy its URL
   (`https://hooks.slack.com/services/...`).
2. In the Worker's settings, under the top-level **Variables and Secrets**, add a **Secret** named
   `SLACK_WEBHOOK_URL` with that URL, and deploy.
3. Open `https://example.com/__malanta/status` and click **Send a test alert to Slack**. The message should
   appear in the channel within seconds; if it doesn't, the page shows Slack's answer.

## What it doesn't cover

Cloudflare's Forward action, which the integration is built on, has limits that also apply to Malanta:

- **HTTPS is checked only when Gateway decrypts it** (TLS decryption on). Plain HTTP is always checked.
- **Do Not Inspect policies:** traffic they match skips the Worker.
- **WebSocket connections and proxy `CONNECT` tunnels** go straight to their destination without reaching the
  Worker, so a `wss://` connection to a flagged domain isn't blocked by this integration.
- **Only the first matching Forward policy runs.** If you have another Forward policy that matches before the
  Malanta policy, the Malanta Worker doesn't run for that traffic. The setup tool warns about this.
- **Traffic that doesn't reach Gateway's HTTP filtering** (devices without WARP, or apps that pin their own
  certificates and are excluded from inspection) isn't covered.
- **Some AI assistants' own services** skip the Worker, for the reason below.

Blocking at the DNS level covers what Forward can't. Ask Malanta about the DNS option for Cloudflare Gateway.

### Streaming apps and AI assistants

Gateway's Forward path currently holds each request and response body until it is complete, and fails a response
that pauses for more than 30 seconds with HTTP 500. Apps that stream, AI assistants above all, then show answers
all at once at the end or time out.

So the policy skips the services of these AI assistants, identified by Cloudflare's application catalog (which
keeps their domains current): ChatGPT, Microsoft Copilot (both editions), Google Gemini, Perplexity, Claude,
Cursor, Windsurf and GitHub Copilot. Only those vendors' own services are skipped. Any other domain an assistant,
or an agent it runs on the device, connects to still goes through the Worker and is blocked or warned on as usual.
If you have Cloudflare's recommended Do Not Inspect policy (the "Do Not Inspect" application type), some of these
services already skip the Worker through it.

If another app misbehaves the same way (a response that arrives only at the end, or a request that times out),
add its domain to `Malanta allow list`.

## False positives and the allow list

If a site your users need is blocked or warned on:

1. Add its domain to **`Malanta allow list`** (Zero Trust > Reusable components > Lists > `Malanta allow list` >
   edit, add the entry, then **Save**). An entry covers the domain and all its subdomains, not other domains
   (`wikipedia.org` doesn't cover `wikimedia.org`), and takes effect within about a minute. Allow-listed
   requests never reach the Worker.
2. Report it to Malanta at support@malanta.ai with the site, the reference and the time shown on the block
   page, so Malanta can correct the feed. A corrected indicator reaches your Worker with the next daily update.

## Updates

Once a day the Worker checks whether a newer version of the `@malanta/cloudflare` package exists (it fetches
only the version number from the npm registry). When one does, it alerts once and the status page shows it.

- **Deploy button installs:** Workers Builds deploys with an API token the Deploy page created for it,
  `malanta-inline build token` (Workers permissions only; it can't change Gateway). If update builds ever fail
  with an authentication error, regenerate it in Worker > Settings > Build. Your copy of the template pins the
  package to an exact version and includes a
  Dependabot configuration, so each release becomes a pull request in your repository. Dependabot offers a
  release 2 days after it is published (a safety window: a bad release that is pulled never reaches you), then
  within its weekly check, or at once with Insights > Dependency graph > Dependabot > Check for updates. Merging
  it deploys the update through Workers Builds; nothing changes until you merge. For an urgent fix, Malanta will
  tell you; set the new version in `package.json` yourself.
- **Command-line installs:** run `npx @malanta/cloudflare@latest upgrade` with a token as in Step 1,
  option B. It keeps your settings, secrets, data and schedule.

Some releases also change the policy (0.1.6 added the AI-assistant exclusion). Updates deploy only the Worker, so
run `npx @malanta/cloudflare@latest setup` with a token as in Step 2: it shows what it would change, and
`--apply` makes the change. It keeps the policy's users, devices, order and on/off state.

Every push to your repository's `main` branch deploys to the Worker that sees your users' traffic, so protect it
in GitHub (Settings > Branches): require a pull request before merging, require the **Workers Builds** check to
pass, and block force pushes. (Branch protection on private repositories needs a paid GitHub plan.)

To roll back, deploy the previous version from the Worker's Deployments page. To turn the version check
off, set the variable `UPDATE_CHECK` to `off`.

## Troubleshooting

**The self-test shows the normal example.com page.**
- Is the policy enabled, and is it after (not blocked by) a policy that ends evaluation earlier, such as an
  Allow or Do Not Inspect policy that matches example.com?
- Is TLS decryption on, and is the device's traffic going through Gateway (WARP connected)?
- Is example.com on the allow list? Test on another site you can reach: `https://<site>/__malanta/test-block`.

**The status page says the index is not built yet.** The first load starts within 15 minutes of deployment.
If it doesn't, check that `MALANTA_API_KEY` is set (Worker > Settings > Variables and Secrets) and look for
errors in the Worker's logs.

**Requests fail with a Gateway error.** Gateway blocks requests if the Worker itself fails, which the
Worker is built never to do. Disable the policy to restore traffic, and contact Malanta with the time.

## Uninstall

Do it in this order: Gateway blocks requests if a Forward policy still points at a Worker that no longer exists.

1. In Gateway's HTTP policies, turn off **`Malanta Pre-Attack Intelligence & Prevention (HTTP inline)`**, then
   delete it. Wait a minute for the change to take effect.
2. Delete the list **`Malanta allow list`** (Zero Trust > Reusable components > Lists).
3. Delete the Worker **`malanta-inline`** and its KV namespace. Deleting the Worker leaves its Workflow behind:
   delete **`malanta-feed-load`** under Compute > Workflows, in its menu **View settings > Delete Workflow**.
4. If you used the Deploy button:
   - delete the API token Workers Builds created for it, **`malanta-inline build token`** (My Profile > API Tokens);
   - optionally, delete your copy of the template repository, and remove Cloudflare's GitHub app from it
     (GitHub > Settings > Applications).
5. Delete any API token you created for setup, if you haven't already.
