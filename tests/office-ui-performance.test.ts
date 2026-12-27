import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, it, vi } from "vitest";

// Exercise the actual browser scripts with a small DOM surface and a spy in
// place of WebGL. The Chromium benchmark separately exercises real layout.
const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString();
function snapshot() {
  const agents = Array.from({ length: 500 }, (_, i) => ({
    slug: "desk-" + i,
    name: "Desk " + i,
    status: "idle",
    manager: i ? "desk-0" : undefined,
  }));
  const tasks = agents.slice(-100).map(({ slug }, i) => ({
    id: "t" + i,
    title: "Report " + i,
    status: "done",
    slug,
    version: "v2",
    created: at(0),
    started: at(2),
    finished: at(5),
    updated: at(5),
    comments: [{ body: "Report " + i, at: at(6) }],
  }));
  const approvals = [
    { taskId: "t99", version: "v1", at: at(7), decision: "changes" },
    { taskId: "t99", version: "v2", at: at(8), decision: "approved" },
  ];
  return {
    agents,
    tasks,
    history: { jobs: [], approvals },
    board: true,
    at: at(10),
    warnings: [],
    drafts: [],
  };
}

function browser(saved?: ReturnType<typeof snapshot>, fetch = vi.fn()) {
  const listeners = new Map<string, Function>();
  const studio = { update: vi.fn(), events: vi.fn(), stop() {} };
  const classList = {
    add() {},
    toggle() {},
    contains() {
      return true;
    },
  };
  const node = () => ({
    innerHTML: "",
    textContent: "",
    value: "",
    classList,
    onclick: () => {},
    oninput: (_event?: object) => {},
    setAttribute() {},
    style: { setProperty() {} },
    querySelector: () => ({ addEventListener() {} }),
    addEventListener: (type: string, fn: Function) => listeners.set(type, fn),
  });
  const elements = new Map<string, ReturnType<typeof node>>();
  const el = (id: string) => {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id)!;
  };
  const document = {
    body: node(),
    hidden: false,
    getElementById: el,
    querySelectorAll: () => [],
    addEventListener: (type: string, fn: Function) => listeners.set(type, fn),
  };
  const window = {
    OFFICE_RUN: saved,
    addEventListener() {},
    makeStudio: () => studio,
    officeHandoffs: () => [],
  };
  let poll: (() => Promise<void>) | undefined;
  let raf: ((now: number) => void) | undefined;
  let now = 0;
  const context = createContext({
    window,
    document,
    fetch,
    AbortSignal,
    URLSearchParams,
    location: { hash: "" },
    performance: { now: () => now },
    requestAnimationFrame(fn: (time: number) => void) {
      raf = fn;
      return 1;
    },
    cancelAnimationFrame() {
      raf = undefined;
    },
    setTimeout(fn: () => Promise<void>) {
      poll = fn;
    },
    clearTimeout() {
      poll = undefined;
    },
  });
  for (const source of ["controls", "app"]) {
    runInContext(readFileSync("office/" + source + ".js", "utf8"), context);
  }
  return {
    studio,
    el,
    document,
    poll: () => poll?.(),
    scheduled: () => !!raf,
    advance(ms: number) {
      now += ms;
      const frame = raf;
      raf = undefined;
      frame?.(now);
    },
    visibility: (hidden: boolean) => {
      document.hidden = hidden;
      listeners.get("visibilitychange")!();
    },
    click: (dataset: object) => listeners.get("click")!({ target: { closest: () => ({ dataset }) } }),
    seek: (ms: number) => {
      el("scrub").value = String(ms);
      el("scrub").oninput();
    },
  };
}

it("finds the last of 500 desks without rendering the whole roster or task list", () => {
  const { el, studio, click } = browser(snapshot());
  expect(studio.update.mock.calls[0][0]).toHaveLength(5);
  expect(el("inspector").innerHTML).not.toContain("Desk 499");
  el("inspector").oninput({ target: { id: "find", value: "desk-499" } });
  expect(el("results").innerHTML).toContain("Floor 100");
  click({ seat: "desk-499" });
  expect(el("number").textContent).toBe("100");
  expect(el("inspector").innerHTML).toContain("Report 99");
  click({ tab: "log" });
  expect(el("inspector").innerHTML.match(/data-task=/g)).toHaveLength(30);
  click({ more: "results" });
  expect(el("inspector").innerHTML.match(/data-task=/g)).toHaveLength(60);
  el("inspector").oninput({ target: { id: "find", value: "Report 99" } });
  expect(el("results").innerHTML).toContain("Report 99");
});

it("advances animation between events and rebuilds on comments, decisions and rewind", () => {
  const { studio, seek, click, el } = browser(snapshot());
  click({ task: "t99" });
  seek(550);
  expect(el("inspector").innerHTML).toContain("No comments");
  seek(610);
  expect(el("inspector").innerHTML).not.toContain("No comments");
  seek(750);
  expect(el("inspector").innerHTML).not.toContain('class="decision"');
  seek(800);
  expect(el("inspector").innerHTML).toContain("Approved");
  const paints = studio.update.mock.calls.length;
  const events = studio.events.mock.calls.length;
  for (let i = 801; i < 841; i++) seek(i);
  expect(studio.update).toHaveBeenCalledTimes(paints);
  expect(studio.events).toHaveBeenCalledTimes(events + 40);
  seek(799);
  expect(el("inspector").innerHTML).not.toContain("Approved");
});

it("polls conditionally, skips unchanged work, pauses when hidden and recovers without a stale validator", async () => {
  const response = () => Response.json(snapshot(), { headers: { etag: 'W/"office"' } });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(new Response(null, { status: 304, headers: { "X-Office-At": at(11) } }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(response());
  const { poll, studio, visibility, el } = browser(undefined, fetch);
  await vi.waitFor(() => expect(studio.update).toHaveBeenCalledOnce());
  await poll();
  expect(fetch.mock.calls[1][1].headers["If-None-Match"]).toBe('W/"office"');
  expect(studio.update).toHaveBeenCalledOnce();
  visibility(true);
  await poll();
  expect(fetch).toHaveBeenCalledTimes(2);
  visibility(false);
  await vi.waitFor(() => expect(el("inspector").innerHTML).toContain("private founder URL"));
  await poll();
  expect(fetch.mock.calls[3][1].headers["If-None-Match"]).toBeUndefined();
  expect(el("inspector").innerHTML).toContain("Desk 0");
});

it("drives playback from visible frames without advancing hidden time or polling when paused", () => {
  const { el, visibility, scheduled, advance } = browser(snapshot());
  expect(scheduled()).toBe(false);
  el("replay").onclick();
  advance(50);
  expect(Number(el("scrub").value)).toBe(100);
  visibility(true);
  expect(scheduled()).toBe(false);
  advance(6000);
  visibility(false);
  advance(50);
  expect(Number(el("scrub").value)).toBe(200);
  el("replay").onclick();
  expect(scheduled()).toBe(false);
});
