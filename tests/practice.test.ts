import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const code = readFileSync("office/practice.js", "utf8");
const routes = readFileSync("office/handoff.js", "utf8");
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-28T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});
const original = {
  company: "Studio",
  at: "2026-12-27T18:30:00Z",
  projects: [
    { id: "pilot", name: "Pilot" },
    { id: "two", name: "Other" },
  ],
  agents: ["manager", "sales", "research", "product", "operations"].map((slug, i) => ({
    name: slug + " desk",
    slug,
    manager: i ? "manager" : undefined,
  })),
  tasks: [
    {
      id: "task1",
      code: "P-1",
      title: "Sales details",
      slug: "sales",
      projectId: "pilot",
      status: "done",
      comments: [{ body: "Source report has three referrals" }],
      version: "1",
    },
    {
      id: "task2",
      code: "P-2",
      title: "Show the mockup",
      slug: "product",
      projectId: "pilot",
      status: "blocked",
      comments: [{ body: "Missing design" }],
    },
    {
      id: "task3",
      code: "P-3",
      title: "Account leads",
      slug: "sales",
      projectId: "two",
      status: "blocked",
      comments: [{ body: "Other project" }],
    },
    {
      id: "task4",
      code: "P-10",
      title: "See more",
      slug: "sales",
      projectId: "pilot",
      status: "done",
      comments: [{ body: "Look at two products" }],
    },
  ],
  history: {
    jobs: [
      { id: "old", action: "assign", taskId: "task1", slug: "sales", projectId: "pilot", status: "done" },
    ],
    approvals: [],
  },
};
const assign = {
  action: "assign",
  slug: "sales",
  projectId: "pilot",
  text: "Draft a customer introduction.",
};
const goal = { ...assign, action: "goal", slug: "manager", text: "Validate a pilot's costs." };
function fixture() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key),
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
  const window: Record<string, any> = { localStorage: storage };
  // No fetch, document, or capability storage exists in this VM.
  runInNewContext(code + routes, { window, crypto, Date, clearTimeout, setTimeout });
  return { window, storage, data, open: (onChange = vi.fn()) => window.officePractice(original, onChange) };
}

it("answers from saved work by project and desk without copying any report into storage", () => {
  const { open, data } = fixture();
  const local = open();
  const ask = (text: string, slug = "sales") => {
    local.submit({ ...assign, slug, action: "chat", text });
    return local.snapshot().control.jobs.at(-1).result;
  };
  expect(ask("Recent reports")).toMatch(/P-1.*\n.*three referrals/);
  expect(ask("Please explain P-10")).toContain("Look at two products");
  expect(ask("Is there a blocker?")).not.toContain("Other project");
  expect(ask("What should I do next?", "product")).toMatch(/P-2.*\n.*Missing design/);
  expect(ask("Show team blockers", "manager")).toContain("Missing design");
  expect(ask("Who won today?")).toContain("live office");
  expect([...data.values()].join("")).not.toContain("Source report");
  expect(local.snapshot().control.jobs[0]).toEqual(original.history.jobs[0]);
});

it("allows a local change request, an approval and a project without mutating saved records", () => {
  const { open, data, window } = fixture();
  const before = structuredClone(original);
  const local = open();
  const { id } = local.submit({ action: "project", text: "New project" });
  expect(local.snapshot().projects.at(-1)).toMatchObject({ local: true, id, name: "New project" });
  expect(() => local.submit({ action: "approve", taskId: "task1", version: "1" })).toThrow(/local result/);
  expect(() => local.submit({ action: "cancel", jobId: "old" })).toThrow();
  const request = { ...assign, projectId: id, requestId: crypto.randomUUID() };
  expect(local.submit(request)).toEqual(local.submit(request));
  expect(() => local.submit({ ...request, text: "Replace the task" })).toThrow();
  expect(local.snapshot().tasks.at(-1)).toMatchObject({ status: "in_progress", local: true, projectId: id });
  vi.advanceTimersByTime(8100);
  const task = local.snapshot().tasks.at(-1);
  expect(task.comments[0].body).toContain("Local checklist");
  local.submit({ action: "revise", taskId: task.id, version: task.version, text: "Use shorter sentences" });
  vi.advanceTimersByTime(8100);
  const revision = local.snapshot().tasks.at(-1);
  expect(revision.comments[0].body).toContain("Use shorter sentences");
  const approve = { action: "approve", taskId: revision.id, version: revision.version };
  expect(() => local.submit({ ...approve, version: "wrong" })).toThrow();
  local.submit(approve);
  expect(() => local.submit(approve)).toThrow();
  expect(
    open()
      .snapshot()
      .control.approvals.map((a: any) => a.decision),
  ).toEqual(["changes_requested", "approved"]);
  const other = window.officePractice({ ...original, company: "Other company" });
  expect(other.snapshot().control.jobs).toHaveLength(1);
  other.submit({ ...assign, action: "chat", text: "Recent work" });
  expect(data.size).toBe(2);
  local.reset();
  expect(data.size).toBe(1);
  expect(open().snapshot().control).toEqual(original.history);
  expect(original).toEqual(before);
});

