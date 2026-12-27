import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Store, type Lead } from "../src/business/store.js";
import { makeControls, officeCommand, officeReader, officeServer } from "../src/office.js";
import { runOffice } from "../src/office-export.js";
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

async function configure(root = dir) {
  const role = { role: "general", budget: 30, goals: ["Check"], heartbeat: "0 9 * * *", toolsets: [] };
  await writeFile(
    join(root, "runtime.json"),
    JSON.stringify({
      template: {
        name: "Team",
        mission: "Review each new lead",
        agents: [
          { ...role, slug: "growth", name: "Manager" },
          { ...role, slug: "sales", name: "Sales", reportsTo: "growth" },
        ],
      },
      state: { companyId: "team", projectId: "primary", agentMap: { growth: "a1", sales: "a2" } },
      model: { token: "secret" },
    }),
  );
  await createOwner(root);
}

it("coalesces polls, includes routine jobs, refreshes on completion and drops live state on disconnect", async () => {
  await configure();
  let done = false,
    offline = false,
    threadError = false,
    report = "Checked.";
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
    if (path.endsWith("/projects"))
      return Response.json([
        { id: "other", name: "secret other team", companyId: "private" },
        { id: "east", name: "East", companyId: "team" },
        { id: "primary", name: "Main studio", companyId: "team", env: "secret" },
      ]);
    if (path.endsWith("/issues"))
      return Response.json([
        {
          id: "job",
          companyId: "team",
          identifier: "TM-1",
          projectId: "primary",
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
            done
              ? [
                  {
                    createdAt: later,
                    body: report + " --approve abcdef123456",
                    authorAgentId: "a2",
                    metadata: "secret",
                  },
                ]
              : [],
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
    projects: [
      { id: "east", name: "East" },
      { id: "primary", name: "Main studio" },
    ],
    defaultProjectId: "primary",
    tasks: [{ code: "TM-1", slug: "sales", status: "in_progress", started: at, projectId: "primary" }],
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
        comments: [{ at: later, body: expect.stringContaining("Checked."), authorAgentId: "a2" }],
      },
    ],
  });
  expect(JSON.stringify(next)).not.toMatch(/secret|abcdef123456/);
  expect(calls("/comments")).toHaveLength(2);
  expect(calls("/auth/sign-in")).toHaveLength(1);
  expect(next.tasks[0].version).toMatch(/^[a-f0-9]{64}$/);
  expect(next.tasks[0].version).not.toBe(first.tasks[0].version);
  report = "New comment with unchanged issue timestamp.";
  expect((await read()).tasks[0].version).toBe(next.tasks[0].version);
  const refreshed = await read(true);
  expect(refreshed.tasks[0].comments[0].body).toContain(report);
  expect(refreshed.tasks[0].version).not.toBe(next.tasks[0].version);
  expect((await read()).tasks[0].version).toBe(refreshed.tasks[0].version);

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
  expect(recovered).toMatchObject({ board: true, tasks: [{ version: "", comments: [] }] });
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

it("protects founder reads and restricts writes to authenticated, same-origin JSON", async () => {
  const secret = "private-memory-only-token";
  const read = vi.fn(async () => ({ company: "Team", board: true }));
  const snapshot = vi.fn(async () => ({ jobs: [{ result: "Check #control=" + secret }] }));
  const submit = vi.fn(async (input: unknown) => {
    if (!input) throw Error("private failure detail");
    return { id: "job", extra: "secret" };
  });
  const server = officeServer(read, { token: secret, snapshot, submit }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address !== "object") throw Error("No port");
  const origin = "http://127.0.0.1:" + address.port;
  const url = origin + "/api/office";
  const auth = { Authorization: "Bearer " + secret };
  const headers = { ...auth, Origin: origin, "Content-Type": "application/json" };
  const payload = {
    requestId: randomUUID(),
    action: "chat",
    projectId: "primary",
    slug: "sales",
    text: "Status?",
  };
  const post = (body = JSON.stringify(payload), extra = {}) =>
    fetch(url, { method: "POST", headers: { ...headers, ...extra }, body });
  try {
    expect((await fetch(origin + "/")).status).toBe(200);
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(url + "?control=" + secret)).status).toBe(404);
    expect((await post(undefined, { Authorization: "Bearer " + "q".repeat(secret.length) })).status).toBe(
      401,
    );
    expect((await post(undefined, { Origin: "http://evil.example" })).status).toBe(403);
    expect((await post(undefined, { Origin: "null" })).status).toBe(403);
    expect((await post(undefined, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await fetch(url, { method: "POST", headers: auth, body: "{}" })).status).toBe(403);
    expect((await post(undefined, { "Content-Type": "text/plain" })).status).toBe(415);
    expect((await post("{bad json")).status).toBe(400);
    expect((await post(JSON.stringify("A".repeat(33 * 1024)))).status).toBe(413);
    expect((await fetch(url, { method: "DELETE", headers })).status).toBe(405);
    expect((await fetch(origin + "/api/send", { method: "POST", headers })).status).toBe(405);
    expect(read).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    const response = await fetch(url, { headers: auth });
    expect(await response.json()).toEqual({
      company: "Team",
      board: true,
      control: { jobs: [{ result: "Check [credential hidden]" }] },
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
    const result = await post();
    expect(await result.json()).toEqual({ id: "job" });
    expect(submit).toHaveBeenCalledExactlyOnceWith(payload);
    const failed = await post("null");
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("private failure detail");
  } finally {
    server.close();
    await once(server, "close");
  }
});

it("creates only a named project in the operator company with a replayable Paperclip request key", async () => {
  await expect(makeControls(dir, officeReader(dir, "test"))).rejects.toThrow(/initialized/);
  await configure();
  const requests: unknown[] = [];
  const service = vi.fn(async (url: string, opts: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/api/health")
      return Response.json({ deploymentMode: "authenticated", deploymentExposure: "private" });
    if (path === "/api/auth/sign-in/email")
      return Response.json({}, { headers: { "Set-Cookie": "session=secret; HttpOnly" } });
    if (path === "/api/companies/team/projects" && opts.method === "POST") {
      requests.push(JSON.parse(String(opts.body)));
      return Response.json({ id: "new-room", name: "Outdoor", env: "secret" });
    }
    if (path === "/api/companies/team/agents")
      return Response.json([{ id: "a2", name: "Sales", status: "idle" }]);
    if (path === "/api/companies/team/projects")
      return Response.json([{ id: "new-room", name: "Outdoor", companyId: "team" }]);
    if (path === "/api/companies/team/issues")
      return opts.method === "POST" ? Response.json({ id: "i1" }) : Response.json([]);
    throw Error("Unrecognized request");
  });
  vi.stubGlobal("fetch", service);
  const controls = await makeControls(dir, officeReader(dir, "test"));
  expect(controls.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect((await makeControls(dir, officeReader(dir, "test"))).token).not.toBe(controls.token);
  const requestId = randomUUID();
  const project = { action: "project", text: " Outdoor ", requestId };
  await expect(controls.submit({ ...project, text: "  " })).rejects.toThrow();
  await expect(controls.submit({ ...project, companyId: "other" })).rejects.toThrow();
  await expect(controls.submit({ ...project, workspace: { cwd: "/bad" } })).rejects.toThrow();
  await expect(controls.submit({ ...project, text: "Name\n<>" })).rejects.toThrow();
  await expect(controls.submit({ ...project, requestId: null })).rejects.toThrow();
  await expect(controls.submit({ ...project, text: "Private #control=key" })).rejects.toThrow();
  expect(service).not.toHaveBeenCalled();
  expect(await controls.submit(project)).toEqual({ id: "new-room" });
  expect(await controls.submit(project)).toEqual({ id: "new-room" });
  const expected = { name: "Outdoor", idempotencyKey: "office-project-" + requestId };
  expect(requests).toEqual([expected, expected]);
  await controls.submit({
    action: "assign",
    requestId: randomUUID(),
    slug: "sales",
    projectId: "new-room",
    text: "Draft one interview question.",
  });
  await controls.tick();
  expect((await controls.snapshot()).jobs[0]).toMatchObject({ taskId: "i1", status: "running" });
  expect(service.mock.calls.filter(([url]) => url.includes("sign-in"))).toHaveLength(1);
});

it("exports only this company's sanitized history without writing the source or exposing a control", async () => {
  const root = join(dir, ".company-agents");
  await mkdir(root);
  await configure(root);
  vi.spyOn(process, "cwd").mockReturnValue(dir);

  vi.stubGlobal("fetch", async () => Response.json({ deploymentMode: "offline" }));
  expect(await officeReader(root, "test", true)()).not.toHaveProperty("history");
  expect(await readdir(root)).not.toContain("office.sqlite");
  const file = join(root, "office.sqlite");
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE office(company TEXT PRIMARY KEY,data TEXT NOT NULL)");
    const query = db.prepare("INSERT INTO office VALUES(?,?)");
    query.run(
      "other",
      JSON.stringify({
        jobs: [],
        approvals: [
          { taskId: "elsewhere", version: "ver", decision: "approved", at, text: "private-other-team" },
        ],
      }),
    );
    query.run(
      "team",
      JSON.stringify({
        jobs: [
          {
            id: "j1",
            slug: "sales",
            projectId: "primary",
            action: "chat",
            status: "done",
            at,
            text: "Please inspect #control=private-key",
            result: "Bearer private-value",
            taskId: "t1",
            internal: "private-hidden",
          },
        ],
        approvals: [{ taskId: "t1", version: "v1", decision: "approved", at, text: "Okay" }],
        requests: { receipt: "private-receipt" },
        lease: { id: "private-lease" },
      }),
    );
  } finally {
    db.close();
  }
  const before = await readFile(file);
  expect(await officeReader(root, "test")()).not.toHaveProperty("history");
  const archived = await officeReader(root, "live", true)();
  expect(archived).toMatchObject({
    history: {
      jobs: [
        {
          id: "j1",
          taskId: "t1",
          text: "Please inspect [credential hidden]",
          result: "[credential hidden]",
        },
      ],
      approvals: [{ taskId: "t1", decision: "approved", text: "Okay" }],
    },
  });
  expect(JSON.stringify(archived)).not.toContain("private-");
  expect(archived).not.toHaveProperty("control");
  const snapshot = join(dir, "history.json");
  const page = join(dir, "history.html");
  await runOffice({ snapshot });
  await runOffice({ export: page });
  expect(JSON.parse(await readFile(snapshot, "utf8")).history).toEqual(archived.history);
  const html = await readFile(page, "utf8");
  expect(html).toContain(JSON.stringify(archived.history));
  expect(html).not.toMatch(/private-(key|value|hidden|receipt|lease|other-team)/);
  expect(await readFile(file)).toEqual(before);
});

it("sends an authenticated validator for unchanged snapshots while tracking ledger and board edits", async () => {
  let clock = at,
    status = "idle",
    result = "answer";
  const read = async () => ({ at: clock, agents: [{ id: "a1", status }] });
  const server = officeServer(read, {
    token: "owner",
    snapshot: async () => ({ jobs: [{ result }] }),
    submit: async () => ({ id: "ok" }),
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address !== "object") throw Error("Missing port");
    const base = "http://127.0.0.1:" + address.port;
    const url = base + "/api/office";
    const headers: Record<string, string> = { Authorization: "Bearer owner" };
    const first = await fetch(url, { headers });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ at });
    const tag = first.headers.get("etag")!;
    expect(tag).toMatch(/^W\//);
    expect((await fetch(url, { headers: { "If-None-Match": tag } })).status).toBe(401);
    headers["If-None-Match"] = tag;
    clock = later;
    const same = await fetch(url, { headers });
    expect(same.status).toBe(304);
    expect(same.headers.get("x-office-at")).toBe(later);
    expect(same.headers.get("cache-control")).toBe("no-store");
    expect(await same.text()).toBe("");
    result = "Fresh report";
    const ledger = await fetch(url, { headers });
    expect(ledger.status).toBe(200);
    expect(await ledger.json()).toMatchObject({ control: { jobs: [{ result }] } });
    headers["If-None-Match"] = ledger.headers.get("etag")!;
    status = "running";
    const board = await fetch(url, { headers });
    expect(board.status).toBe(200);
    expect(await board.json()).toMatchObject({ agents: [{ status }] });
    const asset = await fetch(base + "/app.js");
    await asset.text();
    const assetTag = asset.headers.get("etag")!;
    expect(assetTag).toBeTruthy();
    expect((await fetch(base + "/app.js", { headers: { "If-None-Match": assetTag } })).status).toBe(304);
  } finally {
    server.close();
    await once(server, "close");
  }
});

it("refreshes the reviewed report without refetching unrelated cached threads", async () => {
  await configure();
  const calls: string[] = [];
  let first = "before";
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url).pathname;
    if (path === "/api/health")
      return Response.json({ deploymentMode: "authenticated", deploymentExposure: "private" });
    if (path === "/api/auth/sign-in/email")
      return Response.json({}, { headers: { "Set-Cookie": "session=example; HttpOnly" } });
    if (path.endsWith("/agents")) return Response.json([{ id: "a1", name: "Manager", status: "idle" }]);
    if (path.endsWith("/projects"))
      return Response.json([{ id: "primary", name: "Main", companyId: "team" }]);
    if (path.endsWith("/issues"))
      return Response.json(
        ["i1", "i2"].map((id) => ({
          id,
          title: id,
          projectId: "primary",
          assigneeAgentId: "a1",
          createdAt: at,
          updatedAt: at,
          status: "done",
        })),
      );
    if (path.endsWith("/comments")) {
      const id = path.split("/").at(-2)!;
      calls.push(id);
      return Response.json([{ createdAt: at, body: id === "i1" ? first : "second" }]);
    }
    throw Error("Unexpected request");
  });
  const read = officeReader(dir, "test");
  const ctl = await makeControls(dir, read);
  const before = await read();
  first = "edited even though the issue timestamp did not change";
  await expect(
    ctl.submit({
      action: "approve",
      requestId: randomUUID(),
      taskId: "i1",
      version: before.tasks[0].version,
    }),
  ).rejects.toThrow(/changed/);
  expect(calls).toEqual(["i1", "i2", "i1"]);
  expect((await read()).tasks[0].comments[0].body).toBe(first);
});

