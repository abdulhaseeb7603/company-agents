import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { packageRoot } from "./generators/agent-workspace.js";
import { ownerClient } from "./paperclip/owner.js";
import {
  OfficeActionError,
  officeActions,
  approvalCode,
  type DispatchCheck,
  type OfficeView,
} from "./office-actions.js";
import { CompanyTemplateSchema } from "./schemas.js";

type OfficeOptions = { port?: string; test?: boolean; snapshot?: string; control?: boolean };

const assets = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/app.js", "app.js"],
  ["/studio.js", "studio.js"],
  ["/controls.js", "controls.js"],
  ["/cast/distance.js", "cast/distance.js"],
  ["/cast/growth.js", "cast/growth.js"],
  ["/cast/research.js", "cast/research.js"],
  ["/cast/product.js", "cast/product.js"],
  ["/cast/sales.js", "cast/sales.js"],
  ["/cast/operations.js", "cast/operations.js"],
  ["/people.js", "people.js"],
  ["/hands.js", "hands.js"],
  ["/movement.js", "movement.js"],
  ["/handoff.js", "handoff.js"],
  ["/scene.js", "scene.js"],
  ["/style.css", "style.css"],
  ["/three.min.js", "three.min.js"],
]);

type Controls = {
  token: string;
  studio?: (id?: string) => unknown;
  detail?: (params: URLSearchParams) => Promise<unknown>;
  snapshot: () => Promise<unknown>;
  submit: (input: unknown) => Promise<{ id: string }>;
};

