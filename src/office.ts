import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { packageRoot } from "./generators/agent-workspace.js";
import { ownerClient } from "./paperclip/owner.js";
import { CompanyTemplateSchema } from "./schemas.js";

type OfficeOptions = { port?: string; test?: boolean; snapshot?: string };

const assets = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/app.js", "app.js"],
  ["/scene.js", "scene.js"],
  ["/style.css", "style.css"],
  ["/three.min.js", "three.min.js"],
]);

// The listener is local to this computer. Also reject cross-site requests and
// unexpected Host values, including requests from DNS rebinding domains.
export function officeServer(read: () => Promise<unknown>) {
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
    if (req.method !== "GET") {
      res.writeHead(405, { Allow: "GET" }).end();
      return;
    }
    try {
      if (req.url === "/api/office") {
        const json = JSON.stringify(await read());
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(json);
        return;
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
      const content = await readFile(join(base, file));
      const type = file.endsWith(".js") ? "javascript" : file.endsWith(".css") ? "css" : "html";
      res.writeHead(200, { "Content-Type": "text/" + type + "; charset=utf-8" }).end(content);
    } catch {
      res.writeHead(503).end("Office unavailable");
    }
  });
}

export async function officeCommand(opts: OfficeOptions) {
  const read = officeReader(resolve(".company-agents"), opts.test ? "test" : "live");
  if (opts.snapshot) {
    const json = JSON.stringify(await read(), null, 2);
    await writeFile(opts.snapshot, json + "\n", { mode: 0o600, flag: "wx" });
    console.log("Private office snapshot saved. Keep it with your workspace.");
    return;
  }
  const port = opts.port ?? "3200";
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    throw Error("Office port must be an integer from 1 to 65535.");
  const server = officeServer(read);
  server.listen(Number(port), "127.0.0.1");
  await once(server, "listening");
  console.log("Private office at http://127.0.0.1:" + Number(port) + "/");
}

type Mode = "test" | "live";

// Only project fields intended for the owner. In particular, never forward
// adapter configs, approval codes, message IDs, receipts or raw sales events.
const id = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const iso = z.iso.datetime({ offset: true });
const display = z
  .string()
  .transform((s) =>
    s
      .replace(/\b(?:owner approved|review|approval(?: code)?)[ :=]+[a-f\d]{12}\b/gi, "[approval hidden]")
      .replace(
        /(?:--approve[= ]+|\bBearer +|\b(?:password|api[_-]?key|access[_-]?token)[:=] *)[^\s,]+/gi,
        "[credential hidden]",
      ),
  );

const runtime = z.object({
  template: CompanyTemplateSchema,
  state: z.object({ companyId: id.optional(), agentMap: z.record(id, id) }),
});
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
  createdAt: iso,
  updatedAt: iso,
  startedAt: iso.nullish(),
  completedAt: iso.nullish(),
  cancelledAt: iso.nullish(),
});
const commentRow = z
  .object({ body: display, createdAt: iso })
  .transform(({ body, createdAt }) => ({ body, at: createdAt }));
type Comment = z.output<typeof commentRow>;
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

function readSales(dir: string, mode: Mode) {
  // Store creates and migrates workspaces. Open an existing file read-only instead.
  const db = new DatabaseSync(join(dir, mode === "test" ? "test" : "", "sales.sqlite"), { readOnly: true });
  try {
    const row = db.prepare("SELECT data FROM sales WHERE id = 1").get();
    const state = sales.parse(JSON.parse(String(row?.data)));
    if (state.mode !== mode) throw Error("Unexpected workspace mode");
    const drafts = state.leads.flatMap((lead) =>
      lead.messages
        .filter(
          (m) =>
            m.status === "sending" ||
            (m.status === "draft" && !lead.stopped && !state.suppression.includes(lead.email ?? "")),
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
  } finally {
    db.close();
  }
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

function boardReader(dir: string) {
  let session: Awaited<ReturnType<typeof ownerClient>> | undefined;
  let company: string | undefined;
  const cache = new Map<string, { updated: string; expires: number; comments: Comment[] }>();

  return async (config: z.output<typeof runtime>, companyId: string, signal: AbortSignal) => {
    if (company !== companyId) {
      session = undefined;
      cache.clear();
      company = companyId;
    }
    const client = (session ??= await ownerClient(dir));
    try {
      signal.throwIfAborted();
      const [members, issues] = await Promise.all([
        client.listAgents(companyId),
        client.listIssues(companyId, 100),
      ]);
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
        .filter((i) => !i.companyId || i.companyId === companyId);
      const tasks = rows.map((i) => ({
        id: i.id,
        code: i.identifier ?? i.id,
        slug: slugs.get(i.assigneeAgentId ?? "") ?? "unassigned",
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
            if (prev && prev.updated === task.updated && prev.expires > Date.now()) {
              task.comments = prev.comments;
              return;
            }
            try {
              task.comments = z.array(commentRow).parse(await client.comments(task.id, 20));
              cache.set(task.id, {
                updated: task.updated,
                expires: Date.now() + 60000,
                comments: task.comments,
              });
            } catch {
              partial = true;
            }
          }),
        );
      }
      return {
        agents,
        tasks,
        board: true,
        warnings: partial ? ["Some Paperclip comments are unavailable."] : [],
      };
    } catch (err) {
      session = undefined;
      cache.clear();
      throw err;
    }
  };
}

// Cache authentication per server, never a running/finished state between polls.
export function officeReader(dir: string, mode: Mode) {
  const board = boardReader(dir);
  let checking = false;
  async function read() {
    const config = await readFile(join(dir, "runtime.json"), "utf8")
      .then((raw) => runtime.parse(JSON.parse(raw)))
      .catch(() => undefined);
    const offline = {
      agents: config ? roster(config) : [],
      tasks: [],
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
      const current = board(config, config.state.companyId, deadline)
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
      records = readSales(dir, mode);
    } catch {
      records = { crm: false, drafts: [] };
      activity.warnings.push("No readable " + mode + " sales workspace.");
    }
    return {
      at: new Date().toISOString(),
      company: display.parse(config?.template.name ?? "Venture"),
      mode,
      ...activity,
      ...records,
    };
  }
  let pending: ReturnType<typeof read> | undefined;
  return () =>
    (pending ??= read().finally(() => {
      pending = undefined;
    }));
}
