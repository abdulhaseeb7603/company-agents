// Opt-in Docker test. Uses a new project and local fake inference, never a mailbox.
import { execFile } from "node:child_process";
import { promisify, stripVTControlCharacters } from "node:util";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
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
  JSON.parse(await readFile(join(cwd, ".company-agents/runtime.json"), "utf8"))
    .state;
const marker = "local-worker-" + name;
const server = createServer(async (req, res) => {
  for await (const _ of req) {
  } // drain the request before replying
  const message = { role: "assistant", content: marker };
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
  await run(
    "docker",
    "compose",
    "up",
    "-d",
    "--force-recreate",
    "--wait",
    "paperclip",
  );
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
  await run(process.execPath, cli, "office", "--snapshot", "office.json");
  const office = JSON.parse(await readFile(join(cwd, "office.json"), "utf8"));
  assert.equal(office.board, true);
  assert.equal(office.agents.length, 5);
  const displayed = office.tasks.find((t) => t.id === issue.id);
  assert.equal(displayed?.slug, "sales");
  assert.equal(displayed?.status, "done");
  assert.ok(displayed.comments.some((m) => m.body.includes(marker)), "Office missing worker result");
  console.log(
    "Fresh install, repeat init, five schedules, live Paperclip, Rust issue and office report passed.",
  );
} catch (error) {
  // Never dump secrets or customer records. This test owns the entire synthetic project.
  console.error("Stack smoke failed:", String(error.message).slice(-1000));
  if (started) {
    const logs = await run(
      "docker",
      "compose",
      "logs",
      "--no-color",
      "--tail",
      "100",
      "paperclip",
    ).catch(() => null);
    if (logs) {
      const diagnostic = stripVTControlCharacters(logs.stdout + logs.stderr)
        .split("\n")
        .filter(
          (line) =>
            !/secret|key\s*[=:]|token|password|invite|claim|cookie|bearer|authorization/i.test(
              line,
            ),
        )
        .map((line) =>
          line
            .replace(/https?:\/\/\S+|[A-Za-z0-9_+-]{32,}/g, "[redacted]")
            .slice(0, 280),
        )
        .slice(-40);
      console.error(diagnostic.join("\n"));
    }
  }
  process.exitCode = 1;
} finally {
  server.close();
  if (started)
    await run(
      "docker",
      "compose",
      "-p",
      name,
      "down",
      "--volumes",
      "--remove-orphans",
    ).catch(() => {
      console.warn(
        "Check temporary project",
        name,
        "for stopped services or volumes.",
      );
    });
  await rm(cwd, { recursive: true, force: true });
}