// A different 256-bit capability is printed in the URL fragment for each launch.
// Fragments are not sent by browsers in requests, including access logs.
function authorized(req: IncomingMessage, token: string) {
  const actual = Buffer.from(req.headers.authorization ?? "");
  const expected = Buffer.from("Bearer " + token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function json(res: ServerResponse, code: number, value: unknown) {
  const body = JSON.stringify(value, (_key, data) => (typeof data === "string" ? redact(data) : data));
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" }).end(body);
}

const maxBytes = 32 * 1024;
async function submitAction(req: IncomingMessage, res: ServerResponse, controls: Controls) {
  if (
    req.headers["content-encoding"] ||
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "")
  ) {
    return json(res, 415, { error: "Send a JSON request." });
  }
  const chunks: Buffer[] = [];
  let length = 0;
  const tooLarge = () => json(res, 413, { error: "Request exceeds 32 KiB." });
  if (Number(req.headers["content-length"]) > maxBytes) return tooLarge();
  for await (const chunk of req) {
    length += chunk.length;
    if (length > maxBytes) return tooLarge();
    chunks.push(chunk);
  }
  let input: unknown;
  try {
    input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    return json(res, 400, { error: "Malformed JSON." });
  }
  const receipt = await controls.submit(input);
  // No board objects, model configuration, or private ledger rows in a receipt.
  return json(res, 200, { id: receipt.id });
}

// The listener is local to this computer. Also reject cross-site requests and
// unexpected Host values, including requests from DNS rebinding domains.
export function officeServer(read: () => Promise<unknown>, controls?: Controls) {
  // Validators only cover the snapshot content. An advancing poll clock
  // should not force every tab to download and rebuild the entire roster.
  // Keep the validator opaque; never expose a digest of pre-redaction data.
  const assetEpoch = randomBytes(8).toString("hex");
  let lastHash: string | undefined,
    validator = "";
  async function projection(room?: string) {
    const data = controls?.studio ? controls.studio(room) : await read();
    const value =
      controls && !controls.studio ? { ...(data as object), control: await controls.snapshot() } : data;
    const at =
      value && typeof value === "object" && "at" in value && iso.safeParse(value.at).success
        ? String(value.at)
        : undefined;
    const stable = at ? { ...(value as object), at: undefined } : value;
    const hash = createHash("sha256").update(JSON.stringify(stable)).digest("hex");
    if (hash !== lastHash) {
      validator = 'W/"' + randomBytes(16).toString("hex") + '"';
      lastHash = hash;
    }
    return { value, at, validator };
  }
  let pending: ReturnType<typeof projection> | undefined;
  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    const authority = "127.0.0.1" + (req.socket.localPort === 80 ? "" : ":" + req.socket.localPort);
    const site = req.headers["sec-fetch-site"];
    const origin = req.headers.origin;
    if (
      req.headers.host !== authority ||
      (origin !== undefined && origin !== "http://" + authority) ||
      (site !== undefined && site !== "same-origin" && site !== "none")
    ) {
      res.writeHead(403).end();
      return;
    }
    const detail = !!controls?.detail && req.url?.startsWith("/api/studio?");
    const api = req.url === "/api/office" || detail;
    if (api && controls && !authorized(req, controls.token)) {
      return json(res, 401, { error: "Open the private founder URL from the current terminal." });
    }
    try {
      if (detail && controls?.detail && req.method === "GET") {
        return json(res, 200, await controls.detail(new URLSearchParams(req.url!.slice(12))));
      }
      if (api && !detail && controls && req.method === "POST") {
        if (origin !== "http://" + authority || (site !== undefined && site !== "same-origin")) {
          return json(res, 403, { error: "This action must originate from the office." });
        }
        await submitAction(req, res, controls);
        pending = undefined;
        return;
      }
      if (req.method !== "GET") {
        res.writeHead(405, { Allow: api && controls ? "GET, POST" : "GET" }).end();
        return;
      }
      if (api) {
        // A second founder tab may be looking at a different folder.
        const room = req.headers["x-office-room"];
        if (!controls?.studio && !pending) {
          const request = projection().finally(() => {
            if (pending === request) pending = undefined;
          });
          pending = request;
        }
        const snapshot = controls?.studio
          ? await projection(typeof room === "string" ? room : undefined)
          : (await pending)!;
        res.setHeader("ETag", snapshot.validator);
        if (snapshot.at) res.setHeader("X-Office-At", snapshot.at);
        if (req.headers["if-none-match"] === snapshot.validator) {
          res.writeHead(304).end();
          return;
        }
        return json(res, 200, snapshot.value);
      }
      const file = assets.get(req.url ?? "");
      if (!file) {
        res.writeHead(404).end();
        return;
      }
      const base =
        file === "three.min.js"
          ? dirname(createRequire(import.meta.url).resolve("three"))
          : join(packageRoot, "office");
      const path = join(base, file);
      // Only static, non-private scripts and styles may use the browser cache.
      if (file !== "index.html") {
        const info = await stat(path, { bigint: true });
        const tag = 'W/"' + assetEpoch + "-" + info.mtimeNs + "-" + info.size + '"';
        res.setHeader("Cache-Control", "private, no-cache");
        res.setHeader("ETag", tag);
        if (req.headers["if-none-match"] === tag) {
          res.writeHead(304).end();
          return;
        }
      }
      const content = await readFile(path);
      const type = file.endsWith(".js") ? "javascript" : file.endsWith(".css") ? "css" : "html";
      res.writeHead(200, { "Content-Type": "text/" + type + "; charset=utf-8" }).end(content);
    } catch (error) {
      if (api) {
        if (error instanceof z.ZodError) return json(res, 400, { error: "Invalid office request." });
        if (error instanceof OfficeActionError) return json(res, 409, { error: error.message });
        return json(res, 503, { error: "Office unavailable. Check the board before retrying." });
      }
      res.writeHead(503).end("Office unavailable");
    }
  });
}

