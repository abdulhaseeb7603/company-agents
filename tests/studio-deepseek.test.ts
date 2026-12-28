import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyChanges, changesFor, stageFolder } from "../src/studio-files.js";
import { runDeepSeek } from "../src/studio-deepseek.js";

type Request = {
  model: string;
  messages: { role: string; content: string; tool_call_id?: string }[];
  tools: { function: { name: string } }[];
  thinking: { type: string };
};
let tmp: string, cwd: string;
let urls: string[], headers: string[], requests: Request[], progress: string[];
let handle: (res: ServerResponse, n: number) => void,
  server: ReturnType<typeof createServer>,
  abort: AbortController;
const fake = "unit-fixture-do-not-share";
const mcpKey = "fake-MCP-do-not-share";

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "studio-fake-"));
  cwd = join(tmp, "room with spaces");
  await mkdir(cwd);
  abort = new AbortController();
  urls = [];
  headers = [];
  requests = [];
  progress = [];
  handle = (res) => res.end(reply("Ready"));
  server = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    urls.push(req.url!);
    headers.push(req.headers.authorization!);
    requests.push(JSON.parse(data));
    handle(res, requests.length);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Test address");
  vi.stubEnv("DEEPSEEK_API_KEY", fake);
  vi.stubEnv("SMOOTHWAY_DEEPSEEK_URL", "http://127.0.0.1:" + address.port + "/chat/completions");
});
afterEach(async () => {
  abort.abort();
  vi.unstubAllEnvs();
  server.close();
  server.closeAllConnections();
  await rm(tmp, { recursive: true, force: true });
});
type Input = Parameters<typeof runDeepSeek>[0];
function run(extras: Partial<Input> = {}) {
  return runDeepSeek({
    cwd,
    prompt: "Use the assigned skill.",
    progress: (m) => progress.push(m),
    signal: abort.signal,
    servers: {},
    ...extras,
  });
}
function reply(content: string | null, ...calls: [string, object][]) {
  return JSON.stringify({
    choices: [
      {
        finish_reason: calls.length ? "tool_calls" : "stop",
        message: {
          role: "assistant",
          content,
          ...(calls.length
            ? {
                tool_calls: calls.map(([name, args]) => ({
                  id: randomUUID(),
                  type: "function",
                  function: { name, arguments: JSON.stringify(args) },
                })),
              }
            : {}),
        },
      },
    ],
  });
}

async function fixture() {
  const path = join(tmp, "mcp server.mjs");
  // A real child, no packages or network. Deliberately exercise negotiation,
  // cursor pagination, notifications, schema transport and credentials.
  await writeFile(
    path,
    `
    import {createInterface} from "node:readline";
    const io=createInterface({input:process.stdin,crlfDelay:Infinity});
    let initialized=false;
    const send=m=>console.log(JSON.stringify({jsonrpc:"2.0",...m}));
    for await (const line of io){
      const {method,id,params}=JSON.parse(line);
      let result;
      if(method==="initialize")result={protocolVersion:params.protocolVersion,capabilities:{tools:{}}};
      else if(method==="notifications/initialized"){initialized=true;continue;}
      else if(method==="tools/list"&&initialized){
        const tool={name:"sample",inputSchema:{type:"object",properties:{tag:{type:"string"}}}};
        result=params.cursor==="more"?{tools:[{...tool,name:"look.up"}]}:{tools:[tool],nextCursor:"more"};
      }else if(method==="tools/call"&&params.name==="look.up"){
        send({method:"notifications/message",params:{data:"fixture"}});
        if(params.arguments.tag==="wait"){
          const {writeFileSync}=await import("node:fs");
          writeFileSync("signal",String(process.pid));continue;
        }
        result={content:[{type:"text",text:params.arguments.tag+" from stdio "+process.env.COCKPIT_TOKEN
           +" / "+(process.env.DEEPSEEK_API_KEY?"leak":"clean")} ]};
      }else process.exit(1);
      send({id,result});
    }
  `,
  );
  return { cockpit: { command: process.execPath, args: [path], env: { COCKPIT_TOKEN: mcpKey } } };
}

it("uses the Flash endpoint, an actual paginated MCP server, file tools and staged writes", async () => {
  const servers = await fixture();
  await writeFile(join(cwd, "brief.md"), "Launch checklist");
  await writeFile(join(cwd, ".env"), "hidden");
  const work = join(tmp, "isolated-copy");
  await stageFolder(cwd, work);
  handle = (res, n) =>
    res.end(
      n === 1
        ? reply(
            null,
            ["list_files", {}],
            ["read_file", { path: "brief.md" }],
            ["mcp_cockpit_look_up", { tag: "shots" }],
          )
        : n === 2
          ? reply("", ["write_file", { path: "output/story.md", content: "Short film 🎬" }])
          : reply("Staged for review " + fake + " " + mcpKey),
    );
  expect(await run({ servers, cwd: work })).toBe("Staged for review [redacted] [redacted]");
  const changes = await changesFor(work);
  expect(changes).toMatchObject([{ path: "output/story.md", kind: "added" }]);
  await expect(readFile(join(cwd, "output", "story.md"))).rejects.toMatchObject({ code: "ENOENT" });
  await applyChanges(cwd, work, changes);
  expect(await readFile(join(cwd, "output", "story.md"), "utf8")).toBe("Short film 🎬");
  expect(requests).toHaveLength(3);
  expect(requests[0]).toMatchObject({ model: "deepseek-flash", thinking: { type: "disabled" } });
  expect(requests[0].tools.map((t) => t.function.name)).toEqual([
    "list_files",
    "read_file",
    "write_file",
    "mcp_cockpit_sample",
    "mcp_cockpit_look_up",
  ]);
  expect(requests[1].messages.filter((m) => m.role === "tool").map((m) => m.content)).toEqual([
    '["brief.md"]',
    "Launch checklist",
    "shots from stdio [redacted] / clean",
  ]);
  expect(requests[2].messages.at(-1)).toMatchObject({ role: "tool", content: "File staged for review." });
  expect(headers).toEqual(Array(3).fill("Bearer " + fake));
  expect(urls).toEqual(Array(3).fill("/chat/completions"));
  expect(JSON.stringify(requests)).not.toContain(fake);
  expect(JSON.stringify(requests)).not.toContain(mcpKey);
  expect(progress).toContain("Using mcp_cockpit_look_up");
});

