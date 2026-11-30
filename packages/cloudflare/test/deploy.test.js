import { test } from "node:test";
import assert from "node:assert/strict";
import { deployConfig, deployWorker, DEFAULT_CRONS } from "../src/deploy.js";

test("deployConfig: a first deploy sets report-only; an upgrade sets no variables and keeps existing ones", () => {
  const first = deployConfig({ name: "malanta-inline", firstDeploy: true, entry: "/x/worker.js" });
  assert.equal(first.vars.MODE, "report-only"); assert.equal(first.keep_vars, true);
  assert.deepEqual(first.kv_namespaces, [{ binding: "VERDICTS" }]); // no ID: created, then inherited
  assert.deepEqual(first.workflows[0], { name: "malanta-feed-load", binding: "TAXII_LOAD", class_name: "FeedLoad" });
  const up = deployConfig({ name: "malanta-inline", firstDeploy: false, crons: ["*/15 * * * *", "30 3 * * *"] });
  assert.equal(up.vars, undefined); assert.deepEqual(up.triggers.crons, ["*/15 * * * *", "30 3 * * *"]);
});

const fakeApi = (exists, schedules = []) => async (_m, path) =>
  path.endsWith("/workers/scripts") ? (exists ? [{ id: "malanta-inline" }] : [])
    : path.endsWith("/schedules") ? { schedules: schedules.map((cron) => ({ cron })) } : null;

test("deployWorker: first deploy needs the API key and stores it; upgrade keeps the customer's cron times", async () => {
  await assert.rejects(deployWorker({ api: fakeApi(false), account: "a", run: () => ({ status: 0 }), log: () => {} }), /MALANTA_API_KEY/);
  const calls = [];
  const run = (args, opts = {}) => { calls.push({ args, input: opts.input }); return { status: 0 }; };
  const first = await deployWorker({ api: fakeApi(false), account: "a", apiKey: "k", run, log: () => {} });
  assert.equal(first.upgraded, false); assert.deepEqual(first.crons, DEFAULT_CRONS);
  assert.deepEqual(calls.map((c) => c.args.slice(0, 3)), [["deploy", "--config", calls[0].args[2]], ["secret", "put", "MALANTA_API_KEY"]]);
  assert.equal(calls[1].input, "k");
  calls.length = 0;
  const up = await deployWorker({ api: fakeApi(true, ["*/15 * * * *", "30 3 * * *"]), account: "a", run, log: () => {} });
  assert.equal(up.upgraded, true); assert.deepEqual(up.crons, ["*/15 * * * *", "30 3 * * *"]);
  assert.equal(calls.length, 1); // no secret change on upgrade
});