export async function officeCommand(opts: OfficeOptions) {
  if (opts.control && opts.snapshot) throw Error("Founder controls require the live office server.");
  const dir = resolve(".company-agents");
  const read = officeReader(dir, opts.test ? "test" : "live", !!opts.snapshot);
  if (opts.snapshot) {
    const json = JSON.stringify(await read(), null, 2);
    await writeFile(opts.snapshot, json + "\n", { mode: 0o600, flag: "wx" });
    console.log("Private office snapshot saved. Keep it with your workspace.");
    return;
  }
  const port = opts.port ?? "3200";
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    throw Error("Office port must be an integer from 1 to 65535.");
  const controls = opts.control ? await makeControls(dir, read) : undefined;
  const server = officeServer(read, controls);
  server.listen(Number(port), "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + Number(port) + "/";
  if (controls) {
    let running = false;
    let warned = false;
    const step = async () => {
      if (running) return;
      running = true;
      try {
        await controls.tick();
        warned = false;
      } catch {
        // Never print raw backend exceptions. A later tick resumes durable work.
        if (!warned) console.warn("Delegation paused. Check the local board and worker status.");
        warned = true;
      } finally {
        running = false;
      }
    };
    // Batch bursts of founder commands without making a new assignment
    // wait for the two-second reconciliation timer. A busy tick stays single.
    let wake: ReturnType<typeof setTimeout> | undefined;
    const submit = controls.submit;
    controls.submit = async (input) => {
      const receipt = await submit(input);
      wake ??= setTimeout(() => {
        wake = undefined;
        void step();
      }, 50);
      return receipt;
    };
    const timer = setInterval(step, 2000);
    server.once("close", () => {
      clearInterval(timer);
      clearTimeout(wake);
    });
    void step();
    console.log("Private founder URL (keep this secret) " + url + "#control=" + controls.token);
  } else {
    console.log("Private office at " + url);
  }
}

type Mode = "test" | "live";

// Only project fields intended for the owner. In particular, never forward
// adapter configs, approval codes, message IDs, receipts or raw sales events.
const id = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const iso = z.iso.datetime({ offset: true });
const approvals = new RegExp(approvalCode, "gi");
function redact(s: string) {
  return s
    .replace(approvals, "[approval hidden]")
    .replace(
      /(?:--approve[= ]+|#control=|\bBearer +|\b(?:password|api[_-]?key|access[_-]?token)[:=] *)[^\s,]+/gi,
      "[credential hidden]",
    );
}
const display = z.string().transform(redact);

// Export only the founder-visible projection, never dispatch leases, request
// fingerprints, or arbitrary ledger fields. A replay cannot take a write lease.
const historySchema = z.object({
  jobs: z.array(
    z.object({
      id,
      slug: id,
      projectId: id,
      text: display,
      at: iso,
      action: z.enum(["chat", "assign", "goal", "delegate", "summary", "revise"]),
      status: z.enum(["queued", "dispatching", "running", "cancelling", "cancelled", "done", "blocked"]),
      stopRequested: z.boolean().optional(),
      taskId: id.optional(),
      thread: id.optional(),
      parent: id.optional(),
      reviewedVersion: id.optional(),
      result: display.optional(),
      error: display.optional(),
      routing: display.optional(),
    }),
  ),
  approvals: z.array(
    z.object({
      taskId: id,
      version: id,
      decision: z.enum(["approved", "changes_requested"]),
      at: iso,
      text: display.optional(),
    }),
  ),
});

function readHistory(dir: string, company: string) {
  const file = join(dir, "office.sqlite");
  if (!existsSync(file)) return;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const row = db.prepare("SELECT data FROM office WHERE company=?").get(company);
    return row ? historySchema.parse(JSON.parse(String(row.data))) : undefined;
  } finally {
    db.close();
  }
}

const runtime = z.object({
  template: CompanyTemplateSchema,
  state: z.object({ companyId: id.optional(), projectId: id.optional(), agentMap: z.record(id, id) }),
});
const projectAction = z.strictObject({
  action: z.literal("project"),
  requestId: z.uuid(),
  text: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^\p{Cc}<>]+$/u)
    .refine((s) => s === redact(s)),
});

// A project action can only name a room in this workspace. Never pass an
// arbitrary Paperclip project spec, execution policy, environment, or repository.
async function createRoom(dir: string, input: unknown, getClient: () => ReturnType<typeof ownerClient>) {
  const request = projectAction.parse(input);
  const config = runtime.parse(JSON.parse(await readFile(join(dir, "runtime.json"), "utf8")));
  const company = config.state.companyId;
  if (!company) throw new OfficeActionError("Initialize the company before adding a project.");
  const client = await getClient();
  const result = await client.createProject(company, request.text, "office-project-" + request.requestId);
  return { id: id.parse(result.id) };
}