it("allows entering a returned child directory", async () => {
  await mkdir(join(cwd, "nested"));
  await writeFile(join(cwd, "nested", "script.txt"), "Draft");
  handle = (res, n) => res.end(n === 1 ? reply(null, ["list_files", { path: "nested/" }]) : reply("OK"));
  await run();
  expect(requests[1].messages.at(-1)?.content).toBe('["script.txt"]');
});

it("denies escapes, device names, hard links, symlinks, dot secrets and shell requests", async () => {
  const outside = join(tmp, "private.txt");
  await writeFile(outside, "DO NOT READ");
  await symlink(tmp, join(cwd, "escape"), "junction");
  await link(outside, join(cwd, "hard"));
  await writeFile(join(cwd, ".env"), "DO NOT READ");
  const paths = [
    "../private.txt",
    outside,
    "..\\private.txt",
    "escape/private.txt",
    "hard",
    ".env",
    "file:stream",
    "C:\\unsafe",
    "con.txt",
    ".codex/config.toml",
    ".mcp.json",
    "agents.md",
  ];
  const calls: [string, object][] = [];
  for (const path of paths) calls.push(["read_file", { path }], ["write_file", { path, content: "unsafe" }]);
  calls.push(["shell", { command: "disallowed" }]);
  handle = (res, n) => res.end(n === 1 ? reply(null, ...calls) : reply("Rejected"));
  await run();
  expect(await readFile(outside, "utf8")).toBe("DO NOT READ");
  expect(await readFile(join(cwd, ".env"), "utf8")).toBe("DO NOT READ");
  const result = requests[1].messages.filter((m) => m.role === "tool").map((m) => m.content);
  expect(result).toHaveLength(calls.length);
  expect(result.every((text) => text.includes("rejected") || text.includes("unavailable"))).toBe(true);
  expect(JSON.stringify(requests)).not.toContain("DO NOT READ");
});

it("aborts a running HTTP request and issues no next turn", async () => {
  const started = Promise.withResolvers<void>();
  const disconnected = Promise.withResolvers<void>();
  handle = (res) => {
    res.on("close", () => disconnected.resolve());
    started.resolve();
  };
  const call = run();
  await started.promise;
  abort.abort();
  await expect(call).rejects.toMatchObject({ name: "AbortError" });
  await disconnected.promise;
  expect(requests).toHaveLength(1);
});

it("interrupts a blocked stdio call and terminates the child", async () => {
  const servers = await fixture();
  handle = (res) => res.end(reply(null, ["mcp_cockpit_look_up", { tag: "wait" }]));
  const task = run({ servers });
  const signal = join(cwd, "signal");
  await vi.waitFor(async () => expect(await readFile(signal, "utf8")).toMatch(/^\d+$/), { timeout: 2500 });
  const pid = Number(await readFile(signal, "utf8"));
  abort.abort();
  await expect(task).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 1500 });
  expect(requests).toHaveLength(1);
});

it("keeps provider errors private and rejects a redirect without reposting", async () => {
  handle = (res) => res.writeHead(401).end("credential " + fake);
  await expect(run()).rejects.toThrow(/^DeepSeek returned HTTP 401\. Check DEEPSEEK_API_KEY\.$/);
  handle = (res) => res.writeHead(307, { location: "/leak" }).end();
  await expect(run()).rejects.toThrow("Could not reach DeepSeek");
  expect(urls).toEqual(["/chat/completions", "/chat/completions"]);
});
it("rejects remote overrides, missing credentials and unlaunchable tools before inference", async () => {
  await expect(
    run({ servers: { private: { command: join(tmp, "missing"), args: [], env: {} } } }),
  ).rejects.toThrow("Could not load MCP");
  vi.stubEnv("SMOOTHWAY_DEEPSEEK_URL", "http://example.invalid/chat/completions");
  await expect(run()).rejects.toThrow("loopback");
  vi.stubEnv("DEEPSEEK_API_KEY", "");
  await expect(run()).rejects.toThrow("Set DEEPSEEK_API_KEY");
  expect(requests).toHaveLength(0);
});
it("bounds repeated calls and handles partial completions as failures", async () => {
  handle = (res) => res.end(reply(null, ["list_files", {}]));
  await expect(run()).rejects.toThrow("tool limit");
  expect(requests).toHaveLength(12);
  handle = (res) =>
    res.end(JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "cut off" } }] }));
  await expect(run()).rejects.toThrow("before completing");
});
