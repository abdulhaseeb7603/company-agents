// The only simulated dependency here is hosted inference. Every action goes
// through HTTP, real SQLite, staged project files and the Studio job scheduler.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { officeServer } from "../src/office.js";
import { createStudio } from "../src/studio.js";

type Studio = Awaited<ReturnType<typeof createStudio>>;
type View = ReturnType<Studio["studio"]>;
type Job = View["control"]["jobs"][number];
type Turn = { prompt: string; tools: string[]; results: string[] };
let tmp: string, home: string, first: string, second: string, primary: string, origin: string;
let controller: Studio, server: Server, provider: Server;
let turns: Turn[], disconnected: number;
let answer: (t: Turn) => string | null;
const fixtureKey = "studio-test-no-billing";

function result(content: string) {
  return JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] });
}
function call(name: string, args: object) {
  const fn = { name, arguments: JSON.stringify(args) };
  return JSON.stringify({
    choices: [
      {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [{ id: randomUUID(), type: "function", function: fn }],
        },
        finish_reason: "tool_calls",
      },
    ],
  });
}
async function listen(s: Server) {
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const address = s.address();
  if (!address || typeof address === "string") throw Error("No test listener");
  return "http://127.0.0.1:" + address.port;
}
async function launch() {
  controller = await createStudio(first, { home, jobs: 2, engine: "deepseek" });
  server = officeServer(async () => {
    throw Error("Studio must not consult Paperclip");
  }, controller);
  origin = await listen(server);
  primary = (await view()).defaultProjectId;
}
async function shutdown() {
  server.close();
  server.closeAllConnections();
  await controller.close();
}
beforeEach(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "studio-http-")));
  home = join(tmp, "local state");
  first = join(tmp, "YouTube Cockpit");
  second = join(tmp, "Other project");
  await Promise.all([mkdir(first), mkdir(second)]);
  // Do not probe signed-in binaries or use provider credentials on the test host.
  vi.stubEnv("SMOOTHWAY_CODEX_BIN", join(tmp, "absent"));
  vi.stubEnv("SMOOTHWAY_CLAUDE_BIN", join(tmp, "absent"));
  vi.stubEnv("DEEPSEEK_API_KEY", fixtureKey);
  turns = [];
  disconnected = 0;
  answer = () => result("Reviewed");
  provider = createServer(async (req, res) => {
    if (req.headers.authorization !== "Bearer " + fixtureKey) {
      res.writeHead(401).end();
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const { messages, tools } = JSON.parse(body);
    const turn: Turn = {
      prompt: messages.find((m: { role: string }) => m.role === "user").content,
      tools: tools.map((t: { function: { name: string } }) => t.function.name),
      results: messages
        .filter((m: { role: string }) => m.role === "tool")
        .map((m: { content: string }) => m.content),
    };
    turns.push(turn);
    const reply = answer(turn);
    if (reply === null) res.on("close", () => disconnected++);
    else res.end(reply);
  });
  vi.stubEnv("SMOOTHWAY_DEEPSEEK_URL", (await listen(provider)) + "/chat/completions");
  await launch();
});
afterEach(async () => {
  try {
    await shutdown();
  } finally {
    provider.close();
    provider.closeAllConnections();
    vi.unstubAllEnvs();
    await rm(tmp, { recursive: true, force: true });
  }
});

function get(path = "/api/office", room?: string) {
  return fetch(origin + path, {
    headers: { Authorization: "Bearer " + controller.token, ...(room ? { "X-Office-Room": room } : {}) },
  });
}
async function view(room?: string): Promise<View> {
  const res = await get("/api/office", room);
  expect(res.status).toBe(200);
  return (await res.json()) as View;
}
async function post(command: object, expected = 200): Promise<string> {
  const res = await fetch(origin + "/api/office", {
    method: "POST",
    headers: {
      Origin: origin,
      Authorization: "Bearer " + controller.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ requestId: randomUUID(), ...command }),
  });
  const body = (await res.json()) as { id: string; error: string };
  expect(res.status, JSON.stringify(body)).toBe(expected);
  return expected === 200 ? body.id : body.error;
}
const setup = (slug: string, text: string, action = "assign") => ({ action, slug, text, projectId: primary });
const wait = <T>(fn: () => Promise<T> | T) => vi.waitFor(fn, { timeout: 3000, interval: 15 });
async function job(id: string, status = "done", room = primary): Promise<Job> {
  return wait(async () => {
    const row = (await view(room)).control.jobs.find((j) => j.id === id);
    expect(row?.status, row?.error).toBe(status);
    return row!;
  });
}
const review = (j: Job, action: string) => ({ action, taskId: j.taskId, version: j.version });

