import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Store, type Lead } from "../src/business/store.js";
import { officeCommand, officeReader, officeServer } from "../src/office.js";
import { createOwner } from "../src/paperclip/owner.js";

let dir: string;
const at = "2026-11-02T09:10:00.000Z";
const later = "2026-11-02T09:20:00.000Z";
const lead: Lead = {
  id: "P1",
  email: "lead@example.org",
  stage: "qualified",
  replies: [],
  signal: { title: "Studio", text: "private context", source: "fixture", url: "https://example.org" },
  messages: [
    {
      id: "private-id",
      at,
      sender: "founder@example.org",
      status: "draft",
      kind: "intro",
      subject: "A question",
      text: "Hello, Studio!\n\nIs <proof> & quality the issue?",
    },
  ],
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "office-"));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

it("opens only existing sales databases in the requested mode, without writes or leaking private metadata", async () => {
  const read = officeReader(dir, "test");
  expect(await read()).toMatchObject({ board: false, crm: false, agents: [], tasks: [], drafts: [] });
  expect(await readdir(dir)).toEqual([]);

  const store = new Store(join(dir, "test"), "test");
  store.state.review = { at, summary: "Check the copy", decisions: ["Confirm the subject"] };
  store.state.events.push({ at, what: "P1 owner approved 123456abcdef. SMTP submission pending." });
  store.state.leads.push(
    structuredClone(lead),
    { ...lead, id: "P2", email: "private@example.org" },
    { ...lead, id: "P3", stopped: true },
  );
  store.state.suppression.push("private@example.org");
  store.save();
  const db = join(dir, "test", "sales.sqlite");
  const prior = await readFile(db);
  const result = await read();
  expect(result).toMatchObject({
    crm: true,
    board: false,
    mode: "test",
    review: store.state.review,
    stats: { signals: 3, paid: 0, revenueCents: 0, sent: 0 },
    drafts: [
      {
        id: "P1",
        slug: "sales",
        company: "Studio",
        from: "founder@example.org",
        to: lead.email,
        subject: lead.messages[0].subject,
        body: lead.messages[0].text,
        at,
        status: "draft",
      },
    ],
  });
  expect(JSON.stringify(result)).not.toMatch(/private|123456abcdef/);
  expect(await readFile(db)).toEqual(prior);

  store.state.leads[0].messages[0].status = "sending";
  store.save();
  expect((await read()).drafts[0].status).toBe("sending");
  store.state.leads[0].messages[0].status = "sent";
  store.state.leads[0].payment = { ref: "private-ref", amount: 3500, verified: "operator", at };
  store.save();
  expect(await read()).toMatchObject({ drafts: [], stats: { sent: 1, paid: 1, revenueCents: 3500 } });
  expect(await officeReader(dir, "live")()).toMatchObject({ crm: false, drafts: [] });
  store.state.mode = "live";
  store.save();
  store.close();
  expect(await read()).toMatchObject({ crm: false, drafts: [] });
});

async function configure() {
  const role = { role: "general", budget: 30, goals: ["Check"], heartbeat: "0 9 * * *", toolsets: [] };
  await writeFile(
    join(dir, "runtime.json"),
    JSON.stringify({
      template: {
        name: "Team",
        mission: "Review each new lead",
        agents: [
          { ...role, slug: "growth", name: "Manager" },
          { ...role, slug: "sales", name: "Sales", reportsTo: "growth" },
        ],
      },
      state: { companyId: "team", agentMap: { growth: "a1", sales: "a2" } },
      model: { token: "secret" },
    }),
  );
  await createOwner(dir);
}

