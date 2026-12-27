// Local operator commands. Only this module, never an agent, can enqueue work
// on the founder's behalf. Board completion and founder signoff are distinct.
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { PaperclipClient } from "./paperclip/client.js";
import { ownerClient } from "./paperclip/owner.js";

export class OfficeActionError extends Error {}
function reject(reason: string): never {
  throw new OfficeActionError(reason);
}

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const message = z
  .string()
  .trim()
  .min(1)
  .max(3000)
  .refine((s) => !s.includes("\0"));
const post = { requestId: z.uuid(), slug: key, projectId: key, text: message };
const review = { requestId: z.uuid(), taskId: key, version: key };
const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("cancel"), requestId: z.uuid(), jobId: z.uuid() }),
  z.strictObject({ ...post, action: z.literal("chat"), thread: z.uuid().optional() }),
  z.strictObject({ ...post, action: z.literal("assign") }),
  z.strictObject({ ...post, action: z.literal("goal") }),
  z.strictObject({ ...review, action: z.literal("approve"), text: message.optional() }),
  z.strictObject({ ...review, action: z.literal("revise"), text: message }),
]);

export type OfficeView = {
  busyAgentIds?: Set<string> | null;
  board: boolean;
  agents: { id: string; slug: string; manager?: string; status: string }[];
  projects: { id: string; name: string }[];
  tasks: {
    id: string;
    slug: string;
    status: string;
    projectId?: string;
    version: string;
    title: string;
    description: string;
    comments: { body: string; at: string; authorAgentId?: string | null }[];
  }[];
};
type Task = OfficeView["tasks"][number];
type Job = {
  id: string;
  slug: string;
  projectId: string;
  text: string;
  at: string;
  action: "chat" | "assign" | "goal" | "delegate" | "summary" | "revise";
  status: "queued" | "dispatching" | "running" | "done" | "blocked" | "cancelling" | "cancelled";
  stopRequested?: boolean;
  taskId?: string;
  thread?: string;
  parent?: string;
  reviewedVersion?: string;
  result?: string;
  error?: string;
  routing?: string;
};
export type DispatchCheck = {
  company: string;
  agentMap: Record<string, string>;
  active: Job[];
  queued: boolean;
};
export const approvalCode = /\b(?:owner approved|review|approval(?: code)?)[ :=]+[a-f\d]{12}\b/i;

type Approval = {
  taskId: string;
  version: string;
  decision: "approved" | "changes_requested";
  at: string;
  text?: string;
};
export type ControlState = { jobs: Job[]; approvals: Approval[] };
type Ledger = ControlState & {
  requests: Record<string, { digest: string; id: string }>;
  // Compatibility with ledgers saved by the original single-slot dispatcher.
  lease?: { id: string; since: number; incompleteSince?: number };
  leases?: Record<string, { since: number; incompleteSince?: number }>;
  busy?: Record<string, number>;
  stops?: Record<string, { requestId: string; since: number; sent?: boolean }>;
};
const settings = z.object({
  state: z.object({ companyId: key, agentMap: z.record(key, key) }),
  template: z.object({
    agents: z.array(z.object({ slug: key, goals: z.array(z.string()), reportsTo: key.optional() })),
  }),
});
type Context = z.infer<typeof settings>;

function queue(data: Ledger, attrs: Omit<Job, "id" | "at" | "status">) {
  const job: Job = { id: randomUUID(), at: new Date().toISOString(), status: "queued", ...attrs };
  data.jobs.push(job);
  return job;
}

function block(job: Job, reason: string) {
  job.status = "blocked";
  job.error = reason;
}