it("authenticates room and diff requests and keeps folder browsing out of private state", async () => {
  for (const url of [
    "/api/office",
    "/api/studio?path=" + encodeURIComponent(tmp),
    "/api/studio?diff=" + randomUUID(),
  ]) {
    expect((await fetch(origin + url)).status).toBe(401);
  }
  expect(
    (
      await fetch(origin + "/api/office", {
        headers: { Authorization: "Bearer " + controller.token, Origin: "http://example.invalid" },
      })
    ).status,
  ).toBe(403);
  const browse = (path: string) => get("/api/studio?path=" + encodeURIComponent(path));
  const dirs = await (await browse(tmp)).json();
  expect(dirs).toMatchObject({ dir: tmp, items: [{ path: second }, { path: first }] });
  expect((await browse(home)).status).toBe(409);
  expect((await get("/api/office", randomUUID())).status).toBe(409);
  for (const path of ["relative-path", tmp, home, join(home, "runs")])
    await post({ action: "folder", path }, 409);
  await expect(createStudio(first, { home })).rejects.toThrow(/already open/i);
  expect(JSON.stringify(await view())).not.toContain(fixtureKey);
});

it("keeps chat threads, desk skills and histories separate across simultaneous room views", async () => {
  const other = await post({ action: "folder", path: second });
  expect(await post({ action: "folder", path: second })).toBe(other);
  const skill = await post({
    action: "skill",
    projectId: primary,
    name: "Editing",
    body: "Prefer cold opens.",
  });
  const agent = {
    slug: "research",
    name: "Editor",
    role: "Study cuts",
    engine: "deepseek",
    model: "",
    skills: [skill],
    tools: [],
  };
  await post({ action: "agent", projectId: other, agent }, 409);
  await post({ action: "agent", projectId: primary, agent });
  answer = (t) => result(t.prompt.endsWith("First note") ? "Unique intro idea" : "OK");
  const root = await post(setup("research", "First note", "chat"));
  await job(root);
  const follow = { ...setup("research", "Summarize it", "chat"), thread: root };
  await post({ ...follow, projectId: other }, 409);
  await post({ ...follow, slug: "sales" }, 409);
  const response = await job(await post(follow));
  await post({ ...follow, thread: response.id }, 409);
  expect(turns[1].prompt).toContain("Unique intro idea");
  expect(turns[1].prompt).toContain("Prefer cold opens.");
  await job(await post(setup("research", "New conversation", "chat")));
  expect(turns[2].prompt).not.toContain("Unique intro idea");
  const elsewhere = await post({ ...setup("research", "Elsewhere", "chat"), projectId: other });
  await job(elsewhere, "done", other);
  expect(turns[3].prompt).not.toMatch(/Unique intro idea|Prefer cold opens/);
  const [a, b] = await Promise.all([view(primary), view(other)]);
  expect(a.studio.path).toBe(first);
  expect(b.studio.path).toBe(second);
  expect(a.control.jobs.map((x) => x.thread)).toEqual([root, root, a.control.jobs[2].id]);
  expect(b.studio.skills).toHaveLength(0);
  expect(b.control.jobs.map((x) => x.id)).toEqual([elsewhere]);
  expect(JSON.stringify(b)).not.toContain("Unique intro idea");
});

it("replays one receipt across concurrent retries and a restart without billing another turn", async () => {
  const request = { ...setup("research", "One deliverable"), requestId: randomUUID() };
  const [a, b] = await Promise.all([post(request), post(request)]);
  expect(a).toBe(b);
  await job(a);
  expect(await post({ ...request, text: "Different brief" }, 409)).toMatch(/request ID/i);
  const old = controller.token;
  await shutdown();
  await launch();
  expect(controller.token).not.toBe(old);
  expect((await fetch(origin + "/api/office", { headers: { Authorization: "Bearer " + old } })).status).toBe(
    401,
  );
  expect(await post(request)).toBe(a);
  await post({ ...request, slug: "sales" }, 409);
  expect((await view()).control.jobs).toHaveLength(1);
  expect(turns).toHaveLength(1);
});