it.each([false, true])(
  "reconciles older work outside the 100-issue UI window (lost receipt %s)",
  async (lost) => {
    await configure();
    const issues = Array.from({ length: 100 }, (_, i) => ({
      id: "item-" + i,
      companyId: "team",
      projectId: "primary",
      assigneeAgentId: "a1",
      status: "cancelled",
      title: "Historical",
      createdAt: at,
      updatedAt: at,
    }));
    const old = { ...issues[0], id: "older", assigneeAgentId: "a2", description: "", status: "done" };
    let busy = true,
      scope = "wrong",
      posts = 0,
      commentReads = 0;
    vi.stubGlobal("fetch", async (url: string, opts: RequestInit) => {
      const { pathname: path, searchParams: q } = new URL(url);
      if (path === "/api/health")
        return Response.json({ deploymentMode: "authenticated", deploymentExposure: "private" });
      if (path === "/api/auth/sign-in/email")
        return Response.json({}, { headers: { "Set-Cookie": "session=example; HttpOnly" } });
      if (path.endsWith("/agents")) return Response.json([{ id: "a2", name: "Sales", status: "idle" }]);
      if (path.endsWith("/projects"))
        return Response.json([{ id: "primary", name: "Main", companyId: "team" }]);
      if (path.endsWith("/issues") && opts.method === "POST") {
        posts++;
        old.description = JSON.parse(String(opts.body)).description;
        if (lost) throw Error("receipt lost");
        return Response.json({ id: old.id });
      }
      const match = {
        ...old,
        companyId: scope === "wrong" ? "other" : "team",
        assigneeAgentId: scope === "moved" ? "a1" : "a2",
      };
      if (path.endsWith("/issues")) {
        if (q.get("view") === "index")
          return Response.json(busy ? [{ companyId: "team", status: "todo", assigneeAgentId: "a2" }] : []);
        if (q.has("q")) {
          expect(q.get("assigneeAgentId")).toBe("a2");
          expect(old.description).toContain(q.get("q"));
          return Response.json([{ ...old, id: "unrelated", description: "Another task" }, match]);
        }
        return Response.json(issues);
      }
      if (path === "/api/issues/older") return Response.json(match);
      if (path === "/api/issues/older/comments") {
        commentReads++;
        return Response.json([{ createdAt: later, authorAgentId: "a2", body: "Recovered" }]);
      }
      if (path.endsWith("/comments")) return Response.json([]);
      throw Error("Unexpected request");
    });
    const read = officeReader(dir, "test");
    const ctl = await makeControls(dir, read);
    await ctl.submit({
      action: "assign",
      requestId: randomUUID(),
      slug: "sales",
      projectId: "primary",
      text: "Check the report",
    });
    await ctl.tick();
    expect(posts).toBe(0);
    busy = false;
    await ctl.tick();
    expect(posts).toBe(1);
    await ctl.tick();
    scope = "moved";
    await ctl.tick();
    expect(commentReads).toBe(0);
    scope = "ok";
    await ctl.tick();
    expect((await ctl.snapshot()).jobs).toMatchObject([
      { status: "done", taskId: "older", result: "Recovered" },
    ]);
    expect(commentReads).toBe(1);
    expect(posts).toBe(1);
    const ui = await read();
    expect(ui.tasks).toHaveLength(100);
    expect(ui.tasks.some((t) => t.id === "older")).toBe(false);
  },
);