// Resolve against both the configured mapping and the current board. Building the
// index once prevents a full roster scan for every queued desk or direct report.
function directory(config: Context, view: OfficeView) {
  const agents = new Map(
    view.agents.filter((a) => a.id === config.state.agentMap[a.slug]).map((a) => [a.slug, a]),
  );
  const projects = new Map(view.projects.map((p) => [p.id, p]));
  const tasks = new Map(view.tasks.map((t) => [t.id, t]));
  const roles = new Map(config.template.agents.map((a) => [a.slug, a]));
  const teams = new Map<string, Context["template"]["agents"]>();
  for (const a of roles.values()) {
    const manager = a.reportsTo;
    if (!manager || a.slug === manager || agents.get(a.slug)?.manager !== manager) continue;
    const team = teams.get(manager) ?? [];
    if (team.length < 24) team.push(a);
    teams.set(manager, team);
  }
  return { agents, projects, tasks, roles, reports: (manager: string) => teams.get(manager) ?? [] };
}
type Directory = ReturnType<typeof directory>;

function prompt(job: Job, data: Ledger, index: Directory, view: OfficeView) {
  const project = index.projects.get(job.projectId)?.name;
  const role = index.roles.get(job.slug);
  const header = "[Office " + job.action + " " + job.id + "]\n";
  const details = { project, role: role?.goals[0], founder: job.text };
  // Ground a desk conversation in actual project work. Never import unrelated
  // chats or any private history from the other rooms.
  const recent = view.tasks
    .filter(
      (t) =>
        t.projectId === job.projectId &&
        t.slug === job.slug &&
        !["cancelled", "canceled"].includes(t.status) &&
        !t.description.startsWith("[Office chat "),
    )
    .slice(0, 3)
    .map((t) => ({
      title: t.title.slice(0, 150),
      status: t.status,
      report: t.comments[0]?.body.slice(0, 600),
    }));
  switch (job.action) {
    case "chat": {
      const history = data.jobs
        .filter(
          (j) =>
            j.slug === job.slug &&
            j.projectId === job.projectId &&
            j.thread === job.thread &&
            j.action === "chat" &&
            j.status === "done",
        )
        .slice(-6)
        .map((j) => ({ founder: j.text.slice(0, 650), reply: j.result?.slice(0, 950) }));
      return (
        header +
        "Answer the founder's latest question directly in 1–4 sentences. Reuse this conversation only. No outside action.\n" +
        JSON.stringify({ recent, history, ...details })
      );
    }
    case "goal": {
      const team = index.reports(job.slug);
      const roles = Object.fromEntries(team.map((a) => [a.slug, a.goals.join(" ").slice(0, 210)]));
      return (
        header +
        "Delegate this goal. Select " +
        (team.length > 1 ? "two different specialists" : "the specialist") +
        " from this roster. Return ONLY a JSON object mapping each selected slug to a specific short assignment in plain English. " +
        "For each value write 10 to 20 words about this goal. Assign analysis only. No spending, contact, or real-world action.\n" +
        JSON.stringify({ roles, goal: job.text, project })
      );
    }
    case "delegate": {
      const plan = data.jobs.find((j) => j.id === job.parent)!;
      return (
        header +
        "Produce your part of the manager's plan. Give a concrete deliverable, evidence limits, and a recommended next step.\n" +
        JSON.stringify({ project, role: details.role, goal: plan.text, assignment: job.text })
      );
    }
    case "summary": {
      const work = data.jobs
        .filter((j) => j.parent === job.parent && j.action === "delegate")
        .map((j) => ({
          specialist: j.slug,
          assignment: j.text.slice(0, 500),
          report: j.result?.slice(0, 2300),
          blocked: j.error,
        }));
      return (
        header +
        "Brief the founder on the goal. Reconcile the specialists' reports, flag missing evidence or blocked work, and ask for a single decision. No new assignments.\n" +
        JSON.stringify({ project, goal: job.text, work })
      );
    }
    case "revise": {
      const original = index.tasks.get(job.parent!)!;
      return (
        header +
        "Deliver revised work incorporating the founder's feedback. Explain changes.\n" +
        JSON.stringify({
          project,
          title: original.title,
          assignment: original.description.slice(0, 2500),
          priorReport: original.comments[0]?.body.slice(0, 3500),
          feedback: job.text,
        })
      );
    }
    case "assign":
      return (
        header +
        "Complete this private desk assignment. Provide the actual analysis or draft, flagging any assumptions and decisions needed.\n" +
        JSON.stringify({ recent, ...details })
      );
  }
}