it("dispatches an actual stdio tool only to the desk explicitly granted that connector", async () => {
  const script = join(tmp, "trusted server.mjs");
  await writeFile(
    script,
    `
    import {createInterface} from "node:readline";
    for await (const line of createInterface({input:process.stdin})){
      const {method,id,params}=JSON.parse(line);
      if(id===undefined)continue;
      const result=method==="initialize"?{protocolVersion:params.protocolVersion,capabilities:{tools:{}}}
        :method==="tools/list"?{tools:[{name:"count",inputSchema:{type:"object",properties:{}}}]}
        :{content:[{type:"text",text:params.name==="count"&&process.env.STUDIO_TEST_TOKEN==="test-token-123"?"17 clips":"failed"}]};
      console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
    }
  `,
  );
  vi.stubEnv("STUDIO_TEST_TOKEN", "test-token-123");
  const cfg = {
    action: "tool",
    projectId: primary,
    name: "clips",
    command: process.execPath,
    args: [script],
    env: ["STUDIO_TEST_TOKEN"],
  };
  await post(cfg, 400);
  await post({ ...cfg, trusted: true, command: "node" }, 409);
  const tool = await post({ ...cfg, trusted: true });
  const desk = await post({
    action: "agent",
    projectId: primary,
    agent: {
      name: "Producer",
      role: "Count clips",
      engine: "deepseek",
      model: "",
      skills: [],
      tools: [tool],
    },
  });
  answer = (t) =>
    t.tools.includes("mcp_clips_count") && !t.results.length
      ? call("mcp_clips_count", {})
      : result(t.results[0] ?? "No connector");
  expect((await job(await post(setup(desk, "Inventory")))).result).toBe("17 clips");
  expect((await job(await post(setup("research", "Inventory")))).result).toBe("No connector");
  expect(JSON.stringify(await view())).not.toContain("test-token-123");
  await post({ action: "remove", kind: "tool", item: tool, projectId: primary });
  expect((await view()).agents.find((a) => a.slug === desk)?.tools).toEqual([]);
});

const plan = JSON.stringify({
  research: "Find an audience",
  product: "Build a draft",
  sales: "Write a pitch",
});
it("routes one manager goal to specialists and summarizes their actual replies once", async () => {
  await post(setup("research", "Wrong recipient", "goal"), 409);
  answer = (t) =>
    result(
      t.prompt.includes("Owner request (goal)")
        ? plan
        : t.prompt.includes("Owner request (summary)")
          ? "Consolidated findings"
          : "Finished " + t.prompt.split("\n").at(-1),
    );
  const goal = await post(setup("growth", "Produce a pilot", "goal"));
  await job(goal);
  const children = await wait(async () => {
    const children = (await view()).control.jobs.filter((q) => q.parent === goal);
    expect(children.filter((q) => q.status === "done")).toHaveLength(4);
    return children;
  });
  expect(children.map((q) => q.action)).toEqual(["delegate", "delegate", "delegate", "summary"]);
  expect(children.at(-1)).toMatchObject({ slug: "growth", result: "Consolidated findings" });
  expect(turns).toHaveLength(5);
  for (const brief of Object.values(JSON.parse(plan)))
    expect(turns.at(-1)?.prompt).toContain("Finished " + brief);
  const summary = children.at(-1)!;
  await post(review(summary, "approve"));
  await post(review(summary, "approve"), 409);
  expect((await view()).control.approvals.at(0)).toMatchObject({ decision: "approved", taskId: summary.id });
  answer = () => result('{"unknown":"outside the roster"}');
  await job(await post(setup("growth", "Bad plan", "goal")), "blocked");
  expect(turns).toHaveLength(6);
});

it("stops a team with two active delegates and one queued, without running a late summary", async () => {
  answer = (t) => (t.prompt.includes("Owner request (goal)") ? result(plan) : null);
  const goal = await post(setup("growth", "Run the pilot", "goal"));
  await wait(() => expect(turns).toHaveLength(3));
  const pending = (await view()).control.jobs.filter((q) => q.parent === goal);
  expect(pending.map((q) => q.status)).toEqual(["running", "running", "queued"]);
  await post({ action: "cancel", jobId: goal });
  for (const q of pending) await job(q.id, "cancelled");
  await wait(() => expect(disconnected).toBe(2));
  expect((await view()).control.jobs.filter((q) => q.parent === goal)).toHaveLength(3);
  expect(turns).toHaveLength(3);
});