export async function makeControls(dir: string, read: ReturnType<typeof officeReader>) {
  const config = await readFile(join(dir, "runtime.json"), "utf8")
    .then((raw) => runtime.parse(JSON.parse(raw)))
    .catch(() => undefined);
  if (!config?.state.companyId) throw Error("Start the founder office in an initialized company directory.");
  const actions = officeActions(
    dir,
    async (force, taskId, check) => {
      const view = await read(force, taskId);
      // A temporary project endpoint outage must not invalidate pending jobs.
      if (!view.projectsAvailable) return { ...view, board: false };
      if (!check || view.tasks.length < 100) return view;
      return reconcileOlder(view, check, await read.getClient());
    },
    read.getClient,
  );
  return {
    token: randomBytes(32).toString("base64url"),
    tick: () => actions.tick(),
    snapshot: () => actions.snapshot(),
    submit: (input: unknown) =>
      input && typeof input === "object" && "action" in input && input.action === "project"
        ? createRoom(dir, input, read.getClient)
        : actions.submit(input),
  };
}

const projectRow = z.object({ id, name: display, companyId: id });
const agentRow = z.object({
  id,
  companyId: id.optional(),
  name: display,
  role: display.optional(),
  status: id,
  reportsTo: id.nullish(),
});
const issueRow = z.object({
  id,
  companyId: id.optional(),
  identifier: display.nullish(),
  title: display,
  description: display.nullish(),
  status: id,
  assigneeAgentId: id.nullish(),
  projectId: id.nullish(),
  createdAt: iso,
  updatedAt: iso,
  startedAt: iso.nullish(),
  completedAt: iso.nullish(),
  cancelledAt: iso.nullish(),
});
const commentRow = z
  .object({ body: display, createdAt: iso, authorAgentId: id.nullish() })
  .transform(({ body, createdAt, authorAgentId }) => ({ body, at: createdAt, authorAgentId }));
type Comment = z.output<typeof commentRow>;
// A dispatch-only projection. The browser still receives exactly the recent
// window. Neither supplementary issues nor the assignee index enter the UI.
async function reconcileOlder(
  view: OfficeView,
  check: DispatchCheck,
  client: Awaited<ReturnType<typeof ownerClient>>,
): Promise<OfficeView> {
  const tasks = [...view.tasks];
  // A missing or saturated index postpones fresh dispatches one tick.
  // Already leased work must still reconcile, including newly finished plans.
  let busyAgentIds: Set<string> | null = null;
  if (check.queued) {
    // Use one narrow company-scoped query instead of polling every desk.
    const rows = z
      .array(z.object({ companyId: id.optional(), assigneeAgentId: id.nullish(), status: id }))
      .parse(await client.officeIssues(check.company));
    if (rows.length < 1000)
      busyAgentIds = new Set(
        rows.flatMap((row) =>
          (!row.companyId || row.companyId === check.company) &&
          row.assigneeAgentId &&
          ["todo", "in_progress", "running"].includes(row.status)
            ? [row.assigneeAgentId]
            : [],
        ),
      );
  }
  const missing = check.active.filter(
    (job) =>
      !tasks.some((t) =>
        job.taskId
          ? t.id === job.taskId
          : t.description.startsWith("[Office " + job.action + " " + job.id + "]"),
      ),
  );
  // At most twelve active office turns. Reconcile in small groups and always
  // verify assignment and scope before retrieving any private comment text.
  for (let i = 0; i < missing.length; i += 4) {
    await Promise.all(
      missing.slice(i, i + 4).map(async (job) => {
        const agent = check.agentMap[job.slug];
        if (!agent || !view.agents.some((a) => a.slug === job.slug && a.id === agent)) return;
        const marker = "[Office " + job.action + " " + job.id + "]";
        const rows = job.taskId
          ? [
              await client.officeIssue(job.taskId).catch((e) => {
                if (e?.status === 404) return;
                throw e;
              }),
            ]
          : await client.officeIssues(check.company, { agent, marker: job.id });
        const issue = rows
          .map((row) => issueRow.safeParse(row).data)
          .find(
            (row) =>
              row &&
              row.companyId === check.company &&
              row.assigneeAgentId === agent &&
              row.projectId === job.projectId &&
              (job.taskId ? row.id === job.taskId : row.description?.startsWith(marker + "\n")),
          );
        if (!issue) return;
        const comments =
          issue.status === "done"
            ? z
                .array(commentRow)
                .parse(await client.comments(issue.id, 20))
                .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
            : [];
        tasks.push({
          id: issue.id,
          slug: job.slug,
          projectId: job.projectId,
          title: issue.title,
          description: issue.description ?? "",
          status: issue.status,
          comments,
          version: createHash("sha256")
            .update(JSON.stringify([issue, comments]))
            .digest("hex"),
        });
      }),
    );
  }
  return { ...view, tasks, busyAgentIds };
}