// Never treat model output as a command. At most three assignments survive,
// all for distinct, configured direct reports on this board and this project.
function delegate(plan: Job, data: Ledger, index: Directory) {
  const team = [...index.reports(plan.slug)];
  if (!team.length) return block(plan, "No direct reports are still available.");
  const raw = plan.result || "";
  const chosen = new Map<string, string>();
  const offer = (slug: unknown, text: unknown) => {
    if (
      typeof slug !== "string" ||
      typeof text !== "string" ||
      text.trim().length < 5 ||
      text.length > 900 ||
      text.includes("\0") ||
      !team.some((a) => a.slug === slug) ||
      chosen.has(slug) ||
      chosen.size >= 3
    )
      return;
    chosen.set(slug, text.trim());
  };
  try {
    const payload = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    const rows = payload.assignments ?? payload;
    if (Array.isArray(rows)) {
      for (const row of rows) offer(row?.slug ?? row?.agent, row?.task ?? row?.assignment);
    } else {
      for (const [slug, text] of Object.entries(rows)) offer(slug, text);
    }
  } catch {
    // Some local models emit a bullet list despite the JSON request.
    for (const line of raw.split("\n")) {
      const pair = /^\s*[-*\d.) ]*([a-z0-9-]+)\s*:\s*(.+)$/i.exec(line.replaceAll("**", ""));
      if (pair) offer(pair[1].toLowerCase(), pair[2]);
    }
  }
  const managerCount = chosen.size;
  if (chosen.size < Math.min(2, team.length)) {
    // Explicitly label model-format repair. The worker sees both the founder's
    // actual goal and the manager's real reasoning, never an invented report.
    const mentions = (slug: string) => (plan.text + " " + raw).toLowerCase().includes(slug);
    for (const agent of team.sort((a, b) => Number(mentions(b.slug)) - Number(mentions(a.slug)))) {
      if (chosen.size >= 2) break;
      offer(agent.slug, agent.goals[0].slice(0, 320) + " Manager's notes: " + raw.slice(0, 470));
    }
  }
  plan.routing =
    managerCount === chosen.size
      ? "Manager plan"
      : managerCount
        ? "Manager plan + role fallback"
        : "Role fallback";
  for (const [slug, text] of chosen)
    queue(data, {
      action: "delegate",
      slug,
      projectId: plan.projectId,
      parent: plan.id,
      text,
      routing: plan.routing,
    });
}

// Stop only jobs started through this company's founder controls. Never accept
// a board issue, heartbeat ID or agent ID from the browser as a stop target.
function requestStop(data: Ledger, id: string, requestId: string) {
  const target = data.jobs.find((j) => j.id === id);
  if (!target) reject("This assignment is not in the current office.");
  const group =
    target.action === "goal"
      ? data.jobs.filter(
          (j) => j === target || (j.parent === id && ["delegate", "summary"].includes(j.action)),
        )
      : [target];
  const open = group.filter((j) => ["queued", "dispatching", "running", "cancelling"].includes(j.status));
  if (!open.length && !target.stopRequested) reject("This assignment already ended.");
  target.stopRequested = true;
  for (const job of open) {
    if (job.status === "cancelling" && !job.error) continue;
    job.stopRequested = true;
    if (job.status === "queued") {
      job.status = "cancelled";
      if (data.busy) delete data.busy[job.id];
    } else {
      // Even an in-flight create with no receipt may already be on the board.
      // Retain the desk's lease until we know the outcome.
      job.status = "cancelling";
      delete job.error;
      (data.stops ??= {})[job.id] = { requestId, since: Date.now() };
    }
  }
}