it("schedules one local goal, three specialist checklists and one summary across a reload", () => {
  const { open, window } = fixture();
  const changed = vi.fn();
  const office = open(changed);
  const { id } = office.submit(goal);
  vi.advanceTimersByTime(2100);
  expect(changed).toHaveBeenCalledOnce();
  const running = office.snapshot().control.jobs.filter((j: any) => j.parent === id);
  expect(running).toHaveLength(3);
  expect(running.some((j: any) => j.slug === "operations")).toBe(true);
  office.destroy();
  vi.advanceTimersByTime(15000);
  expect(changed).toHaveBeenCalledOnce();
  const state = open().snapshot();
  const jobs = state.control.jobs;
  expect(jobs.map((j: any) => j.action)).toEqual([
    "assign",
    "goal",
    "delegate",
    "delegate",
    "delegate",
    "summary",
  ]);
  expect(jobs.at(-1)).toMatchObject({ status: "done", parent: id, local: true });
  expect(jobs.at(-1).result).toContain("operations desk");
  expect(window.officeHandoffs(jobs, state.tasks, state.agents, Infinity)).toHaveLength(6);
});

it.each(["assign", "goal", "child"])(
  "stops %s, preserving other desks and suppressing further summaries",
  (which) => {
    const { open } = fixture();
    const office = open();
    const request = office.submit(which === "assign" ? assign : goal);
    vi.advanceTimersByTime(2100);
    const jobId = which === "child" ? office.snapshot().control.jobs.at(-1).id : request.id;
    office.submit({ action: "cancel", jobId });
    office.submit({ ...assign, text: "New brief" });
    vi.advanceTimersByTime(15000);
    const jobs = open().snapshot().control.jobs;
    expect(jobs.filter((j: any) => j.status === "cancelled")).toHaveLength(which === "goal" ? 3 : 1);
    expect(jobs.find((j: any) => j.id === jobId).stopRequested).toBe(true);
    expect(jobs.some((j: any) => j.action === "summary")).toBe(false);
    expect(jobs.at(-1)).toMatchObject({ status: "done", text: "New brief" });
  },
);

it("rejects credentials and invalid routing, and remains usable without storage", () => {
  const { open, storage, data } = fixture();
  const office = open();
  for (const text of [
    "#control=test",
    "API_key=test",
    "Review 1234567890ab",
    "--approve=anything",
    "Bearer abc",
  ])
    expect(() => office.submit({ ...assign, text })).toThrow(/credentials/);
  expect(() => office.submit({ ...assign, slug: "missing" })).toThrow();
  expect(() => office.submit({ ...assign, projectId: "nope" })).toThrow();
  expect(() => office.submit({ ...goal, slug: "product" })).toThrow();
  expect(data.size).toBe(0);
  storage.setItem = () => {
    throw Error("quota");
  };
  office.submit(assign);
  expect(office.persistent).toBe(false);
  vi.advanceTimersByTime(8100);
  expect(office.snapshot().control.jobs.at(-1).status).toBe("done");
  office.reset();
  expect(office.snapshot().control).toEqual(original.history);
});

it("distinguishes saved test CRM counts from project results without exposing contacts", () => {
  const { window } = fixture();
  const local = window.officePractice({
    ...original,
    mode: "test",
    defaultProjectId: "pilot",
    stats: { signals: 3, sent: 0, paid: 0 },
    idea: "Check incoming files",
    drafts: [
      { status: "draft", to: "unknown@example.com" },
      { status: "sending", to: "other@example.com" },
    ],
  });
  const ask = (text: string, projectId = "pilot") => {
    local.submit({ ...assign, action: "chat", text, projectId });
    return local.snapshot().control.jobs.at(-1).result;
  };
  expect(ask("What’s our offer?")).toContain("Check incoming files");
  expect(ask("How many emails sent?")).toBe("Saved test CRM · 3 prospects · 1 draft · 0 sent · 0 paid");
  expect(ask("How many emails sent?", "two")).not.toContain("Saved test CRM");
});
