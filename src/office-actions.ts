// Local operator commands. Only this module, never an agent, can enqueue work
// on the founder's behalf. Board completion and founder signoff are distinct.
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, closeSync, openSync, readFileSync } from "node:fs";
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
  z.strictObject({ ...post, action: z.literal("chat"), thread: z.uuid().optional() }),
  z.strictObject({ ...post, action: z.literal("assign") }),
  z.strictObject({ ...post, action: z.literal("goal") }),
  z.strictObject({ ...review, action: z.literal("approve"), text: message.optional() }),
  z.strictObject({ ...review, action: z.literal("revise"), text: message }),
]);

type OfficeView = {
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
  status: "queued" | "dispatching" | "running" | "done" | "blocked";
  taskId?: string;
  thread?: string;
  parent?: string;
  reviewedVersion?: string;
  result?: string;
  error?: string;
  routing?: string;
};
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
  lease?: { id: string; since: number; incompleteSince?: number };
  busy?: Record<string, number>;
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

function member(config: Context, view: OfficeView, slug: string) {
  return view.agents.find((a) => a.slug === slug && a.id === config.state.agentMap[slug]);
}
function reports(config: Context, view: OfficeView, manager: string) {
  return config.template.agents
    .filter(
      (a) =>
        a.slug !== manager && a.reportsTo === manager && member(config, view, a.slug)?.manager === manager,
    )
    .slice(0, 24);
}

