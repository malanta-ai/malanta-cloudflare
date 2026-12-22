// Malanta Pre-Attack Intelligence & Prevention for Cloudflare Gateway: the Worker entry.
// Gateway calls GatewayMiddleware.handle() for HTTP requests the Forward policy selects; the Worker checks the
// host against its in-memory index of Malanta's feed and blocks, warns or passes.
// Rules: never throw (Gateway fails closed), fail open on our own errors, log every match.
// The feed loads run in the FeedLoad Workflow, started by scheduled() (schedule.js), watched by health.js.
import { WorkerEntrypoint } from "cloudflare:workers";
import { indexState, loadIndex, refreshIndex, decideIndex } from "./index-store.js";
import { renderPage, renderStatus, renderNotice } from "./pages.js";
import { onSchedule, readLoadState } from "./schedule.js";
import { forwarder, withoutBodyForHead, closedWhileForwarded, notStored } from "./forward.js";
import { modeOf, chooseAction } from "./mode.js";
import { runHealth, assessHealth, notify, sendTestAlert, slackWebhook, FAILURE_KEY, FIRST_KEY } from "./health.js";
import { checkForUpdate, compareVersions, LATEST_KEY } from "./update.js";
import { VERSION } from "./version.js";
import { logoSvg, fonts } from "./brand-assets.js";
import { FeedLoad } from "./workflow.js";
// TaxiiLoad: an earlier name of FeedLoad, kept for deployments that bind it.
export { FeedLoad, FeedLoad as TaxiiLoad };

const ACK_COOKIE = "__malanta_ack";
const CONTINUE_PATH = "/__malanta/continue";
// Reserved paths the Worker answers on any site, for users behind the customer's Gateway:
// the self-test pages (no real block; they work in every mode) and the status page.
const TEST_BLOCK_PATH = "/__malanta/test-block";
const TEST_WARN_PATH = "/__malanta/test-warn";
const STATUS_PATH = "/__malanta/status";
const TEST_ALERT_PATH = "/__malanta/test-alert"; // POST, from the status page's button
const ACK_SECONDS = 3600;

export class GatewayMiddleware extends WorkerEntrypoint {
  async handle(request, context, next) {
    const started = Date.now();
    let url, host;
    try {
      url = new URL(request.url);
      host = (context.host || url.hostname).toLowerCase();
    } catch (err) {
      log({ event: "error", stage: "parse", error: String(err) });
      return next(request);
    }
    const pass = forwarder(next);
    let res;
    try {
      res = await this.route(request, context, url, host, started, pass);
    } catch (err) {
      // A connection that closed while the site had the request (the app gave up, or the link dropped) is not a
      // Worker failure: logged as "forward_closed", with Gateway's message.
      const closed = pass.forwarded && closedWhileForwarded(err);
      log({ event: closed ? "forward_closed" : "error", stage: "handle", host, forwarded: pass.forwarded,
            error: closed ? String(err && err.message || err) : String(err && err.stack || err) });
      res = pass.recover(request);
    }
    // Gateway requires responses to HEAD requests without a body; responses from the site are left as they are.
    return pass.forwarded ? res : withoutBodyForHead(request, res);
  }

