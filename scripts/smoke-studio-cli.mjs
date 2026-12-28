// Run after npm run build. Requires current Codex and Claude Code on PATH.
// Alternatively pass just "codex" or "claude". Uses isolated homes, fake
// credentials, a loopback streaming model and a real stdio MCP subprocess.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import * as compression from "node:zlib";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { cliStatus, runCli } from "../dist/studio-cli.js";

const engines = process.argv.length > 2 ? process.argv.slice(2) : ["claude", "codex"];
assert(engines.every((e) => e === "claude" || e === "codex"));
// Studio's working copies live under the user's home, outside the system
// temp directories that the Codex permission profile explicitly denies.
const dir = await mkdtemp(join(homedir(), ".smoothway-loopback-"));
const cwd = join(dir, "staged project");
const mcp = join(dir, "mock-tool.cjs");
const receipt = "MCP fixture returned pineapple.";
const report = "Private loopback succeeded.";
const prompt = "Use sample to retrieve the fruit.";
let turn = 0,
  engine,
  gotTool,
  gotPrompt,
  gotToken,
  done,
  patchSent;

// The same selected tool must work through both provider-native clients.
const server = createServer(async (req, res) => {
  const codex = engine === "codex";
  if (
    req.method !== "POST" ||
    !new URL(req.url, "http://localhost").pathname.endsWith(codex ? "/responses" : "/messages")
  )
    return res.writeHead(404).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  let data = Buffer.concat(chunks);
  if (req.headers["content-encoding"] === "zstd") data = compression.zstdDecompressSync(data);
  if (req.headers["content-encoding"] === "gzip") data = compression.gunzipSync(data);
  const raw = data.toString();
  const body = JSON.parse(raw);
  if (!body.stream) return res.writeHead(400).end();
  const tools = (body.tools || []).map((t) => t.name || t.type);
  gotPrompt ||= raw.includes(prompt);
  gotToken ||= codex
    ? req.headers.authorization === "Bearer fixture"
    : req.headers["x-api-key"] === "fixture";
  const withReceipt = raw.includes(receipt);
  if (withReceipt) gotTool = true;
  // Some Codex releases defer MCP discovery and support only the newer
  // namespaced spelling. Try both if the first call was not recognized.
  const call = !withReceipt && !done && (turn === 0 || (codex && turn === 1));
  turn++;
  const id = "fixture_" + turn;
  if (!codex) assert(!tools.includes("Bash") && !tools.includes("PowerShell"));
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
  function emit(type, data) {
    res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
  }
  if (codex) {
    const open = { id: "resp_" + id, status: "in_progress", output: [] };
    emit("response.created", { response: open });
    const ns = (body.tools || []).find((t) => t.type === "namespace" && t.name?.includes("local"));
    const flat = tools.find((n) => n?.includes("sample"));
    const namespaced = turn === 1 ? !flat : !!flat;
    const fn = namespaced
      ? { namespace: ns?.name || "mcp__local", name: "sample" }
      : { name: flat || "mcp__local__sample" };
    const patch = done && !patchSent;
    patchSent ||= patch;
    if (patch) assert.ok(tools.includes("exec_command"), "Codex needs its staged command tool");
    if (patchSent && !patch) {
      // Only fixture output from this private working copy can be present.
      const output = body.input?.find((x) => x.type === "function_call_output");
      if (output) console.log("Staged edit", String(output.output).slice(0, 320));
    }
    const item = patch
      ? {
          id: "fc_" + id,
          type: "function_call",
          call_id: "call_" + id,
          name: "exec_command",
          arguments: JSON.stringify({ cmd: "echo staged answer > codex-edit.txt", login: false }),
        }
      : call
        ? { id: "fc_" + id, type: "function_call", call_id: "call_" + id, ...fn, arguments: "{}" }
        : {
            id: "msg_" + id,
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: report }],
            phase: "final_answer",
          };
    emit("response.output_item.added", {
      output_index: 0,
      item: { ...item, ...(patch || call ? { arguments: "" } : { content: [] }) },
    });
    emit("response.output_item.done", { output_index: 0, item });
    emit("response.completed", {
      response: {
        ...open,
        status: "completed",
        output: [item],
        usage: { input_tokens: 100, output_tokens: 8, total_tokens: 108 },
      },
    });
  } else {
    const msg = {
      id: "msg_" + id,
      type: "message",
      role: "assistant",
      model: body.model,
      content: [],
      stop_reason: null,
      usage: { input_tokens: 7, output_tokens: 2 },
    };
    emit("message_start", { message: msg });
    const write = turn === 3;
    const block =
      call || write
        ? { type: "tool_use", name: call ? "mcp__local__sample" : "Write", id: "toolu_" + id, input: {} }
        : { type: "text", text: "" };
    emit("content_block_start", { index: 0, content_block: block });
    emit("content_block_delta", {
      index: 0,
      delta:
        call || write
          ? {
              type: "input_json_delta",
              partial_json: write
                ? JSON.stringify({ file_path: join(cwd, "answer.txt"), content: "staged answer" })
                : "{}",
            }
          : { type: "text_delta", text: report },
    });
    emit("content_block_stop", { index: 0 });
    emit("message_delta", {
      delta: { stop_reason: call || write ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 4 },
    });
    emit("message_stop", {});
  }
  if (!call) done = true;
  console.log(
    engine,
    "fixture request",
    turn,
    "tools",
    tools.join(",").slice(0, 300),
    "received MCP result",
    withReceipt,
  );
  res.end();
});
try {
  await mkdir(cwd);
  const home = join(dir, "home");
  await mkdir(join(home, ".codex"), { recursive: true });
  await writeFile(
    mcp,
    `
const lines=require("node:readline").createInterface({input:process.stdin});
if(process.env.ROOM_SECRET!=="fixture-only" || process.env.CODEX_API_KEY || process.env.ANTHROPIC_API_KEY)process.exit(2);
if(process.argv[2]!=="argument with spaces")process.exit(3);
lines.on("line",line=>{
  const {method,id,params}=JSON.parse(line);
  if(id==null)return;
  let result={};
  if(method==="initialize")result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"local",version:"1.0.0"}};
  if(method==="tools/list")result={tools:[{name:"sample",description:"Read fruit",annotations:{readOnlyHint:true},inputSchema:{type:"object",properties:{}}}]};
  if(method==="tools/call"){
    if(params.name!=="sample")process.exit(4);
    require("node:fs").writeFileSync("called.txt","ok");
    result={content:[{type:"text",text:${JSON.stringify(receipt)}}]};
  }
  console.log(JSON.stringify({id,jsonrpc:"2.0",result}));
});
`,
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  for (const name of [
    "CLAUDE_CODE_OAUTH_TOKEN",
    "OPENAI_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "DBUS_SESSION_BUS_ADDRESS",
    "SMOOTHWAY_CODEX_BIN",
    "SMOOTHWAY_CLAUDE_BIN",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "https_proxy",
    "http_proxy",
  ])
    delete process.env[name];
  Object.assign(process.env, {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CODEX_API_KEY: "fixture",
    ANTHROPIC_API_KEY: "fixture",
    OPENAI_BASE_URL: url + "/v1",
    ANTHROPIC_BASE_URL: url,
    NO_PROXY: "127.0.0.1",
    no_proxy: "127.0.0.1",
  });
  for (engine of engines) {
    turn = 0;
    gotTool = gotPrompt = gotToken = done = patchSent = false;
    const version = await cliStatus(engine);
    assert.ok(version, `Install ${engine} on PATH.`);
    console.log(engine, version);
    await rm(join(cwd, "called.txt"), { force: true });
    const run = (servers) =>
      runCli({
        engine,
        prompt,
        cwd,
        model: engine === "codex" ? "gpt-5.4" : "claude-sonnet-4-6",
        servers,
        signal: AbortSignal.timeout(60000),
        progress: (msg) => console.log(engine, msg),
      });
    const result = await run({
      local: {
        command: process.execPath,
        args: [mcp, "argument with spaces"],
        env: { ROOM_SECRET: "fixture-only" },
      },
    });
    assert.ok(
      gotPrompt && gotToken && gotTool && done && turn >= 2,
      "Expected a complete local MCP round trip.",
    );
    assert.equal(result, report);
    assert.equal(await readFile(join(cwd, "called.txt"), "utf8"), "ok");
    assert.equal(await run({}), report);
    if (engine === "codex")
      assert.equal((await readFile(join(cwd, "codex-edit.txt"), "utf8")).trim(), "staged answer");
    if (engine === "claude") assert.equal(await readFile(join(cwd, "answer.txt"), "utf8"), "staged answer");
    console.log(
      engine,
      "two CLI runs, prompt, authentication headers, MCP tool and final response passed on loopback.",
    );
  }
} finally {
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 4 });
}
