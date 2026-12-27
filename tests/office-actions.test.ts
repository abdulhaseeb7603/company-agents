import { randomUUID } from "node:crypto";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { officeActions, OfficeActionError } from "../src/office-actions.js";
import { ownerClient } from "../src/paperclip/owner.js";

vi.mock("../src/paperclip/owner.js", () => ({ ownerClient: vi.fn() }));

type View = Awaited<ReturnType<Parameters<typeof officeActions>[1]>>;
type Request = Parameters<Awaited<ReturnType<typeof ownerClient>>["createIssue"]>[1];
let dir: string, view: View, ctl: ReturnType<typeof officeActions>;
let requests: Request[];
const read = vi.fn(async (_force?: boolean) => structuredClone(view));

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "office-control-"));
  const roles = ["growth", "research", "product", "sales", "operations"];
  view = {
    agents: roles.map((slug, i) => ({
      id: "a" + i,
      slug,
      manager: i ? "growth" : undefined,
      status: "idle",
    })),
    projects: [
      { id: "pilot", name: "Pilot" },
      { id: "product", name: "Release" },
    ],
    tasks: [],
    board: true,
  };
  const config = {
    state: { companyId: "team", agentMap: Object.fromEntries(view.agents.map((a) => [a.slug, a.id])) },
    template: {
      agents: view.agents.map((a) => ({ slug: a.slug, reportsTo: a.manager, goals: ["Work on " + a.slug] })),
    },
  };
  await writeFile(join(dir, "runtime.json"), JSON.stringify(config));
  requests = [];
  const createIssue = vi.fn(async (company: string, spec: Request) => {
    expect(company).toEqual("team");
    expect(spec.idempotencyKey).toMatch(/^office-/);
    const existing = requests.findIndex((v) => v.idempotencyKey === spec.idempotencyKey);
    if (existing !== -1) return view.tasks[existing];
    requests.push(spec);
    const task = {
      id: "id" + requests.length,
      slug: view.agents.find((a) => a.id === spec.assigneeAgentId)!.slug,
      projectId: spec.projectId,
      status: "todo",
      title: spec.title,
      description: spec.description!,
      comments: [],
      version: "v1",
    };
    view.tasks.push(task);
    return task;
  });
  vi.mocked(ownerClient).mockResolvedValue({ createIssue } as unknown as Awaited<
    ReturnType<typeof ownerClient>
  >);
  ctl = officeActions(dir, read);
});
afterEach(async () => {
  vi.clearAllMocks();
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

function send(action = "assign", slug = "research", text = "Research buyers", projectId = "pilot") {
  return { action, slug, text, projectId, requestId: randomUUID() };
}
async function finish(body: string) {
  const task = view.tasks.at(-1)!;
  task.status = "done";
  task.version = "v2";
  task.comments.unshift({ body, at: new Date().toISOString() });
  await ctl.tick();
  return task;
}
function sign(taskId: string, action = "approve", version = "v2") {
  return { action, taskId, version, requestId: randomUUID() };
}

it("keeps turns private to the selected project, assistant, and conversation across restarts", async () => {
  const first = await ctl.submit(send("chat", "product", "What did the buyer say?"));
  await ctl.tick();
  expect(requests[0].description).toContain("[Office chat ");
  await finish("The buyer requested a matte finish.");
  const after = officeActions(dir, read);
  const follow = { ...send("chat", "product", "What was the finish?"), thread: first.id };
  await expect(after.submit({ ...follow, projectId: "product" })).rejects.toThrow(OfficeActionError);
  await expect(after.submit({ ...follow, slug: "sales" })).rejects.toThrow(OfficeActionError);
  await after.submit(follow);
  await after.tick();
  expect(requests[1].description).toContain("matte finish");
  expect(requests[1].description).toContain("What was the finish");
  await finish("Matte.");
  await after.submit(send("chat", "product", "What is the pilot?"));
  await after.tick();
  expect(requests[2].description).not.toMatch(/matte/i);
  if (process.platform !== "win32") expect((await stat(join(dir, "office.sqlite"))).mode & 0o777).toBe(0o600);
});

it("dispatches once for a retried command, queues behind busy desks, and resumes a lost response", async () => {
  const req = send();
  const [first, other] = await Promise.all([ctl.submit(req), ctl.submit(req)]);
  expect(other).toEqual(first);
  await expect(ctl.submit({ ...req, text: "Wrong" })).rejects.toThrow(OfficeActionError);
  view.agents[1].status = "running";
  await ctl.tick();
  expect(requests).toHaveLength(0);
  view.agents[1].status = "idle";
  const client = await ownerClient(dir);
  const submit = vi.mocked(client.createIssue);
  const create = submit.getMockImplementation()!;
  submit.mockImplementationOnce(async (...args) => {
    await create(...args);
    throw Error("network credentials");
  });
  await Promise.all([ctl.tick(), ctl.tick(), officeActions(dir, read).tick()]);
  expect(requests).toHaveLength(1);
  ctl = officeActions(dir, read);
  await ctl.tick();
  expect((await ctl.snapshot()).jobs[0]).toMatchObject({ id: first.id, status: "running", taskId: "id1" });
  await finish("Ready");
  expect(submit).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(await ctl.snapshot())).not.toContain("credentials");
});

it("validates assignments against the current roster and accepts reports only once per version", async () => {
  await expect(ctl.submit(send("assign", "ghost"))).rejects.toThrow(OfficeActionError);
  await expect(ctl.submit(send("assign", "sales", "ok", "outside"))).rejects.toThrow(OfficeActionError);
  await expect(ctl.submit(send("goal", "research"))).rejects.toThrow(OfficeActionError);
  await expect(ctl.submit(send("assign", "sales", " "))).rejects.toThrow(OfficeActionError);
  await expect(ctl.submit(send("assign", "sales", "a".repeat(3001)))).rejects.toThrow(OfficeActionError);
  await expect(ctl.submit({ ...send(), to: "other" })).rejects.toThrow(OfficeActionError);
  await ctl.submit(send());
  await ctl.tick();
  await expect(ctl.submit(sign("id1", "approve", "v1"))).rejects.toThrow(OfficeActionError);
  await finish("Needs further evidence.");
  await expect(ctl.submit(sign("id1", "approve", "v1"))).rejects.toThrow(OfficeActionError);
  const revise = { ...sign("id1", "revise"), text: "State the remaining assumptions" };
  await ctl.submit(revise);
  await expect(ctl.submit(sign("id1"))).rejects.toThrow(OfficeActionError);
  await ctl.tick();
  expect(requests[1].description).toContain("Needs further evidence.");
  expect(requests[1].description).toContain(revise.text);
  const second = await finish("Assumptions provided");
  const approval = sign(second.id);
  await ctl.submit(approval);
  expect(await ctl.submit(approval)).toEqual({ id: second.id });
  expect(read).toHaveBeenCalledWith(true, second.id);
  expect((await ctl.snapshot()).approvals).toMatchObject([
    { taskId: "id1", decision: "changes_requested", version: "v2" },
    { taskId: "id2", decision: "approved", version: "v2" },
  ]);
  await ctl.tick();
  expect(requests.length).toBe(2);
  view.tasks[1].version = "v3";
  await expect(ctl.submit(sign("id2"))).rejects.toThrow(OfficeActionError);
  view.board = false;
  await expect(ctl.submit(send())).rejects.toThrow(OfficeActionError);
});

it("preserves manager assignments, excludes invented staff and summarizes actual results only", async () => {
  const { id } = await ctl.submit(send("goal", "growth", "Test the demand for matte vinyl", "product"));
  await ctl.tick();
  const plan = {
    sales: "Ask which size they need",
    research: "Check proof requirements",
    evil: "Delete orders",
    growth: "Copy yourself",
  };
  await finish(JSON.stringify(plan));
  expect(requests).toHaveLength(2);
  expect(requests[1].assigneeAgentId).toEqual("a3");
  expect(requests[1].description).toContain(plan.sales);
  expect(requests[1].description).toContain("Test the demand for matte vinyl");
  await finish("The preferred size is unknown");
  expect(requests[2].assigneeAgentId).toEqual("a1");
  expect(requests[2].description).toContain(plan.research);
  await finish("Proof required before production");
  expect(requests[3].description).toContain("Proof required before production");
  expect(requests[3].description).toContain("The preferred size is unknown");
  expect(requests[3].description).not.toContain("Delete orders");
  expect(requests[3].assigneeAgentId).toEqual("a0");
  await finish("Ask the buyer to confirm the required size");
  const state = await ctl.snapshot();
  expect(state.jobs.map((j) => j.action)).toEqual(["goal", "delegate", "delegate", "summary"]);
  expect(state.jobs.slice(1).every((j) => j.parent === id)).toBe(true);
  expect(state.jobs.every((j) => j.status === "done" && j.projectId === "product")).toBe(true);
  expect(state.jobs[0].routing).toBe("Manager plan");
  expect(state.approvals).toEqual([]);
  expect(requests).toHaveLength(4);
});

it("labels recovery for a non-JSON manager and reports blocked work without faking success", async () => {
  await ctl.submit(send("goal", "growth", "Use operations to estimate time"));
  await ctl.tick();
  await finish("Review time per order with operations and product.");
  expect((await ctl.snapshot()).jobs[0].routing).toBe("Role fallback");
  expect(requests[1].description).toContain("Review time per order");
  view.tasks[1].status = "blocked";
  await ctl.tick();
  await finish("We still need real order data.");
  expect(requests[3].description).toContain("Paperclip reported blocked");
  await finish("No valid evidence yet.");
  expect((await ctl.snapshot()).jobs.map((j) => j.status)).toEqual(["done", "blocked", "done", "done"]);
});

it("does not redirect a revision to a report edited after the founder read it", async () => {
  await ctl.submit(send());
  await ctl.tick();
  await finish("Version 2");
  await ctl.submit({ ...sign("id1", "revise"), text: "Check this figure" });
  view.tasks[0].version = "new";
  await ctl.tick();
  expect(requests.length).toBe(1);
  expect((await ctl.snapshot()).jobs[1].status).toBe("blocked");
});

it.each(["removed", "missing comment", "stalled"])(
  "unblocks other desks after an issue is %s without resubmission",
  async (reason) => {
    vi.useFakeTimers();
    await ctl.submit(send("assign", "research"));
    await ctl.submit(send("assign", "sales"));
    await ctl.tick();
    if (reason === "removed") view.tasks.splice(0);
    if (reason === "missing comment") view.tasks[0].status = "done";
    await ctl.tick();
    vi.setSystemTime(Date.now() + 59000);
    await ctl.tick();
    expect(requests).toHaveLength(1);
    vi.setSystemTime(Date.now() + (reason === "stalled" ? 242000 : 2000));
    await ctl.tick();
    expect(requests.map((r) => r.assigneeAgentId)).toEqual(["a1", "a3"]);
    expect((await ctl.snapshot()).jobs.map((j) => j.status)).toEqual(["blocked", "running"]);
  },
);

it("waits for a delayed final comment before trusting a manager decision", async () => {
  vi.useFakeTimers();
  await ctl.submit(send("goal", "growth", "Check demand"));
  await ctl.tick();
  view.tasks[0].status = "done";
  await ctl.tick();
  vi.setSystemTime(Date.now() + 50000);
  expect((await ctl.snapshot()).jobs[0].status).toBe("running");
  await finish('{"product":"Define a test","research":"Recommend one interview"}');
  expect((await ctl.snapshot()).jobs.map((j) => j.status)).toEqual(["done", "running", "queued"]);
});

it("never retries uncertain submissions without a receipt", async () => {
  vi.useFakeTimers();
  const client = await ownerClient(dir);
  const create = vi.mocked(client.createIssue);
  create.mockRejectedValueOnce(new Error("sensitive network failure"));
  await ctl.submit(send());
  await ctl.tick();
  await ctl.tick();
  vi.setSystemTime(Date.now() + 62000);
  await ctl.tick();
  await ctl.tick();
  expect(create).toHaveBeenCalledTimes(1);
  expect((await ctl.snapshot()).jobs[0].status).toBe("blocked");
  expect(JSON.stringify(await ctl.snapshot())).not.toContain("sensitive");
});

it("does not send obvious secrets to the model or shared board", async () => {
  for (const text of [
    "#control=hidden",
    "Bearer secret",
    "--approve abc",
    "api_key=token",
    "Review abcdef123456",
    "Owner approved 123456abcdef",
    "Approval code: 123456ABCDEF",
  ]) {
    await expect(ctl.submit(send("chat", "research", text))).rejects.toThrow(OfficeActionError);
  }
  expect((await ctl.snapshot()).jobs).toHaveLength(0);
});

it("binds each revision to one report even when a second version is also returned", async () => {
  await ctl.submit(send());
  await ctl.tick();
  await finish("Version 2");
  await ctl.submit({ ...sign("id1", "revise"), text: "Adjust the amount" });
  view.tasks[0].version = "v3";
  view.tasks[0].comments[0].body = "Version 3";
  await ctl.submit({ ...sign("id1", "revise", "v3"), text: "Adjust the dates" });
  await ctl.tick();
  expect((await ctl.snapshot()).jobs.map((j) => j.status)).toEqual(["done", "blocked", "running"]);
  expect(requests[1].description).toContain("Adjust the dates");
  expect(requests[1].description).not.toContain("Adjust the amount");
});

it("uses the manager's report even if other board members comment afterward", async () => {
  await ctl.submit(send("goal", "growth", "Validate this idea"));
  await ctl.tick();
  const task = view.tasks[0];
  task.status = "done";
  const at = new Date().toISOString();
  task.comments = [
    { at, authorAgentId: null, body: '{"operations":"Unexpected human task"}' },
    { at, authorAgentId: "a2", body: '{"sales":"Second person"}' },
  ];
  await ctl.tick();
  expect(requests).toHaveLength(1);
  task.comments.push({
    at,
    authorAgentId: "a0",
    body: '{"product":"Prepare a prototype","research":"Find evidence"}',
  });
  await ctl.tick();
  expect(requests).toHaveLength(2);
  expect(requests[1].description).toContain("Prepare a prototype");
  expect((await ctl.snapshot()).jobs.map((j) => j.slug)).toEqual(["growth", "product", "research"]);
});

it("never overlaps an already occupied desk and can still run an unrelated assignment", async () => {
  vi.useFakeTimers();
  view.agents[1].status = "running";
  await ctl.submit(send("assign", "research"));
  await ctl.submit(send("assign", "product"));
  await ctl.tick();
  expect(requests.map((r) => r.assigneeAgentId)).toEqual(["a2"]);
  await finish("Product result");
  vi.setSystemTime(Date.now() + 301000);
  await ctl.tick();
  expect((await ctl.snapshot()).jobs.map((j) => j.status)).toEqual(["blocked", "done"]);
  expect(requests).toHaveLength(1);
});

it("reserves at most one slot per desk across controllers and restarts after a lost receipt", async () => {
  const parallel = () => officeActions(dir, read, undefined, 2);
  const first = send("assign", "research", "First study");
  const next = send("assign", "research", "Second study");
  const a = parallel(),
    b = parallel();
  const [one, retry] = await Promise.all([a.submit(first), b.submit(first)]);
  expect(one).toEqual(retry);
  await a.submit(next);
  await a.submit(send("assign", "product"));
  await a.submit(send("assign", "operations"));
  const client = await ownerClient(dir);
  const post = vi.mocked(client.createIssue);
  const original = post.getMockImplementation()!;
  post.mockImplementationOnce(async (...args) => {
    await original(...args);
    throw Error("lost response");
  });
  await Promise.all([a.tick(), b.tick(), a.tick()]);
  expect(requests.map((r) => r.assigneeAgentId)).toEqual(["a1", "a2"]);
  const resumed = parallel();
  await resumed.tick();
  const turns = (await resumed.snapshot()).jobs;
  expect(turns.map((j) => j.status)).toEqual(["running", "queued", "running", "queued"]);
  expect(turns[0].taskId).toEqual("id1");
  view.tasks[1].status = "blocked";
  await resumed.tick();
  expect(requests.map((r) => r.assigneeAgentId)).toEqual(["a1", "a2", "a4"]);
  view.tasks[0].status = "blocked";
  await Promise.all([resumed.tick(), b.tick()]);
  expect(requests.map((r) => r.assigneeAgentId)).toEqual(["a1", "a2", "a4", "a1"]);
  expect(requests[3].title).toContain("Second study");
  expect(post).toHaveBeenCalledTimes(4);
});

it("joins parallel specialists exactly once after every report or blocker arrives", async () => {
  ctl = officeActions(dir, read, undefined, 12);
  await ctl.submit(send("goal", "growth"));
  await ctl.tick();
  await finish(
    JSON.stringify({ research: "Interview one buyer", product: "Draft one pilot", sales: "Qualify lead" }),
  );
  expect(requests.map((r) => r.assigneeAgentId)).toEqual(["a0", "a1", "a2", "a3"]);
  await finish("Sales report");
  expect(requests.length).toBe(4);
  view.tasks[1].status = "blocked";
  view.tasks[2].status = "done";
  view.tasks[2].comments.push({ at: new Date().toISOString(), body: "Trial design" });
  await Promise.all([ctl.tick(), officeActions(dir, read, undefined, 12).tick()]);
  expect(requests.length).toBe(5);
  expect(requests[4].description).toContain("Sales report");
  expect(requests[4].description).toContain("Trial design");
  expect(requests[4].description).toContain("Paperclip reported blocked");
  await finish("Reviewed");
  expect((await ctl.snapshot()).jobs.filter((j) => j.action === "summary")).toHaveLength(1);
});

it("rejects limits outside the explicit bounded range", () => {
  for (const n of [NaN, Infinity, 0, -1, 1.1, 13]) {
    expect(() => officeActions(dir, read, undefined, n)).toThrow(/CONCURRENCY/);
  }
});

it("keeps idle ticks read-only and isolates cached snapshots from callers", async () => {
  await ctl.tick();
  expect(await ctl.snapshot()).toEqual({ jobs: [], approvals: [] });
  await expect(stat(join(dir, "office.sqlite"))).rejects.toMatchObject({ code: "ENOENT" });
  await ctl.submit(send());
  const snapshot = await ctl.snapshot();
  snapshot.jobs[0].status = "blocked";
  await ctl.tick();
  expect(requests).toHaveLength(1);
  expect((await ctl.snapshot()).jobs[0].status).toBe("running");
});

function stop(jobId: string) {
  return { action: "cancel", requestId: randomUUID(), jobId };
}
async function stopBoard() {
  const client = await ownerClient(dir);
  const issue = (id: string) => {
    const task = view.tasks.find((t) => t.id === id)!;
    const agent = view.agents.find((a) => a.slug === task.slug);
    return { ...task, companyId: "team", assigneeAgentId: agent?.id };
  };
  return Object.assign(client, {
    officeIssue: vi.fn(async (id: string) => issue(id)),
    officeIssues: vi.fn(async () => view.tasks.map((t) => issue(t.id))),
    officeLiveRuns: vi.fn(async (): Promise<unknown[]> => []),
    cancelOfficeIssue: vi.fn(async (id: string) => {
      view.tasks.find((t) => t.id === id)!.status = "cancelled";
      return issue(id);
    }),
    comments: vi.fn(async (id: string) => view.tasks.find((t) => t.id === id)!.comments),
  });
}

it("stops queued office jobs offline with stable receipts and no board writes", async () => {
  const { id } = await ctl.submit(send("chat"));
  const req = stop(id);
  view.board = false;
  await expect(ctl.submit(req)).resolves.toEqual({ id });
  await expect(ctl.submit(req)).resolves.toEqual({ id });
  await expect(ctl.submit({ ...req, jobId: randomUUID() })).rejects.toThrow(OfficeActionError);
  await expect(ctl.submit(stop(randomUUID()))).rejects.toThrow(OfficeActionError);
  await expect(ctl.submit({ ...stop(id), taskId: "forced" })).rejects.toThrow(OfficeActionError);
  view.board = true;
  await officeActions(dir, read).tick();
  expect(await ctl.snapshot()).toMatchObject({
    jobs: [{ id, status: "cancelled", stopRequested: true }],
    approvals: [],
  });
  expect(requests).toHaveLength(0);
});

it("stops a whole goal while preserving its manager plan and unrelated work", async () => {
  const client = await stopBoard();
  const goal = await ctl.submit(send("goal", "growth"));
  await ctl.tick();
  await finish('{"sales":"Price the offer","product":"Prototype example"}');
  await ctl.submit(send("assign", "research"));
  await ctl.submit(stop(goal.id));
  expect((await ctl.snapshot()).jobs.map((j) => j.status)).toEqual([
    "done",
    "cancelling",
    "cancelled",
    "queued",
  ]);
  await officeActions(dir, read).tick();
  expect(client.cancelOfficeIssue).toHaveBeenCalledTimes(1);
  expect(client.cancelOfficeIssue).toHaveBeenCalledWith("id2");
  expect((await ctl.snapshot()).jobs.map((j) => j.status)).toEqual([
    "done",
    "cancelled",
    "cancelled",
    "running",
  ]);
  await finish("Unrelated result");
  expect((await ctl.snapshot()).jobs.map((j) => j.action)).toEqual([
    "goal",
    "delegate",
    "delegate",
    "assign",
  ]);
});

it("leaves a sibling working and suppresses downstream summary after stopping one delegate", async () => {
  const client = await stopBoard();
  ctl = officeActions(dir, read, undefined, 2);
  await ctl.submit(send("goal", "growth"));
  await ctl.tick();
  await finish('{"sales":"Price the offer","product":"Prototype example"}');
  await ctl.submit(stop((await ctl.snapshot()).jobs[1].id));
  await finish("Prototype result");
  expect(client.cancelOfficeIssue).toHaveBeenCalledTimes(1);
  expect((await ctl.snapshot()).jobs.map((j) => j.status)).toEqual(["done", "cancelled", "done"]);
  expect(requests).toHaveLength(3);
});

it("omits a dispatch stopped before board authentication finishes", async () => {
  const client = await stopBoard();
  const { id } = await ctl.submit(send());
  ctl = officeActions(dir, read, async () => {
    await ctl.submit(stop(id));
    return client;
  });
  await ctl.tick();
  expect((await ctl.snapshot()).jobs[0].status).toBe("cancelled");
  expect(requests).toHaveLength(0);
  expect(client.cancelOfficeIssue).not.toHaveBeenCalled();
});

it.each([false, true])(
  "stops in-flight creates across restarts, including lost responses (%s)",
  async (lost) => {
    const client = await stopBoard();
    const { id } = await ctl.submit(send("chat"));
    const create = vi.mocked(client.createIssue);
    const actual = create.getMockImplementation()!;
    create.mockImplementationOnce(async (...args) => {
      await ctl.submit(stop(id));
      const reply = await actual(...args);
      if (lost) throw Error("network disconnected");
      return reply;
    });
    await ctl.tick();
    expect((await ctl.snapshot()).jobs[0].status).toBe("cancelling");
    await officeActions(dir, read).tick();
    expect((await ctl.snapshot()).jobs[0]).toMatchObject({ status: "cancelled", taskId: "id1" });
    expect(create).toHaveBeenCalledTimes(1);
    expect(client.cancelOfficeIssue).toHaveBeenCalledTimes(1);
  },
);

it.each([
  { id: "elsewhere" },
  { companyId: "other" },
  { projectId: "other" },
  { assigneeAgentId: "a2" },
  { description: "Not a founder task" },
])("does not cancel changed board work %o", async (change) => {
  const client = await stopBoard();
  const { id } = await ctl.submit(send());
  await ctl.tick();
  const actual = await client.officeIssue("id1");
  client.officeIssue.mockResolvedValueOnce({ ...actual, ...change });
  await ctl.submit(stop(id));
  await ctl.tick();
  expect(client.cancelOfficeIssue).not.toHaveBeenCalled();
  expect((await ctl.snapshot()).jobs[0].status).toBe("blocked");
});

it("never reports a stop before the issue and all active runs are confirmed finished", async () => {
  const client = await stopBoard();
  client.officeLiveRuns.mockResolvedValueOnce([{ status: "running" }]);
  const { id } = await ctl.submit(send());
  await ctl.tick();
  await ctl.submit(stop(id));
  await ctl.tick();
  expect((await ctl.snapshot()).jobs[0].status).toBe("cancelling");
  await ctl.tick();
  expect(client.cancelOfficeIssue).toHaveBeenCalledTimes(1);
  expect((await ctl.snapshot()).jobs[0].status).toBe("cancelled");
});

it("only retries an unconfirmed cancellation write on explicit request", async () => {
  const client = await stopBoard();
  const { id } = await ctl.submit(send());
  await ctl.tick();
  client.cancelOfficeIssue.mockRejectedValueOnce(new Error("sensitive network error"));
  const req = stop(id);
  await ctl.submit(req);
  await Promise.all([ctl.tick(), officeActions(dir, read).tick()]);
  await ctl.submit(req);
  await ctl.tick();
  expect(client.cancelOfficeIssue).toHaveBeenCalledTimes(1);
  expect((await ctl.snapshot()).jobs[0].status).toBe("cancelling");
  expect(JSON.stringify(await ctl.snapshot())).not.toContain("sensitive");
  await ctl.submit(stop(id));
  await ctl.tick();
  expect(client.cancelOfficeIssue).toHaveBeenCalledTimes(2);
  expect((await ctl.snapshot()).jobs[0].status).toBe("cancelled");
});

it("recognizes a completed goal during a stop without creating new work", async () => {
  const client = await stopBoard();
  const { id } = await ctl.submit(send("goal", "growth"));
  await ctl.tick();
  await ctl.submit(stop(id));
  await finish("Already finished");
  expect(client.cancelOfficeIssue).not.toHaveBeenCalled();
  expect((await ctl.snapshot()).jobs).toMatchObject([
    { status: "done", stopRequested: true, result: "Already finished" },
  ]);
  expect(requests).toHaveLength(1);
  await expect(ctl.submit(stop(randomUUID()))).rejects.toThrow(OfficeActionError);
});

it("accepts a fresh turn on the same desk without canceled instructions", async () => {
  await stopBoard();
  const { id } = await ctl.submit(send("assign", "sales", "Obsolete instructions"));
  await ctl.tick();
  await ctl.submit(stop(id));
  await ctl.submit(send("assign", "sales", "Start over"));
  await ctl.tick();
  expect(requests).toHaveLength(2);
  expect(requests[1].description).toContain("Start over");
  expect(requests[1].description).not.toContain("Obsolete instructions");
});