function prompt(job: Job, data: Ledger, config: Context, view: OfficeView) {
  const project = view.projects.find((p) => p.id === job.projectId)?.name;
  const role = config.template.agents.find((a) => a.slug === job.slug);
  const header = "[Office " + job.action + " " + job.id + "]\n";
  const details = { project, role: role?.goals[0], founder: job.text };
  // Ground a desk conversation in actual project work. Never import unrelated
  // chats or any private history from the other rooms.
  const recent = view.tasks
    .filter(
      (t) =>
        t.projectId === job.projectId && t.slug === job.slug && !t.description.startsWith("[Office chat "),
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
      const team = reports(config, view, job.slug);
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
      const original = view.tasks.find((t) => t.id === job.parent)!;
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
function delegate(plan: Job, data: Ledger, config: Context, view: OfficeView) {
  const team = reports(config, view, plan.slug);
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

function summarize(data: Ledger, job: Job) {
  if (job.action !== "delegate") return;
  const plan = data.jobs.find((j) => j.id === job.parent)!;
  const siblings = data.jobs.filter((j) => j.parent === plan.id);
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

function checkTask(job: Job, task: Task, data: Ledger, config: Context, view: OfficeView) {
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
    if (job.action === "goal") delegate(job, data, config, view);
  } else if (["cancelled", "canceled", "blocked", "failed", "error"].includes(task.status)) {
    block(job, "Paperclip reported " + task.status + ". Inspect the task for details.");
  }
  summarize(data, job);
}

export function officeActions(
  dir: string,
  read: (force?: boolean) => Promise<OfficeView>,
  getClient?: () => Promise<PaperclipClient>,
) {
  const path = join(dir, "office.sqlite");
  const context = () => settings.parse(JSON.parse(readFileSync(join(dir, "runtime.json"), "utf8")));
  // Keep transactions synchronous. Persist both the request receipt and any
  // enqueued job before the first board write. Never hold SQLite across I/O.
  function transact<T>(company: string, fn: (state: Ledger) => T, write = true): T {
    closeSync(openSync(path, "a", 0o600));
    chmodSync(path, 0o600);
    const db = new DatabaseSync(path);
    try {
      db.exec(
        "PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS office(company TEXT PRIMARY KEY, data TEXT NOT NULL)",
      );
      db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
      const old = db.prepare("SELECT data FROM office WHERE company=?").get(company);
      const state: Ledger = old ? JSON.parse(String(old.data)) : { jobs: [], approvals: [], requests: {} };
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
    return transact(context().state.companyId, ({ jobs, approvals }) => ({ jobs, approvals }), false);
  }
  async function submit(input: unknown): Promise<{ id: string }> {
    const parsed = command.safeParse(input);
    if (!parsed.success) reject("Check the command fields. Text must be 1 to 3000 characters.");
    const cmd = parsed.data;
    if (
      cmd.text &&
      /#control=|\bBearer +|--approve[= ]|\b(?:password|api[_-]?key|access[_-]?token)[:=]/i.test(cmd.text)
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
    const view = await read(true);
    if (!view.board) reject("Connect the private board before submitting work.");
    return transact(company, (data) => {
      const replay = duplicate(data);
      if (replay) return { id: replay };
      let id: string;
      if (cmd.action === "approve" || cmd.action === "revise") {
        const task = view.tasks.find((t) => t.id === cmd.taskId);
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
          if (!task.projectId || !member(config, view, task.slug))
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
        if (!view.projects.some((p) => p.id === cmd.projectId)) reject("Select a current company project.");
        if (!member(config, view, cmd.slug)) reject("Select a configured agent.");
        if (cmd.action === "goal" && !reports(config, view, cmd.slug).length)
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
  async function advance() {
    const config = context();
    const company = config.state.companyId;
    const pending = transact(
      company,
      (data) => data.jobs.some((j) => ["queued", "running", "dispatching"].includes(j.status)),
      false,
    );
    if (!pending) return;
    const view = await read();
    if (!view.board) return;
    const work = transact(company, (data) => {
      const active = data.jobs.find((j) => j.status === "running" || j.status === "dispatching");
      if (active) {
        const task = view.tasks.find((t) =>
          active.taskId
            ? t.id === active.taskId
            : t.description.startsWith("[Office " + active.action + " " + active.id + "]"),
        );
        const now = Date.now();
        const lease = (data.lease ??= { id: active.id, since: now });
        if (task) {
          active.taskId = task.id;
          active.status = "running";
          checkTask(active, task, data, config, view);
        }
        if (active.status === "running" || active.status === "dispatching") {
          // A final comment may arrive after completion or be unreadable; jobs
          // can also leave the recent-issues window. Give the board time to
          // converge, then flag the receipt without reissuing any assignment.
          if (!task || task.status === "done") {
            lease.incompleteSince ??= now;
            if (now - lease.incompleteSince < 60_000) return;
            block(
              active,
              task
                ? "No verified report arrived. Check Paperclip."
                : "Could not verify this assignment. Check Paperclip before retrying.",
            );
          } else {
            delete lease.incompleteSince;
            if (now - lease.since < 300_000) return;
            block(active, "The board has not finished reporting. Check the task in Paperclip.");
          }
          summarize(data, active);
        }
        delete data.lease;
      }
      // One outstanding office turn per board keeps a single-slot local model
      // usable. Independent, non-office jobs must also finish at the same desk.
      for (const job of data.jobs.filter((j) => j.status === "queued")) {
        const agent = member(config, view, job.slug);
        const invalid = !view.projects.some((p) => p.id === job.projectId);
        const changed =
          job.action === "revise" &&
          !view.tasks.some(
            (t) =>
              t.id === job.parent &&
              t.status === "done" &&
              t.slug === job.slug &&
              t.projectId === job.projectId &&
              t.version === job.reviewedVersion,
          );
        const manager = data.jobs.find((j) => j.id === job.parent);
        const detached =
          job.action === "delegate" &&
          !(manager && reports(config, view, manager.slug).some((r) => r.slug === job.slug));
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
          view.tasks.some(
            (t) => t.slug === job.slug && ["todo", "in_progress", "running"].includes(t.status),
          )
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
        const body = prompt(job, data, config, view);
        job.status = "dispatching";
        data.lease = { id: job.id, since: Date.now() };
        return { job, agent, body };
      }
    });
    if (!work) return;
    const { job, agent, body } = work;
    const labels = {
      chat: "Question",
      assign: "Assignment",
      goal: "Plan",
      delegate: "Specialist",
      summary: "Manager review",
      revise: "Revision",
    };
    try {
      const client = getClient ? await getClient() : (session ??= await ownerClient(dir));
      const issue = await client.createIssue(company, {
        title: (labels[job.action] + " · " + job.text.replace(/\s+/g, " ").slice(0, 100)).replaceAll(
          "@",
          "＠",
        ),
        description: body.replaceAll("@", "＠"),
        projectId: job.projectId,
        assigneeAgentId: agent.id,
        status: "todo",
        idempotencyKey: "office-" + job.id,
        allowDuplicate: true,
      });
      transact(company, (data) => {
        const owned = data.jobs.find((j) => j.id === job.id)!;
        if (owned.status === "dispatching") {
          owned.taskId = issue.id;
          owned.status = "running";
        }
      });
    } catch {
      // A transport failure may have happened *after* creation. The next tick
      // reconciles the private marker. Never automatically repeat a POST.
      session = undefined;
    }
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