const sales = z.object({
  mode: z.enum(["test", "live"]),
  chosen: id.optional(),
  ideas: z.array(z.object({ id, offer: display })),
  review: z.object({ summary: display, decisions: z.array(display), at: iso }).optional(),
  suppression: z.array(z.string()),
  leads: z.array(
    z.object({
      id,
      company: display.optional(),
      email: display.optional(),
      stopped: z.boolean().optional(),
      signal: z.object({ company: display.optional(), title: display }),
      payment: z.object({ amount: z.number().int().nonnegative() }).optional(),
      messages: z.array(
        z.object({
          status: z.enum(["draft", "sending", "sent", "cancelled"]),
          kind: id,
          sender: display,
          subject: display,
          text: display,
          at: iso,
        }),
      ),
    }),
  ),
});

function projectSales(raw: string, mode: Mode) {
  const state = sales.parse(JSON.parse(raw));
  if (state.mode !== mode) throw Error("Unexpected workspace mode");
  const suppressed = new Set(state.suppression);

  const drafts = state.leads.flatMap((lead) =>
    lead.messages
      .filter(
        (m) =>
          m.status === "sending" ||
          (m.status === "draft" && !lead.stopped && !suppressed.has(lead.email ?? "")),
      )
      .map((m) => ({
        id: lead.id,
        slug: "sales",
        company: lead.company || lead.signal.company || lead.signal.title,
        from: m.sender,
        to: lead.email ?? "",
        kind: m.kind,
        subject: m.subject,
        body: m.text,
        at: m.at,
        status: m.status,
      })),
  );
  return {
    crm: true,
    drafts,
    review: state.review,
    idea: state.ideas.find((idea) => idea.id === state.chosen)?.offer,
    stats: {
      signals: state.leads.length,
      sent: state.leads.reduce((sum, l) => sum + l.messages.filter((m) => m.status === "sent").length, 0),
      paid: state.leads.filter((l) => l.payment).length,
      revenueCents: state.leads.reduce((sum, l) => sum + (l.payment?.amount ?? 0), 0),
    },
  };
}

// The source can be replaced by a different process. Compare its actual
// contents rather than coarse file timestamps, and fail closed on read errors.
function salesReader(dir: string, mode: Mode) {
  let last: { hash: string; view: ReturnType<typeof projectSales> } | undefined;
  return () => {
    const db = new DatabaseSync(join(dir, mode === "test" ? "test" : "", "sales.sqlite"), { readOnly: true });
    try {
      const raw = String(db.prepare("SELECT data FROM sales WHERE id = 1").get()?.data);
      const hash = createHash("sha256").update(raw).digest("hex");
      if (last?.hash !== hash) last = { hash, view: projectSales(raw, mode) };
      return last.view;
    } finally {
      db.close();
    }
  };
}