  async route(request, context, url, host, started, pass) {
    if (url.pathname === CONTINUE_PATH) return await this.acknowledge(request, url, host);
    const { mode, invalid } = modeOf(this.env);
    if (url.pathname === TEST_BLOCK_PATH || url.pathname === TEST_WARN_PATH) {
      const kind = url.pathname === TEST_BLOCK_PATH ? "block" : "warn";
      log({ event: "self_test", host, kind, user: await safeEmail(context), mode, version: this.version() });
      const d = pageData(this.env, host, { ref: "TEST" }, { test: { mode }, continueLink: "/" });
      return htmlResponse(kind === "block" ? 403 : 200, renderPage(kind, d, brandAssets()));
    }
    if (url.pathname === STATUS_PATH || url.pathname === TEST_ALERT_PATH) {
      const user = await safeEmail(context);
      const admins = (this.env.ADMIN_EMAILS || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
      if (admins.length && !admins.includes((user || "").toLowerCase())) return pass.forward(request);
      if (url.pathname === TEST_ALERT_PATH) return await this.testAlert(request, host, user);
      log({ event: "status_view", host, user, version: this.version() });
      const st = await this.status(mode, invalid);
      if (url.searchParams.get("format") === "json") {
        return new Response(JSON.stringify(st, null, 2), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
      }
      return htmlResponse(200, renderStatus(st, brandAssets()));
    }

    const match = await this.lookupIndex(host, url.pathname, started);
    if (match === TIMEOUT) return pass.forward(request);
    return await this.act(request, url, host, match, mode, context, started, (r) => pass.forward(r));
  }

  // The status page's "Send a test alert" button posts here. Only a POST from the same site counts, so another
  // page can't make a user's browser send alerts; and at most one test alert a minute.
  async testAlert(request, host, user) {
    const origin = request.headers.get("origin");
    if (request.method !== "POST" || (origin && new URL(origin).host.toLowerCase() !== host)) {
      return htmlResponse(405, renderNotice("Test alert", "Use the button on the status page to send a test alert.", false, brandAssets()));
    }
    const r = await sendTestAlert(this.env, new Date(), user);
    log({ event: "test_alert", host, user, sent: r.sent, error: r.error || null });
    return htmlResponse(r.sent ? 200 : 502, renderNotice("Test alert",
      r.sent ? "Sent. Check your Slack channel for the message." : `Not sent: ${r.error}.`, r.sent, brandAssets()));
  }

  // The gate: the first request in a Worker copy starts the index load; requests arriving meanwhile wait
  // on the same load up to INDEX_WAIT_MS, then fail open while the load carries on for later requests.
  async lookupIndex(host, path, started) {
    let st = indexState();
    const cold = !st;
    if (!st) {
      const wait = Number(this.env.INDEX_WAIT_MS || 3000);
      const loaded = await withBudget(loadIndex(this.env, log), wait);
      if (loaded === TIMEOUT) {
        log({ event: "index_not_ready", host, waited: Date.now() - started, isolate: this.isolate() });
        this.ctx.waitUntil(loadIndex(this.env, log).catch((err) => log({ event: "error", stage: "index_load", error: String(err) })));
        return TIMEOUT;
      }
      st = loaded;
    } else {
      const refresh = refreshIndex(this.env, log, Number(this.env.INDEX_REFRESH_MS || 300_000));
      if (refresh) this.ctx.waitUntil(refresh);
    }
    const match = await decideIndex(st, host, path);
    if (cold) log({ event: "index_wait", host, waited: Date.now() - started, isolate: this.isolate() });
    return match;
  }

  // What the status page shows: the published index, the current load, this Worker copy, open problems.
  async status(mode, invalidMode = null) {
    const now = new Date();
    const { current, manifest, status } = await readLoadState(this.env);
    const [lastFailure, first, latest] = await Promise.all([
      this.env.VERDICTS.get(FAILURE_KEY, { type: "json" }), this.env.VERDICTS.get(FIRST_KEY),
      this.env.VERDICTS.get(LATEST_KEY, { type: "json" })]);
    const copy = indexState();
    const hours = (t) => Math.round((now - Date.parse(t)) / 360_000) / 10;
    return {
      mode,
      worker_version: this.version(),
      package_version: VERSION,
      latest_version: latest?.version && compareVersions(VERSION, latest.version) < 0 ? latest.version : null,
      index: manifest ? { version: manifest.version, built_at: manifest.built_at?.slice(0, 19).replace("T", " "),
                          age_hours: manifest.built_at ? hours(manifest.built_at) : null, partial: Boolean(manifest.partial),
                          pages: manifest.pages ?? null, block: manifest.block_count, warn: manifest.warn_count,
                          source: manifest.source || null } : null,
      load: current ? { id: current.id, mode: current.mode, started: current.started.slice(0, 19).replace("T", " "), status } : null,
      copy: copy ? { version: copy.version, partial: copy.partial } : null,
      problems: [
        ...(invalidMode === null ? [] : [{ kind: "mode_invalid",
          message: `MODE is "${invalidMode}", which isn't report-only, warn or enforce, so the Worker runs in report-only.` }]),
        ...assessHealth({ now, manifest, lastFailure, first, staleHours: Number(this.env.STALE_HOURS || 48) }),
      ],
      webhook: Boolean(slackWebhook(this.env)),
      checked_at: now.toISOString().slice(0, 19).replace("T", " "),
    };
  }

  isolate() {
    if (!globalThis.__malantaIsolate) globalThis.__malantaIsolate = crypto.randomUUID().slice(0, 8);
    return globalThis.__malantaIsolate;
  }

  // Errors propagate to handle(), whose recovery passes the request on at most once.
  async act(request, url, host, match, mode, context, started, next) {
    if (!match) {
      log({ event: "pass", host, path: url.pathname, ms: Date.now() - started, version: this.version(), isolate: this.isolate(),
            proto: context.networkProtocol, embedded: context.embeddedProtocols });
      return next(request);
    }

    const navigation = (request.headers.get("accept") || "").includes("text/html");
    const action = chooseAction(mode, match.tier, navigation);
    const acked = action === "warn" && (await this.hasValidAck(request, host));
    const user = await safeEmail(context);
    log({ event: "match", host, path: url.pathname, user, tier: match.tier, kind: match.kind,
          matched: match.value, ref: match.ref, mode, action: acked ? "warn-acknowledged" : action,
          categories: context.domainCategories, policy: context.policyId, ms: Date.now() - started,
          version: this.version(), proto: context.networkProtocol, embedded: context.embeddedProtocols });

    if (action === "block") return blockResponse(this.env, host, match, navigation);
    if (action === "warn" && !acked) return await this.warnResponse(host, url, match);
    if (!acked) return next(request);
    return notStored(await next(withoutAckCookie(request)));
  }

  version() {
    return this.env.CF_VERSION_METADATA?.id || null;
  }

  // The warn page links here. Sets a signed, host-scoped acknowledgement cookie and returns to the page.
  async acknowledge(request, url, host) {
    const to = url.searchParams.get("to") || "/";
    const exp = Number(url.searchParams.get("exp") || 0);
    const t = url.searchParams.get("t") || "";
    const safeTo = to.startsWith("/") && !to.startsWith("//") ? to : "/";
    const valid = exp > now() && t === (await sign(this.env, `continue|${host}|${safeTo}|${exp}`));
    if (!valid) {
      log({ event: "ack_rejected", host });
      return new Response("This link has expired. Go back and try again.", { status: 400 });
    }
    const until = now() + ACK_SECONDS;
    const value = `${until}.${await sign(this.env, `ack|${host}|${until}`)}`;
    log({ event: "ack", host, until });
    return new Response(null, {
      status: 302,
      headers: {
        location: safeTo,
        "set-cookie": `${ACK_COOKIE}=${value}; Path=/; Max-Age=${ACK_SECONDS}; Secure; HttpOnly; SameSite=Lax`,
        "cache-control": "no-store",
      },
    });
  }

  async hasValidAck(request, host) {
    const value = readCookie(request.headers.get("cookie"), ACK_COOKIE);
    if (!value) return false;
    const [until, sig] = value.split(".");
    return Number(until) > now() && sig === (await sign(this.env, `ack|${host}|${until}`));
  }

  async warnResponse(host, url, match) {
    const to = `${url.pathname}${url.search}`;
    const exp = now() + 600;
    const t = await sign(this.env, `continue|${host}|${to}|${exp}`);
    const link = `${CONTINUE_PATH}?to=${encodeURIComponent(to)}&exp=${exp}&t=${t}`;
    return htmlResponse(200, renderPage("warn", pageData(this.env, host, match, { continueLink: link }), brandAssets()));
  }
}

// Plain fetch() is not used by Gateway; it answers anything else so the Worker has no public behavior.
// scheduled() checks health and sends alerts (src/health.js), then starts the feed loads (src/schedule.js).
export default {
  async fetch() {
    return new Response("Not found", { status: 404 });
  },
  async scheduled(controller, env) {
    const now = new Date(controller.scheduledTime);
    try {
      const state = await readLoadState(env);
      await runHealth(env, now, state).catch((err) =>
        log({ event: "error", stage: "health", error: String(err && err.stack || err) }));
      await checkForUpdate(env, now, (s, p) => notify(env, s, p)).catch((err) =>
        log({ event: "error", stage: "update_check", error: String(err && err.stack || err) }));
      const r = await onSchedule(controller.cron, env, now, state);
      if (r.action !== "none") log({ event: "schedule", cron: controller.cron, ...r });
    } catch (err) {
      log({ event: "error", stage: "schedule", cron: controller.cron, error: String(err && err.stack || err) });
    }
  },
};

const TIMEOUT = Symbol("timeout");

function withBudget(promise, ms) {
  return Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(TIMEOUT), ms))]);
}