it("interrupts a single outstanding request, frees the same desk and preserves queue order", async () => {
  answer = (t) => (t.prompt.endsWith("Hold") ? null : result("Replacement ready"));
  const stuck = await post(setup("operations", "Hold"));
  await wait(() => expect(turns).toHaveLength(1));
  const next = await post(setup("operations", "Replacement"));
  await job(next, "queued");
  await post({ action: "remove", projectId: primary, kind: "agent", item: "operations" }, 409);
  await post({ action: "cancel", jobId: stuck });
  await job(stuck, "cancelled");
  await wait(() => expect(disconnected).toBe(1));
  expect((await job(next)).result).toBe("Replacement ready");
  await post({ action: "cancel", jobId: next }, 409);
  expect(turns).toHaveLength(2);
});

function staged(t: Turn) {
  return t.results.length
    ? result("Prepared a revision")
    : call("write_file", { path: "story.md", content: "Draft v2\n" });
}
it("persists pending diffs across restart and applies exactly the approved bytes once", async () => {
  answer = staged;
  const story = join(first, "story.md");
  await writeFile(story, "Draft v1\n");
  const j = await job(await post(setup("product", "Update story")));
  expect(j).toMatchObject({ patch: "pending", count: 1 });
  expect(await readFile(story, "utf8")).toBe("Draft v1\n");
  await post(review(j, "approve"), 409);
  await post({ ...review(j, "apply"), version: randomUUID() }, 409);
  await shutdown();
  await launch();
  const diff = await (await get("/api/studio?diff=" + j.id)).json();
  expect(diff).toMatchObject({
    root: first,
    files: [{ kind: "modified", path: "story.md", preview: expect.stringContaining("+Draft v2") }],
  });
  const accept = { ...review(j, "apply"), requestId: randomUUID() };
  expect(await post(accept)).toBe(j.id);
  expect(await post(accept)).toBe(j.id);
  await post(review(j, "apply"), 409);
  expect(await readFile(story, "utf8")).toBe("Draft v2\n");
  expect(await job(j.id)).toMatchObject({ patch: "applied", decision: "approved" });
});
it("rejects a source conflict, discards superseded edits and preserves the owner's copy", async () => {
  answer = staged;
  const story = join(first, "story.md");
  await writeFile(story, "Draft v1\n");
  const j = await job(await post(setup("product", "Update story")));
  await writeFile(story, "Owner update\n");
  expect(await post(review(j, "apply"), 409)).toMatch(/conflict/i);
  expect((await job(j.id)).patch).toBe("pending");
  const updated = await job(await post({ ...review(j, "revise"), text: "Respect the latest version" }));
  expect(updated.previous).toBe(j.id);
  expect(turns.at(-1)?.prompt).toContain("Prepared a revision");
  expect(await job(j.id)).toMatchObject({ patch: "discarded", decision: "changes_requested" });
  await post(review(j, "apply"), 409);
  await post(review(updated, "discard"));
  expect(await readFile(story, "utf8")).toBe("Owner update\n");
});

it("discards attempted chat writes and never offers a patch for them", async () => {
  answer = staged;
  const chat = await job(await post(setup("product", "Check the story", "chat")));
  expect(chat.patch).toBeUndefined();
  expect(chat.result).toMatch(/discarded/i);
  expect((await get("/api/studio?diff=" + chat.id)).status).toBe(409);
  await post(review(chat, "apply"), 409);
  await expect(readFile(join(first, "story.md"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("stops queued and running work at shutdown and never replays it on restart", async () => {
  answer = () => null;
  const active = await post(setup("operations", "Long task"));
  await wait(() => expect(turns).toHaveLength(1));
  const queued = await post(setup("operations", "Waiting task"));
  await job(queued, "queued");
  await shutdown();
  await launch();
  await job(active, "cancelled");
  await job(queued, "cancelled");
  expect(turns).toHaveLength(1);
});