function roster(config: z.output<typeof runtime>, rows: z.output<typeof agentRow>[] = []) {
  const configured = config.template.agents.map((a) => ({
    id: config.state.agentMap[a.slug] ?? a.slug,
    slug: a.slug,
    name: display.parse(a.name),
    role: display.parse(a.role),
    status: "offline",
    manager: a.reportsTo,
  }));
  const byId = new Map(configured.map((a) => [a.id, a]));
  const slug = (key: string) => byId.get(key)?.slug ?? key;
  for (const row of rows) {
    const agent = byId.get(row.id);
    byId.set(row.id, {
      id: row.id,
      slug: slug(row.id),
      name: row.name,
      role: row.role ?? agent?.role ?? "general",
      status: row.status,
      manager: row.reportsTo === undefined ? agent?.manager : row.reportsTo ? slug(row.reportsTo) : undefined,
    });
  }
  return [...byId.values()];
}

// Share both the pending login and the authenticated client across board reads,
// project creation and issue dispatch. Never automatically retry a board write.
function loginCache(dir: string) {
  let pending: ReturnType<typeof ownerClient> | undefined;
  return {
    getClient: () =>
      (pending ??= ownerClient(dir).catch((error) => {
        pending = undefined;
        throw error;
      })),
    clear: () => {
      pending = undefined;
    },
  };
}

function boardReader(session: ReturnType<typeof loginCache>) {
  let company: string | undefined;
  const cache = new Map<
    string,
    { updated: string; expires: number; comments: Comment[]; metadata: string; version: string }
  >();

  return async (
    config: z.output<typeof runtime>,
    companyId: string,
    signal: AbortSignal,
    force: boolean,
    taskId?: string,
  ) => {
    if (company !== companyId) {
      if (company) session.clear();
      cache.clear();
      company = companyId;
    }
    const client = await session.getClient();
    try {
      signal.throwIfAborted();
      const [members, issues, available] = await Promise.all([
        client.listAgents(companyId),
        client.listIssues(companyId, 100),
        client
          .listProjects(companyId)
          .then((rows) => z.array(projectRow).parse(rows))
          .catch(() => undefined),
      ]);
      const projects = (available ?? [])
        .filter((p) => p.companyId === companyId)
        .map(({ id, name }) => ({ id, name }));
      const projectIds = new Set(projects.map((p) => p.id));
      const defaultProjectId = projects.find((p) => p.id === config.state.projectId)?.id ?? projects[0]?.id;
      const agents = roster(
        config,
        z
          .array(agentRow)
          .parse(members)
          .filter((a) => !a.companyId || a.companyId === companyId),
      );
      const slugs = new Map(agents.map((a) => [a.id, a.slug]));
      const rows = z
        .array(issueRow)
        .parse(issues)
        .filter((i) => !i.companyId || i.companyId === companyId)
        .slice(0, 100);
      const tasks = rows.map((i) => ({
        id: i.id,
        code: i.identifier ?? i.id,
        slug: slugs.get(i.assigneeAgentId ?? "") ?? "unassigned",
        projectId: i.projectId && projectIds.has(i.projectId) ? i.projectId : undefined,
        version: "",
        title: i.title,
        description: i.description ?? "",
        status: i.status,
        created: i.createdAt,
        started: i.startedAt ?? undefined,
        updated: i.updatedAt,
        finished: i.completedAt ?? i.cancelledAt ?? undefined,
        comments: [] as Comment[],
      }));

      // Reuse unchanged threads, bound request concurrency and drop old entries.
      const current = new Set(tasks.map((t) => t.id));
      for (const key of cache.keys()) if (!current.has(key)) cache.delete(key);
      let partial = false;
      for (let i = 0; i < tasks.length; i += 6) {
        signal.throwIfAborted();
        await Promise.all(
          tasks.slice(i, i + 6).map(async (task) => {
            const prev = cache.get(task.id);
            const metadata = JSON.stringify(task);
            const refresh = force && (!taskId || taskId === task.id);
            if (!refresh && prev && prev.updated === task.updated && prev.expires > Date.now()) {
              task.comments = prev.comments;
              if (prev.metadata === metadata) {
                task.version = prev.version;
                return;
              }
            } else {
              try {
                task.comments = z
                  .array(commentRow)
                  .parse(await client.comments(task.id, 20))
                  .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
              } catch {
                cache.delete(task.id);
                partial = true;
                return;
              }
            }
            // Author metadata is used for routing. Founder approval binds the
            // visible report text and assignment, including each comment timestamp.
            const visible = { ...task, comments: task.comments.map(({ body, at }) => ({ body, at })) };
            task.version = createHash("sha256").update(JSON.stringify(visible)).digest("hex");
            // A completed issue can briefly precede its worker's final comment.
            if (
              task.status === "done" &&
              !task.comments.some(
                (c) =>
                  c.body.trim() &&
                  (c.authorAgentId === undefined ||
                    (c.authorAgentId && slugs.get(c.authorAgentId) === task.slug)),
              )
            )
              cache.delete(task.id);
            else
              cache.set(task.id, {
                updated: task.updated,
                expires: task.comments === prev?.comments ? prev.expires : Date.now() + 60000,
                metadata,
                version: task.version,
                comments: task.comments,
              });
          }),
        );
      }
      return {
        agents,
        tasks,
        projects,
        projectsAvailable: !!available,
        defaultProjectId,
        board: true,
        warnings: [
          ...(partial ? ["Some Paperclip comments are unavailable."] : []),
          ...(available ? [] : ["Project directory is unavailable."]),
        ],
      };
    } catch (err) {
      if (err instanceof Error && "status" in err && (err.status === 401 || err.status === 403))
        session.clear();
      cache.clear();
      throw err;
    }
  };
}

