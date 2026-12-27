// Opt-in Docker test. Uses a new project and local fake inference, never a mailbox.
import { execFile } from "node:child_process";
import { promisify, stripVTControlCharacters } from "node:util";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { strict as assert } from "node:assert";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { makeControls, officeReader } from "../dist/office.js";
import { ownerClient } from "../dist/paperclip/owner.js";

const cli = resolve("dist/index.js"),
  name = "venturetest" + randomBytes(8).toString("hex");
const env = {
  ...process.env,
  COMPANY_AGENTS_DEFAULTS: "1",
  COMPANY_AGENTS_MODEL: "qwen3:8b",
  COMPOSE_PROJECT_NAME: name,
};
delete env.COMPOSE_FILE;
const cwd = await mkdtemp(join(tmpdir(), "venture-stack-"));
const run = (cmd, ...args) =>
  promisify(execFile)(cmd, args, {
    cwd,
    env,
    maxBuffer: 10_000_000,
    timeout: 1200000,
  });
const api = "http://127.0.0.1:3100";
const state = async () =>
  JSON.parse(await readFile(join(cwd, ".company-agents/runtime.json"), "utf8")).state;
const marker = "local-worker-" + name;
let reviewedBoth = false;
let waiting = false;
let disconnected = false;
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (req.url === "/api/show") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ details: { format: "gguf" }, model_info: { "general.architecture": "qwen3" } }));
    return;
  }
  // Keep this model request open until the operator stops the running task.
  if (body.includes("Hold for interruption test")) {
    waiting = true;
    res.on("close", () => { disconnected = true; });
    return;
  }
  const plan = { research: "Compare pilot risks", product: "Define a pilot test" };
  let content = marker;
  if (body.includes("Delegate this goal")) content = JSON.stringify(plan);
  else if (body.includes("Brief the founder on the goal")) {
    reviewedBoth = body.includes(marker + "-research") && body.includes(marker + "-product");
    content = marker + "-summary";
  } else if (body.includes("Produce your part")) {
    content = marker + (body.includes(plan.research) ? "-research" : "-product");
  }
  const message = { role: "assistant", content };
  res.writeHead(200, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      model: "qwen3:8b",
      message,
      done: true,
      choices: [{ index: 0, message, finish_reason: "stop" }],
      usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
    }),
  );
});
let started = false;
try {
  await run("docker", "compose", "version");
  server.listen(11434, "127.0.0.1");
  await once(server, "listening");
  if (await fetch(api, { signal: AbortSignal.timeout(900) }).catch(() => null))
    throw Error("Need free port 3100");
  started = true;
  await run(process.execPath, cli, "init");
  const initial = await state();
  assert.equal(Object.keys(initial.agentMap).length, 5);
  assert.equal(Object.keys(initial.scheduled).length, 5);
  // Prove owner login and PostgreSQL data survive container replacement.
  await run("docker", "compose", "up", "-d", "--force-recreate", "--wait", "paperclip");
  await run(process.execPath, cli, "init");
  assert.deepEqual(await state(), initial);
  const client = await ownerClient(join(cwd, ".company-agents"));
  assert.equal((await client.listAgents(initial.companyId)).length, 5);
  const issue = await client.createIssue(initial.companyId, {
    title: "Local stack test",
    status: "todo",
    assigneeAgentId: initial.agentMap.sales,
    projectId: initial.projectId,
  });
  for (let i = 0; i < 120; i++) {
    const status = await client.issueStatus(issue.id);
    if (status.status === "done") break;
    assert.notEqual(status.status, "blocked");
    await pause(1000);
  }
  const comments = await client.comments(issue.id);
  assert.ok(
    comments.some((m) => m.body.includes(marker)),
    "ZeroClaw response missing",
  );
  const directory = join(cwd, ".company-agents");
  const read = officeReader(directory, "live");
  const office = await read();
  assert.equal(office.board, true);
  assert.equal(office.agents.length, 5);
  const displayed = office.tasks.find((t) => t.id === issue.id);
  assert.equal(displayed?.slug, "sales");
  assert.equal(displayed?.status, "done");
  assert.ok(
    displayed.comments.some((m) => m.body.includes(marker)),
    "Office missing worker result",
  );
  // Exercise actual Paperclip issue transitions and the Rust worker with
  // the local inference fixture. Reuse one session across every founder command.
  const controls = await makeControls(directory, read);
  const goal = await controls.submit({
    requestId: randomUUID(),
    action: "goal",
    slug: "growth",
    projectId: initial.projectId,
    text: "Plan a pilot with research and product. No external contact.",
  });
  for (let i = 0; i < 120; i++) {
    await controls.tick();
    const { jobs } = await controls.snapshot();
    const blocked = jobs.find((j) => j.status === "blocked");
    if (blocked) {
      const board = await read(true);
      const task = board.tasks.find((t) => t.id === blocked.taskId);
      const agent = board.agents.find((a) => a.slug === blocked.slug);
      throw Error("Blocked office job " + JSON.stringify({
        action: blocked.action, slug: blocked.slug, error: blocked.error, status: task?.status,
        agent: agent?.status, matched: task?.slug === blocked.slug,
        project: task?.projectId === blocked.projectId, comments: task?.comments.length,
        chain: jobs.map((j) => j.action + "/" + j.status),
      }));
    }
    if (jobs.some((j) => j.action === "summary" && j.status === "done")) break;
    await pause(1000);
  }
  const { jobs } = await controls.snapshot();
  const children = jobs.filter((j) => j.parent === goal.id);
  assert.equal(children.filter((j) => j.action === "delegate" && j.status === "done").length, 2);
  const summary = children.find((j) => j.action === "summary" && j.status === "done");
  assert.ok(summary?.result?.includes(marker + "-summary"), "Manager response missing");
  assert.ok(reviewedBoth, "Manager did not receive both specialist reports");
  const report = (await read()).tasks.find((t) => t.id === summary.taskId);
  assert.ok(report?.version);
  await controls.submit({
    requestId: randomUUID(),
    action: "approve",
    taskId: report.id,
    version: report.version,
  });
  assert.equal((await controls.snapshot()).approvals.at(-1)?.decision, "approved");
  const submit = (text) => controls.submit({
    requestId: randomUUID(), action: "assign", slug: "operations", projectId: initial.projectId, text,
  });
  const interrupted = await submit("Hold for interruption test");
  for (let i = 0; i < 60 && !waiting; i++) {
    await controls.tick();
    await pause(500);
  }
  assert.ok(waiting, "Worker did not reach the waiting model");
  await controls.submit({ requestId: randomUUID(), action: "cancel", jobId: interrupted.id });
  const current = async (id) => (await controls.snapshot()).jobs.find((j) => j.id === id);
  for (let i = 0; i < 30; i++) {
    await controls.tick();
    if (disconnected && (await current(interrupted.id)).status === "cancelled") break;
    await pause(500);
  }
  const stopped = await current(interrupted.id);
  assert.equal(stopped.status, "cancelled");
  assert.equal(disconnected, true, "ZeroClaw model request still connected after stop");
  const replacement = await submit("Give one launch criterion");
  for (let i = 0; i < 60; i++) {
    await controls.tick();
    if ((await current(replacement.id)).status === "done") break;
    await pause(500);
  }
  assert.equal((await current(replacement.id)).status, "done");
  assert.equal((await client.issueStatus(stopped.taskId)).status, "cancelled");
  const budget = await client.request("/api/companies/" + initial.companyId + "/budgets/overview");
  const policies = budget.policies.filter((p) => Object.values(initial.agentMap).includes(p.scopeId));
  assert.equal(policies.length, 5);
  assert.ok(policies.every((p) => p.unpricedUsagePolicy === "block" && p.hardStopEnabled && !p.unpricedEventCount),
    "Local fixture must leave budget guards on and record no unpriced events");
  console.log(
    "Fresh install, repeat init, five schedules, Rust jobs, delegation, founder approval and live interruption passed.",
  );
} catch (error) {
  // Never dump secrets or customer records. This test owns the entire synthetic project.
  console.error("Stack smoke failed:", String(error.message).slice(-1000));
  if (started) {
    const logs = await run("docker", "compose", "logs", "--no-color", "--tail", "100", "paperclip").catch(
      () => null,
    );
    if (logs) {
      const diagnostic = stripVTControlCharacters(logs.stdout + logs.stderr)
        .split("\n")
        .filter(
          (line) => !/secret|key\s*[=:]|token|password|invite|claim|cookie|bearer|authorization/i.test(line),
        )
        .map((line) => line.replace(/https?:\/\/\S+|[A-Za-z0-9_+-]{32,}/g, "[redacted]").slice(0, 280))
        .slice(-40);
      console.error(diagnostic.join("\n"));
    }
  }
  process.exitCode = 1;
} finally {
  server.close();
  server.closeAllConnections();
  if (started)
    await run("docker", "compose", "-p", name, "down", "--volumes", "--remove-orphans").catch(() => {
      console.warn("Check temporary project", name, "for stopped services or volumes.");
    });
  await rm(cwd, { recursive: true, force: true });
}