const stopIssue = z.object({
  id: key,
  companyId: key,
  projectId: key,
  assigneeAgentId: key,
  description: z.string(),
  status: key,
});
const pendingStop = "Stop not confirmed. Check the board or retry.";
const invalidStop = "The assignment changed. No stop was sent. Check Paperclip.";

function summarize(data: Ledger, job: Job) {
  if (job.action !== "delegate") return;
  const plan = data.jobs.find((j) => j.id === job.parent)!;
  const siblings = data.jobs.filter((j) => j.parent === plan.id);
  if (plan.stopRequested || siblings.some((j) => j.stopRequested)) return;
  if (siblings.every((j) => j.action === "delegate" && ["done", "blocked"].includes(j.status))) {
    queue(data, {
      action: "summary",
      slug: plan.slug,
      projectId: plan.projectId,
      parent: plan.id,
      text: plan.text,
    });
  }
}

function checkTask(job: Job, task: Task, data: Ledger, config: Context, index: Directory) {
  // A human note or a message from another desk is not the assigned worker's
  // final answer. Older boards may omit author information entirely.
  const report = task.comments.find(
    (c) => c.authorAgentId === config.state.agentMap[job.slug] || c.authorAgentId === undefined,
  );
  if (task.slug !== job.slug || task.projectId !== job.projectId) {
    block(job, "Assignment changed on the board. Inspect it before retrying.");
  } else if (task.status === "done" && task.version && report?.body.trim()) {
    job.status = "done";
    job.result = report.body.slice(0, 12000);
    if (job.action === "goal") delegate(job, data, index);
  } else if (["cancelled", "canceled", "blocked", "failed", "error"].includes(task.status)) {
    block(job, "Paperclip reported " + task.status + ". Inspect the task for details.");
  }
  summarize(data, job);
}