// Cache authentication per server, never a running/finished state between polls.
export function officeReader(dir: string, mode: Mode, includeHistory = false) {
  const session = loginCache(dir);
  const board = boardReader(session);
  const readSales = salesReader(dir, mode);
  let checking = false;
  let last: { raw: string; config: z.output<typeof runtime> } | undefined;
  async function read(force: boolean, taskId?: string) {
    const config = await readFile(join(dir, "runtime.json"), "utf8")
      .then((raw) => {
        if (last?.raw !== raw) last = { raw, config: runtime.parse(JSON.parse(raw)) };
        return last.config;
      })
      .catch(() => undefined);
    const offline = {
      agents: config ? roster(config) : [],
      tasks: [],
      projects: [],
      projectsAvailable: false,
      defaultProjectId: undefined,
      board: false,
      warnings: [
        config?.state.companyId ? "Paperclip is offline or inaccessible." : "Paperclip is not configured.",
      ],
    };
    // A stalled local service must not freeze the CRM or accumulate polls.
    let activity: typeof offline | Awaited<ReturnType<typeof board>> = offline;
    if (config?.state.companyId && !checking) {
      checking = true;
      const deadline = AbortSignal.timeout(6000);
      const current = board(config, config.state.companyId, deadline, force, taskId)
        .catch(() => offline)
        .finally(() => {
          checking = false;
        });
      activity = await Promise.race([
        current,
        new Promise<typeof offline>((done) =>
          deadline.addEventListener("abort", () => done(offline), { once: true }),
        ),
      ]);
    }
    let records;
    try {
      records = readSales();
    } catch {
      records = { crm: false, drafts: [] };
      activity.warnings.push("No readable " + mode + " sales workspace.");
    }
    let history;
    if (includeHistory && config?.state.companyId) {
      try {
        history = readHistory(dir, config.state.companyId);
      } catch {
        activity.warnings.push("Saved conversations and decisions are unavailable.");
      }
    }
    return {
      ...(history && { history }),
      at: new Date().toISOString(),
      company: display.parse(config?.template.name ?? "Venture"),
      mode,
      ...activity,
      ...records,
    };
  }
  let pending: ReturnType<typeof read> | undefined;
  const poll = async (force = false, taskId?: string) => {
    // Approval preflight must follow any older in-flight poll and bypass cached comments.
    while (force && pending) await pending;
    return (pending ??= read(force, taskId).finally(() => {
      pending = undefined;
    }));
  };
  return Object.assign(poll, { getClient: session.getClient });
}
