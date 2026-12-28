import { existsSync } from "node:fs";
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cliStatus, runCli } from "../src/studio-cli.js";

let dir: string, cwd: string, script: string;
const prompt = "Private brief.\nReview café & spaces | $HOME > ignored.txt";
const tool = { command: process.execPath, args: ["hidden argument"], env: { SECRET: "hidden tool value" } };
const stub = `
import {writeFileSync,readFileSync} from "node:fs";
import {spawn} from "node:child_process";
const args=process.argv.slice(2), codex=args[0]==="exec";
if(args.includes("--version")){ console.log("version 1.2.3"); process.exit(0) }
let prompt="";for await(const data of process.stdin)prompt+=data;
const env=Object.keys(process.env);
const config=codex?args.find(a=>a.startsWith("mcp_servers.")):args[args.indexOf("--mcp-config")+1];
const files=codex?(config?JSON.parse(config.split("args=")[1].split(",required")[0]):[]):JSON.parse(config).mcpServers.room?.args||[];
const privateCfg=files.length?JSON.parse(readFileSync(files[1])):undefined;
writeFileSync("seen.json",JSON.stringify({cwd:process.cwd(),args,prompt,env,files,secret:privateCfg?.env.SECRET}));
function out(v){console.log(JSON.stringify(v))}
if(prompt==="malformed") { console.error("secret=confidential"); console.log("not-json"); process.exit(0) }
if(prompt==="failed") {out({type:"result",is_error:true,subtype:"success",result:"confidential"});process.exit(0)}
if(prompt==="wait") {
  spawn(process.execPath,["-e","require('fs').writeFileSync('started','yes'); setTimeout(()=>require('fs').writeFileSync('late','bad'),500)"]);
  setInterval(()=>{},5000);
}else if(codex){
  out({type:"item.started",item:{type:"command_execution",command:"secret=confidential"}});
  out({type:"item.completed",item:{type:"agent_message",text:"discard superseded result"}});
  out({type:"item.completed",item:{type:"agent_message",text:"Codex answer"}});
  if(prompt!=="incomplete")process.stdout.write('{"type":"turn.completed"}');
  if(prompt==="nonzero")process.exitCode=1;
}else{
  out({type:"system",subtype:"init",mcp_servers:prompt==="missing"?[]:[{name:"room",status:"connected"}]});
  out({type:"assistant",message:{content:[{type:"tool_use",name:"mcp__room__example",input:{secret:"confidential"}}]}});
  out({type:"result",subtype:"success",is_error:false,result:"Claude answer"});
}
`;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "studio-cli-test-")));
  cwd = join(dir, "project space");
  await mkdir(cwd);
  script = join(dir, "worker with spaces.mjs");
  await writeFile(script, stub);
  await chmod(script, 0o700);
  for (const name of ["CODEX", "CLAUDE"]) vi.stubEnv("SMOOTHWAY_" + name + "_BIN", script);
  for (const secret of ["DEEPSEEK_API_KEY", "OTHERS", "CODEX_API_KEY", "ANTHROPIC_API_KEY"])
    vi.stubEnv(secret, "confidential");
  vi.stubEnv("OPENAI_BASE_URL", undefined);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
});
const call = (engine: "claude" | "codex", text = prompt) => ({
  engine,
  prompt: text,
  cwd,
  signal: AbortSignal.timeout(5000),
  progress: vi.fn(),
  model: "model-1",
  servers: { room: tool },
});
it.each(["codex", "claude"] as const)(
  "uses stdin, private MCP settings, staged folder, scoped environment and strict %s output",
  async (engine) => {
    expect(await cliStatus(engine)).toBe("1.2.3");
    const input = call(engine);
    expect(await runCli(input)).toBe(engine === "codex" ? "Codex answer" : "Claude answer");
    const data = JSON.parse(await readFile(join(cwd, "seen.json"), "utf8"));
    expect(data.cwd).toBe(cwd);
    expect(data.prompt).toBe(prompt);
    expect(data.secret).toBe("hidden tool value");
    expect(data.files).toHaveLength(2);
    expect(data.files.some(existsSync)).toBe(false);
    const args = data.args.join(" ");
    expect(args).not.toMatch(/hidden|confidential|brief|--trust|--dangerously/);
    expect(args).toContain("--model model-1");
    expect(data.env).not.toContain("DEEPSEEK_API_KEY");
    expect(data.env).not.toContain("OTHERS");
    expect(data.env).not.toContain(engine === "claude" ? "CODEX_API_KEY" : "ANTHROPIC_API_KEY");
    expect(existsSync(join(cwd, "ignored.txt"))).toBe(false);
    if (engine === "codex") {
      expect(args).toContain("--ignore-user-config");
      expect(args).toContain("mcp_servers.room");
      expect(args).toContain('extends=":workspace"');
      expect(args).toContain('":root"="deny"');
      expect(input.progress).toHaveBeenCalledExactlyOnceWith("Running a command");
    } else {
      expect(args).toContain("--strict-mcp-config");
      expect(args).toContain("--restricted");
      expect(args).toContain("mcp__room__*");
      expect(args).not.toMatch(/Bash|PowerShell/);
      expect(input.progress).toHaveBeenCalledExactlyOnceWith("Using an MCP tool");
    }
  },
);
it("rejects malformed, incomplete or failed CLI runs without disclosing stderr", async () => {
  for (const text of ["incomplete", "malformed", "nonzero"])
    await expect(runCli(call("codex", text))).rejects.toThrow(
      /^Codex did not complete the job. Check CLI login, version, model and MCP settings\.$/,
    );
  await expect(runCli(call("claude", "failed"))).rejects.toThrow(/^Claude Code did not complete/);
  await expect(runCli(call("claude", "missing"))).rejects.toThrow(/did not connect/);
});
it("validates model and MCP identifiers and rejects absent executables", async () => {
  await expect(runCli({ ...call("codex"), model: "--trust" })).rejects.toThrow("Invalid CLI model");
  await expect(runCli({ ...call("codex"), servers: { "room.env": tool } })).rejects.toThrow("Invalid MCP");
  vi.stubEnv("SMOOTHWAY_CODEX_BIN", join(dir, "missing"));
  expect(await cliStatus("codex")).toBeNull();
  await expect(runCli(call("codex"))).rejects.toThrow(/not found/);
});
it("aborts the full subprocess tree and clears temporary server settings", async () => {
  const stop = new AbortController();
  const run = runCli({ ...call("claude", "wait"), signal: stop.signal });
  const check = expect(run).rejects.toThrow("Stopped.");
  try {
    await vi.waitFor(() => expect(existsSync(join(cwd, "started"))).toBe(true), {
      timeout: 2500,
      interval: 15,
    });
  } finally {
    stop.abort();
  }
  await check;
  const data = JSON.parse(await readFile(join(cwd, "seen.json"), "utf8"));
  expect(data.files.some(existsSync)).toBe(false);
  await sleep(650);
  expect(existsSync(join(cwd, "late"))).toBe(false);
});
