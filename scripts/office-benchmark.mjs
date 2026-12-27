// Run after building: node scripts/office-benchmark.mjs [agentCount] [slots] [path-to-dist]
// This measures real queue bookkeeping, SQLite and loopback HTTP. The Paperclip
// board and completions are deterministic fixtures. No provider calls or writes
// to company workspaces. Rounds count dispatch ticks, not model throughput.
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const count = Number(process.argv[2] ?? 300);
const slots = Number(process.argv[3] ?? 1);
assert(Number.isInteger(count) && count > 0 && count <= 1000);
assert(Number.isInteger(slots) && slots > 0 && slots <= 12);
const dist = resolve(process.argv[4] ?? "dist");
const { officeActions } = await import(pathToFileURL(join(dist, "office-actions.js")));
const { officeServer } = await import(pathToFileURL(join(dist, "office.js")));
const dir = await mkdtemp(join(tmpdir(), "office-bench-"));
let server;
try {
  const agents = Array.from({ length: count }, (_, i) => ({
    id: "agent-" + i,
    slug: "desk-" + i,
    name: "Employee " + i,
    role: "general",
    status: "idle",
    manager: i === 0 ? undefined : "desk-0",
  }));
  const config = {
    state: { companyId: "team", agentMap: Object.fromEntries(agents.map((a) => [a.slug, a.id])) },
    template: {
      agents: agents.map((a) => ({ slug: a.slug, goals: ["Review a report"], reportsTo: a.manager })),
    },
  };
  await writeFile(join(dir, "runtime.json"), JSON.stringify(config));
  const created = new Date().toISOString();
  const jobs = agents.map((a) => ({
    id: randomUUID(),
    slug: a.slug,
    projectId: "pilot",
    text: "Review a report",
    at: created,
    status: "queued",
    action: "assign",
  }));
  const db = new DatabaseSync(join(dir, "office.sqlite"));
  try {
    db.exec("CREATE TABLE office(company TEXT PRIMARY KEY,data TEXT NOT NULL)");
    db.prepare("INSERT INTO office VALUES('team',?)").run(
      JSON.stringify({ jobs, approvals: [], requests: {} }),
    );
  } finally {
    db.close();
  }
  let tasks = [];
  const issued = new Set();
  const read = async () => ({
    at: new Date().toISOString(),
    board: true,
    company: "Team",
    agents,
    projects: [{ id: "pilot", name: "Pilot" }],
    tasks: tasks.slice(-100),
  });
  const client = {
    async createIssue(company, spec) {
      assert.equal(company, "team");
      assert(!issued.has(spec.idempotencyKey));
      issued.add(spec.idempotencyKey);
      const id = "issue-" + issued.size;
      const slug = spec.assigneeAgentId.replace("agent-", "desk-");
      tasks.push({
        id,
        slug,
        projectId: "pilot",
        description: spec.description,
        title: spec.title,
        status: "todo",
        comments: [],
        version: "v1",
      });
      return { id };
    },
  };
  const office = officeActions(dir, read, async () => client, slots);
  const start = performance.now();
  let rounds = 0,
    peak = 0;
  while (issued.size < count) {
    const before = issued.size;
    await office.tick();
    const dispatched = issued.size - before;
    assert(dispatched > 0 && dispatched <= slots);
    rounds++;
    peak = Math.max(peak, dispatched);
    for (const task of tasks.slice(before)) {
      task.status = "done";
      task.version = "v2";
      task.comments = [{ at: created, body: "Synthetic report. ".repeat(60) }];
    }
  }
  await office.tick();
  const queueMs = Math.round(performance.now() - start);
  const snapshot = await office.snapshot();
  assert.equal(issued.size, count);
  assert.equal(snapshot.jobs.length, count);
  assert(snapshot.jobs.every((j) => j.status === "done" && j.result));
  const idleStart = performance.now();
  for (let i = 0; i < 100; i++) await office.tick();
  const idleMs = Math.round(performance.now() - idleStart);
  const token = randomUUID();
  server = officeServer(read, { token, snapshot: office.snapshot, submit: office.submit }).listen(
    0,
    "127.0.0.1",
  );
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/api/office";
  const headers = { Authorization: "Bearer " + token };
  const initial = await fetch(url, { headers });
  assert.equal(initial.status, 200);
  const initialBodyBytes = (await initial.arrayBuffer()).byteLength;
  const tag = initial.headers.get("etag");
  if (tag) headers["If-None-Match"] = tag;
  let idleBodyBytes = 0,
    unchanged = 0;
  const polls = 30;
  const pollStart = performance.now();
  for (let i = 0; i < polls; i++) {
    const response = await fetch(url, { headers });
    assert([200, 304].includes(response.status));
    if (response.status === 304) unchanged++;
    idleBodyBytes += (await response.arrayBuffer()).byteLength;
  }
  const pollMs = Math.round(performance.now() - pollStart);
  console.log(
    JSON.stringify({
      count,
      slots,
      peak,
      rounds,
      queueMs,
      idle100TicksMs: idleMs,
      initialBodyBytes,
      polls,
      unchanged,
      idleBodyBytes,
      pollMs,
    }),
  );
} finally {
  if (server) {
    server.close();
    await once(server, "close");
  }
  await rm(dir, { recursive: true, force: true });
}