it("coalesces polls, includes routine jobs, refreshes on completion and drops live state on disconnect", async () => {
  await configure();
  let done = false,
    offline = false,
    threadError = false;
  const transport = vi.fn(async (url: string, opts: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/api/health")
      return Response.json({ deploymentMode: "authenticated", deploymentExposure: "private" });
    if (path === "/api/auth/sign-in/email")
      return Response.json({}, { headers: { "Set-Cookie": "session=secret; HttpOnly" } });
    if (offline) return Response.json({ error: "secret error" }, { status: 401 });
    if (path.endsWith("/agents"))
      return Response.json([
        { id: "a1", name: "Manager", status: "idle", adapterConfig: { token: "secret" } },
        { id: "a2", name: "Sales", status: done ? "idle" : "running", reportsTo: "a1" },
      ]);
    if (path.endsWith("/issues"))
      return Response.json([
        {
          id: "job",
          companyId: "team",
          identifier: "TM-1",
          title: "Review",
          description: "Check the draft",
          status: done ? "done" : "in_progress",
          assigneeAgentId: "a2",
          createdAt: at,
          startedAt: at,
          updatedAt: done ? later : at,
          completedAt: done ? later : null,
          assigneeAdapterOverrides: { key: "secret" },
        },
      ]);
    if (path.endsWith("/comments"))
      return threadError
        ? Response.json({ error: "secret" }, { status: 403 })
        : Response.json(
            done ? [{ createdAt: later, body: "Checked. --approve abcdef123456", metadata: "secret" }] : [],
          );
    throw Error("Unrecognized request");
  });
  vi.stubGlobal("fetch", transport);
  const read = officeReader(dir, "live");
  const [first, second] = await Promise.all([read(), read()]);
  expect(first).toEqual(second);
  expect(first).toMatchObject({
    company: "Team",
    board: true,
    crm: false,
    tasks: [{ code: "TM-1", slug: "sales", status: "in_progress", started: at }],
    agents: [{ status: "idle" }, { status: "running", manager: "growth" }],
  });
  await read();
  const calls = (fragment: string) => transport.mock.calls.filter(([url]) => url.includes(fragment));
  expect(calls("/comments")).toHaveLength(1);
  expect(calls("includeRoutineExecutions=true")).toHaveLength(2);
  done = true;
  const next = await read();
  expect(next).toMatchObject({
    tasks: [
      {
        status: "done",
        finished: later,
        comments: [{ at: later, body: expect.stringContaining("Checked.") }],
      },
    ],
  });
  expect(JSON.stringify(next)).not.toMatch(/secret|abcdef123456/);
  expect(calls("/comments")).toHaveLength(2);
  expect(calls("/auth/sign-in")).toHaveLength(1);

  offline = true;
  const lost = await read();
  expect(lost).toMatchObject({
    board: false,
    tasks: [],
    agents: [{ status: "offline" }, { status: "offline" }],
  });
  expect(JSON.stringify(lost)).not.toContain("secret");
  offline = false;
  threadError = true;
  const recovered = await read();
  expect(recovered).toMatchObject({ board: true, tasks: [{ comments: [] }] });
  expect(recovered.warnings.join()).toContain("comments");
  expect(calls("/auth/sign-in")).toHaveLength(2);
  for (const [url, opts] of transport.mock.calls) {
    expect(new URL(url).origin).toBe("http://127.0.0.1:3100");
    expect(opts.method ?? "GET").toBe(url.includes("auth/sign-in") ? "POST" : "GET");
  }
});

it("keeps the CRM available without stacking requests when Paperclip stalls", async () => {
  await configure();
  const store = new Store(dir, "live");
  store.state.leads.push(lead);
  store.save();
  store.close();
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  let respond!: (result: Response) => void;
  const stalled = new Promise<Response>((done) => {
    respond = done;
  });
  const transport = vi.fn(() => {
    deadline.abort();
    return stalled;
  });
  vi.stubGlobal("fetch", transport);
  const read = officeReader(dir, "live");
  try {
    expect(await read()).toMatchObject({ board: false, crm: true, drafts: [{ id: "P1" }] });
    expect(await read()).toMatchObject({ board: false, crm: true });
    expect(transport).toHaveBeenCalledTimes(1);
  } finally {
    respond(Response.json({ deploymentMode: "offline" }));
  }
});

it("serves private GETs only and denies foreign hosts, origins and asset paths before loading data", async () => {
  const read = vi.fn(async () => ({ board: false, crm: false }));
  const server = officeServer(read).listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr !== "object") throw Error("Missing port");
  const origin = "http://127.0.0.1:" + addr.port;
  function get(path: string, headers = {}, method = "GET") {
    return new Promise<number | undefined>((resolve, reject) =>
      request(origin + path, { headers, method }, (res) => {
        res.resume();
        resolve(res.statusCode);
      })
        .on("error", reject)
        .end(),
    );
  }
  try {
    expect(await get("/api/office", { Host: "evil.test" })).toBe(403);
    expect(await get("/api/office", { Origin: "null" })).toBe(403);
    expect(await get("/api/office", { Origin: "http://127.0.0.1:3100" })).toBe(403);
    expect(await get("/api/office", { "Sec-Fetch-Site": "cross-site" })).toBe(403);
    expect(await get("/api/office", {}, "POST")).toBe(405);
    expect(await get("/.company-agents/owner.json")).toBe(404);
    expect(await get("/api/send")).toBe(404);
    expect(read).not.toHaveBeenCalled();
    const response = await fetch(origin + "/api/office", { headers: { Origin: origin } });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.has("access-control-allow-origin")).toBe(false);
    expect(await response.json()).toEqual({ board: false, crm: false });
    expect(await get("/three.min.js")).toBe(200);
  } finally {
    server.close();
    await once(server, "close");
  }
});

it("writes private snapshots once and rejects invalid listening ports", async () => {
  const snapshot = join(dir, "office.json");
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  await officeCommand({ test: true, snapshot });
  expect(JSON.parse(await readFile(snapshot, "utf8"))).toMatchObject({
    mode: "test",
    board: false,
    crm: false,
  });
  if (process.platform !== "win32") expect((await stat(snapshot)).mode & 0o777).toBe(0o600);
  await expect(officeCommand({ snapshot })).rejects.toMatchObject({ code: "EEXIST" });
  await expect(officeCommand({ port: "0.0.0.0:3200" })).rejects.toThrow(/port/);
  await expect(officeCommand({ port: "65536" })).rejects.toThrow(/port/);
});