function blockResponse(env, host, match, navigation) {
  if (!navigation) return new Response(`Blocked by Malanta (${match.ref || "no reference"})\n`, { status: 403 });
  return htmlResponse(403, renderPage("block", pageData(env, host, match), brandAssets()));
}

function pageData(env, host, match, extra = {}) {
  return { host, ref: match.ref, time: new Date().toISOString().slice(0, 19).replace("T", " "),
           org: env.ORG_NAME, contact: env.SUPPORT_CONTACT, ...extra };
}

function brandAssets() {
  return { logoSvg, fonts };
}

function htmlResponse(status, html) {
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

// The warn page's links and acknowledgement cookies are signed with WARN_COOKIE_KEY if set, otherwise with
// a key derived from the customer's Malanta API key, so customers have no extra secret to manage.
async function sign(env, message) {
  const secret = env.WARN_COOKIE_KEY || `malanta-warn-ack-v1|${env.MALANTA_API_KEY || ""}`;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
  return btoa(String.fromCharCode(...mac)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function readCookie(header, name) {
  for (const part of (header || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

function withoutAckCookie(request) {
  const kept = (request.headers.get("cookie") || "").split(";").map((p) => p.trim())
    .filter((p) => p && !p.startsWith(`${ACK_COOKIE}=`)).join("; ");
  const headers = new Headers(request.headers);
  if (kept) headers.set("cookie", kept); else headers.delete("cookie");
  return new Request(request, { headers });
}

async function safeEmail(context) {
  try {
    const identity = await context.identity();
    return identity?.email || null;
  } catch {
    return null;
  }
}

function now() {
  return Math.floor(Date.now() / 1000);
}

function log(record) {
  console.log(JSON.stringify({ worker: "malanta", ts: new Date().toISOString(), ...record }));
}