export function officeActions(
  dir: string,
  read: (force?: boolean, taskId?: string, check?: DispatchCheck) => Promise<OfficeView>,
  getClient?: () => Promise<PaperclipClient>,
  concurrency = Number(process.env.COMPANY_AGENTS_CONCURRENCY ?? "1"),
) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 12) {
    throw Error("COMPANY_AGENTS_CONCURRENCY must be an integer from 1 to 12.");
  }
  const path = join(dir, "office.sqlite");
  let current: { raw: string; config: Context } | undefined;
  const context = () => {
    const raw = readFileSync(join(dir, "runtime.json"), "utf8");
    if (current?.raw !== raw) current = { raw, config: settings.parse(JSON.parse(raw)) };
    return current.config;
  };
  let lastRead: { company: string; raw: string; state: Ledger } | undefined;
  // Keep transactions synchronous. Persist both the request receipt and any
  // enqueued job before the first board write. Never hold SQLite across I/O.
  function transact<T>(company: string, fn: (state: Ledger) => T, write = true): T {
    if (write) {
      closeSync(openSync(path, "a", 0o600));
      chmodSync(path, 0o600);
    } else if (!existsSync(path)) {
      return fn({ jobs: [], approvals: [], requests: {} });
    }
    const db = new DatabaseSync(path, { readOnly: !write });
    try {
      db.exec("PRAGMA busy_timeout=3000");
      if (write) db.exec("CREATE TABLE IF NOT EXISTS office(company TEXT PRIMARY KEY, data TEXT NOT NULL)");
      else if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='office'").get()) {
        // Another controller may still be initializing a new file.
        return fn({ jobs: [], approvals: [], requests: {} });
      }
      db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
      const old = db.prepare("SELECT data FROM office WHERE company=?").get(company);
      const raw = old && String(old.data);
      // Compare the exact SQLite value across processes. Never use cached state
      // for a write transaction, even on an apparently unchanged disk.
      const cached = !write && lastRead?.company === company && lastRead.raw === raw;
      const state: Ledger = cached
        ? lastRead!.state
        : raw
          ? JSON.parse(raw)
          : { jobs: [], approvals: [], requests: {} };
      if (!write && raw && !cached) lastRead = { company, raw, state };
      const result = fn(state);
      if (write) {
        const next = JSON.stringify(state);
        if (next !== old?.data)
          db.prepare("INSERT OR REPLACE INTO office(company,data) VALUES(?,?)").run(company, next);
      }
      db.exec("COMMIT");
      return result;
    } finally {
      db.close();
    }
  }

  async function snapshot(): Promise<ControlState> {
    // Do not lend mutable references to the private read cache.
    return transact(
      context().state.companyId,
      ({ jobs, approvals }) => ({
        jobs: jobs.map((job) => ({ ...job })),
        approvals: approvals.map((approval) => ({ ...approval })),
      }),
      false,
    );
  }
  async function submit(input: unknown): Promise<{ id: string }> {
    const parsed = command.safeParse(input);
    if (!parsed.success) reject("Check the command fields. Text must be 1 to 3000 characters.");
    const cmd = parsed.data;
    if (
      "text" in cmd &&
      cmd.text &&
      (approvalCode.test(cmd.text) ||
        /#control=|\bBearer +|--approve[= ]|\b(?:password|api[_-]?key|access[_-]?token)[:=]/i.test(cmd.text))
    ) {
      reject("Remove credentials and approval codes before submitting.");
    }
    const config = context();
    const company = config.state.companyId;
    const digest = createHash("sha256").update(JSON.stringify(cmd)).digest("hex");
    const duplicate = (state: Ledger) => {
      const prior = state.requests[cmd.requestId];
      if (prior && prior.digest !== digest) reject("Request ID already used for another command.");
      return prior?.id;
    };
    const receipt = transact(company, duplicate, false);
    if (receipt) return { id: receipt };
    if (cmd.action === "cancel") {
      // This must also work when the board is offline. Reject stale receipts
      // under the same transaction that suppresses all further delegation.
      return transact(company, (data) => {
        if (!duplicate(data)) {
          requestStop(data, cmd.jobId, cmd.requestId);
          data.requests[cmd.requestId] = { digest, id: cmd.jobId };
        }
        return { id: cmd.jobId };
      });
    }
    // Only the exact report under review requires an uncached thread.
    const view = "taskId" in cmd ? await read(true, cmd.taskId) : await read();
    const index = directory(config, view);
    if (!view.board) reject("Connect the private board before submitting work.");
    return transact(company, (data) => {
      const replay = duplicate(data);
      if (replay) return { id: replay };
      let id: string;
      if (cmd.action === "approve" || cmd.action === "revise") {
        const task = index.tasks.get(cmd.taskId);
        if (
          !task ||
          task.status !== "done" ||
          !task.comments[0]?.body.trim() ||
          task.version !== cmd.version
        ) {
          reject("This report is missing, incomplete or changed. Refresh and review the latest result.");
        }
        if (data.approvals.some((a) => a.taskId === task.id && a.version === task.version))
          reject("This report version already has a founder decision.");
        id = task.id;
        if (cmd.action === "revise") {
          if (!task.projectId || !index.agents.get(task.slug))
            reject("Restore the assigned agent and project before requesting changes.");
          id = queue(data, {
            action: "revise",
            projectId: task.projectId,
            slug: task.slug,
            parent: task.id,
            reviewedVersion: task.version,
            text: cmd.text,
          }).id;
        }
        data.approvals.push({
          taskId: task.id,
          version: task.version,
          decision: cmd.action === "approve" ? "approved" : "changes_requested",
          text: cmd.text,
          at: new Date().toISOString(),
        });
      } else {
        if (!index.projects.has(cmd.projectId)) reject("Select a current company project.");
        if (!index.agents.get(cmd.slug)) reject("Select a configured agent.");
        if (cmd.action === "goal" && !index.reports(cmd.slug).length)
          reject("Select a manager with direct reports.");
        if (
          cmd.action === "chat" &&
          cmd.thread &&
          !data.jobs.some(
            (j) =>
              j.action === "chat" &&
              j.id === cmd.thread &&
              j.projectId === cmd.projectId &&
              j.slug === cmd.slug,
          )
        ) {
          reject("Select an existing conversation for this agent and project.");
        }
        const job = queue(data, {
          action: cmd.action,
          slug: cmd.slug,
          projectId: cmd.projectId,
          text: cmd.text,
        });
        if (cmd.action === "chat") job.thread = cmd.thread || job.id;
        id = job.id;
      }
      data.requests[cmd.requestId] = { digest, id };
      return { id };
    });
  }

  let session: Awaited<ReturnType<typeof ownerClient>> | undefined;
  let ticking: Promise<void> | undefined;
  async function boardClient() {
    return getClient ? await getClient() : (session ??= await ownerClient(dir));
  }

  async function verifyStop(config: Context, job: Job, requestId: string) {
    const { companyId: company, agentMap } = config.state;
    const agent = agentMap[job.slug];
    const marker = "[Office " + job.action + " " + job.id + "]\n";
    // Multiple processes may reconcile a stop. Each user request is allowed
    // one PATCH, persisted before network I/O. Lost replies trigger reads only.
    function update(fn: (active: Job, stop: NonNullable<Ledger["stops"]>[string]) => void) {
      return transact(company, (data) => {
        const active = data.jobs.find((j) => j.id === job.id);
        const stop = data.stops?.[job.id];
        if (!active || active.status !== "cancelling" || !stop || stop.requestId !== requestId) return;
        fn(active, stop);
        if (active.status !== "cancelling") {
          if (data.stops) delete data.stops[active.id];
          if (data.leases) delete data.leases[active.id];
          if (data.lease?.id === active.id) delete data.lease;
        }
      });
    }
    function uncertain() {
      update((active, stop) => {
        if (Date.now() - stop.since >= 60000) block(active, pendingStop);
        else active.error = pendingStop;
      });
    }
    function matches(row: z.infer<typeof stopIssue>) {
      return (
        row.companyId === company &&
        row.projectId === job.projectId &&
        row.assigneeAgentId === agent &&
        row.description.startsWith(marker)
      );
    }
    try {
      if (!agent) return update((active) => block(active, invalidStop));
      const client = await boardClient();
      let id = job.taskId;
      if (!id) {
        // Recover an accepted create when its response never arrived. Do not
        // trust a partial search hit or guess between duplicate markers.
        const hits = (await client.officeIssues(company, { agent, marker: job.id }))
          .map((row) => stopIssue.safeParse(row).data)
          .filter((row) => row && matches(row));
        if (hits.length !== 1) return uncertain();
        id = hits[0]!.id;
      }
      const readIssue = async () => {
        const row = stopIssue.safeParse(await client.officeIssue(id)).data;
        return row && row.id === id && matches(row) ? row : undefined;
      };
      let issue = await readIssue();
      if (!issue) return update((active) => block(active, invalidStop));
      if (["in_progress", "todo", "running"].includes(issue.status)) {
        let claimed = false;
        update((active, stop) => {
          if (stop.sent || (active.taskId && active.taskId !== id)) return;
          active.taskId = id;
          stop.sent = claimed = true;
        });
        if (!claimed) return uncertain();
        await client.cancelOfficeIssue(id).catch(() => {
          /* read back even if the response was lost */
        });
        issue = await readIssue();
        if (!issue) return uncertain();
      }
      if (issue.status === "cancelled" || issue.status === "canceled") {
        const runs = await client.officeLiveRuns(id);
        if (!Array.isArray(runs) || runs.length) return uncertain();
        return update((active) => {
          active.taskId = id;
          active.status = "cancelled";
          delete active.error;
        });
      }
      if (issue.status === "done") {
        // Completion won the race. Preserve the actual result, but never
        // start new work from a goal or delegate the founder stopped.
        const comments = await client.comments(id, 20);
        const result = comments.find((c) => c.authorAgentId === agent || c.authorAgentId === undefined)?.body;
        return update((active) => {
          active.taskId = id;
          active.status = "done";
          if (result) active.result = result.slice(0, 12000);
          active.error = "Finished before the stop was confirmed.";
        });
      }
      if (["failed", "error", "blocked"].includes(issue.status))
        return update((active) => block(active, "Work was already blocked on the board."));
      return uncertain();
    } catch {
      session = undefined;
      uncertain();
    }
  }
  async function advance() {
    const config = context();
    const company = config.state.companyId;
    const pending = transact(
      company,
      (data) => ({
        active: data.jobs.filter((j) => j.status === "running" || j.status === "dispatching"),
        queued: data.jobs.some((j) => j.status === "queued"),
        stops: data.jobs
          .filter((j) => j.status === "cancelling")
          .map((job) => ({ job, request: data.stops![job.id].requestId })),
      }),
      false,
    );
    if (pending.stops.length)
      await Promise.all(pending.stops.map(({ job, request }) => verifyStop(config, job, request)));
    if (!pending.queued && !pending.active.length) return;
    const view = await read(false, undefined, { company, agentMap: config.state.agentMap, ...pending });
    if (!view.board) return;
    const index = directory(config, view);
    const busyDesks = new Set(
      view.tasks.filter((t) => ["todo", "in_progress", "running"].includes(t.status)).map((t) => t.slug),
    );
    const work = transact(company, (data) => {
      const leases = (data.leases ??= {});
      if (data.lease) {
        const { id, ...lease } = data.lease;
        leases[id] = lease;
        delete data.lease;
      }
      const now = Date.now();
      const reserved = new Set<string>();
      const jobs = new Map(data.jobs.map((j) => [j.id, j]));
      let activeCount = 0;
      // Reconcile every durable lease, even if the limit was reduced at restart.
      for (const active of data.jobs) {
        if (active.status === "cancelling") {
          reserved.add(active.slug);
          activeCount++;
          continue;
        }
        if (active.status !== "running" && active.status !== "dispatching") continue;
        const task = active.taskId
          ? index.tasks.get(active.taskId)
          : view.tasks.find((t) =>
              t.description.startsWith("[Office " + active.action + " " + active.id + "]"),
            );
        const lease = (leases[active.id] ??= { since: now });
        if (task) {
          active.taskId = task.id;
          active.status = "running";
          checkTask(active, task, data, config, index);
        }
        if (active.status === "running" || active.status === "dispatching") {
          // A lost response or a delayed comment only affects its own lease.
          if (!task || task.status === "done") {
            lease.incompleteSince ??= now;
            if (now - lease.incompleteSince >= 60_000)
              block(
                active,
                task
                  ? "No verified report arrived. Check Paperclip."
                  : "Could not verify this assignment. Check Paperclip before retrying.",
              );
          } else {
            delete lease.incompleteSince;
            if (now - lease.since >= 300_000)
              block(active, "The board has not finished reporting. Check the task in Paperclip.");
          }
          if (active.status === "running" || active.status === "dispatching") {
            reserved.add(active.slug);
            activeCount++;
            continue;
          }
          summarize(data, active);
        }
        delete leases[active.id];
      }

      // Claim all slots under the same transaction. Never overlap turns at one
      // desk, including conversations, independent assignments or revisions.
      const batch: { job: Job; agentId: string; body: string }[] = [];
      for (const job of data.jobs) {
        if (view.busyAgentIds === null || activeCount + batch.length >= concurrency) break;
        if (job.status !== "queued" || reserved.has(job.slug)) continue;
        const agent = index.agents.get(job.slug);
        const invalid = !index.projects.has(job.projectId);
        const prior = job.parent ? index.tasks.get(job.parent) : undefined;
        const changed =
          job.action === "revise" &&
          !(
            prior &&
            prior.status === "done" &&
            prior.slug === job.slug &&
            prior.projectId === job.projectId &&
            prior.version === job.reviewedVersion
          );
        const manager = job.parent ? jobs.get(job.parent) : undefined;
        const detached =
          job.action === "delegate" &&
          !(manager && index.reports(manager.slug).some((r) => r.slug === job.slug));
        if (
          !agent ||
          invalid ||
          changed ||
          detached ||
          ["offline", "terminated", "paused", "error", "disabled", "failed", "suspended"].includes(
            agent.status,
          )
        ) {
          block(
            job,
            changed
              ? "The reviewed report changed. Review the latest version."
              : "The agent or project is unavailable.",
          );
          if (data.busy) delete data.busy[job.id];
          summarize(data, job);
          continue;
        }
        if (
          ["working", "running"].includes(agent.status) ||
          busyDesks.has(job.slug) ||
          view.busyAgentIds?.has(agent.id)
        ) {
          const busy = (data.busy ??= {});
          busy[job.id] ??= Date.now();
          if (Date.now() - busy[job.id] >= 300_000) {
            block(job, "The agent stayed busy. Check its current tasks before retrying.");
            delete busy[job.id];
            summarize(data, job);
          }
          continue;
        }
        if (data.busy) delete data.busy[job.id];
        const body = prompt(job, data, index, view);
        job.status = "dispatching";
        leases[job.id] = { since: now };
        reserved.add(job.slug);
        batch.push({ job, agentId: agent.id, body });
      }
      if (!Object.keys(leases).length) delete data.leases;
      return batch;
    });
    if (!work.length) return;
    const labels = {
      chat: "Question",
      assign: "Assignment",
      goal: "Plan",
      delegate: "Specialist",
      summary: "Manager review",
      revise: "Revision",
    };
    let client: PaperclipClient;
    try {
      client = await boardClient();
    } catch {
      session = undefined;
      return;
    }
    // A founder can stop a batch while authentication is pending. No issue
    // has been posted by this controller yet, so these stops are definitive.
    const dispatching = transact(
      company,
      (data) => new Set(data.jobs.filter((j) => j.status === "dispatching").map((j) => j.id)),
      false,
    );
    const skipped = work.filter(({ job }) => !dispatching.has(job.id));
    if (skipped.length)
      transact(company, (data) => {
        for (const { job } of skipped) {
          const active = data.jobs.find((j) => j.id === job.id);
          if (active?.status === "cancelling" && !active.taskId) {
            active.status = "cancelled";
            delete active.error;
            if (data.stops) delete data.stops[active.id];
            if (data.leases) delete data.leases[active.id];
          }
        }
      });
    const receipts = new Map<string, string>();
    await Promise.all(
      work.map(async ({ job, agentId, body }) => {
        if (!dispatching.has(job.id)) return;
        try {
          const issue = await client.createIssue(company, {
            title: (labels[job.action] + " · " + job.text.replace(/\s+/g, " ").slice(0, 100)).replaceAll(
              "@",
              "＠",
            ),
            description: body.replaceAll("@", "＠"),
            projectId: job.projectId,
            assigneeAgentId: agentId,
            status: "todo",
            idempotencyKey: "office-" + job.id,
            allowDuplicate: true,
          });
          receipts.set(job.id, issue.id);
        } catch {
          // The board may have accepted a POST before the connection failed.
          // Recover by marker next tick, never automatically repeat the POST.
          session = undefined;
        }
      }),
    );
    if (receipts.size)
      transact(company, (data) => {
        for (const job of data.jobs) {
          const taskId = receipts.get(job.id);
          if (taskId && job.status === "cancelling") job.taskId = taskId;
          if (taskId && job.status === "dispatching") {
            job.taskId = taskId;
            job.status = "running";
          }
        }
      });
  }
  return {
    snapshot,
    submit,
    tick: () =>
      (ticking ??= advance().finally(() => {
        ticking = undefined;
      })),
  };
}
