import { spawn, type ChildProcess } from "node:child_process";
import { access, mkdtemp, rm, writeFile, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";
import { createRequire } from "node:module";

type Engine = "codex" | "claude";
type Run = {
  engine: Engine;
  cwd: string;
  prompt: string;
  model?: string;
  signal: AbortSignal;
  progress: (message: string) => void;
  servers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
};
const windows = process.platform === "win32";
const label = (engine: Engine) => (engine === "codex" ? "Codex" : "Claude Code");

// Resolve a trusted executable before changing directories. Never launch a binary
// discovered in the project or pass arguments through a command shell on Windows.
async function executable(engine: Engine) {
  const override = process.env[engine === "codex" ? "SMOOTHWAY_CODEX_BIN" : "SMOOTHWAY_CLAUDE_BIN"];
  const roots = (process.env.PATH || "").split(delimiter).filter(isAbsolute);
  const candidates: string[] = [];
  if (override) candidates.push(resolve(override));
  else
    for (const dir of roots) {
      if (!windows) candidates.push(join(dir, engine));
      else {
        candidates.push(join(dir, engine + ".exe"));
        const pkg = engine === "codex" ? "@openai/codex" : "@anthropic-ai/claude-code";
        const file = engine === "codex" ? "bin/codex.js" : "bin/claude.exe";
        candidates.push(join(dir, "node_modules", pkg, file));
        if (dir.toLowerCase().endsWith("\\.bin")) candidates.push(join(dirname(dir), pkg, file));
      }
    }
  for (const path of candidates) {
    try {
      await access(path, /\.[cm]?js$/i.test(path) ? constants.R_OK : constants.X_OK);
    } catch {
      continue;
    }
    if (/\.[cm]?js$/i.test(path)) return { bin: process.execPath, args: [path] };
    if (windows && !/\.exe$/i.test(path)) continue;
    return { bin: path, args: [] };
  }
  throw Error(`${label(engine)} was not found. Install the CLI and restart Studio.`);
}

function environment(engine: Engine) {
  const names = [
    "HOME",
    "USER",
    "SHELL",
    "LANG",
    "LC_ALL",
    "PATH",
    "TMPDIR",
    "TMP",
    "TEMP",
    "SystemRoot",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "PATHEXT",
    "ProgramData",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ComSpec",
    "XDG_CONFIG_HOME",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "SSL_CERT_FILE",
    "NODE_EXTRA_CA_CERTS",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "https_proxy",
    "http_proxy",
    "no_proxy",
    ...(engine === "codex"
      ? ["CODEX_HOME", "CODEX_API_KEY"]
      : ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"]),
  ];
  const env: NodeJS.ProcessEnv = {
    NO_COLOR: "1",
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
  for (const key of names) if (process.env[key]) env[key] = process.env[key];
  return env;
}

function stop(child: ChildProcess) {
  if (!child.pid) return;
  if (!windows) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  } else if (child.exitCode === null && !child.signalCode) {
    const kill = spawn(
      join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
      ["/PID", String(child.pid), "/T", "/F"],
      { windowsHide: true, stdio: "ignore" },
    );
    kill.on("error", () => child.kill());
    kill.on("exit", (code) => {
      if (code !== 0) child.kill();
    });
  }
}

export async function cliStatus(engine: Engine): Promise<string | null> {
  try {
    const { bin, args } = await executable(engine);
    return await new Promise<string | null>((done) => {
      const child = spawn(bin, [...args, "--version"], {
        env: environment(engine),
        stdio: ["ignore", "pipe", "ignore"],
        detached: !windows,
        windowsHide: true,
      });
      const timer = setTimeout(() => stop(child), 6000);
      let version = "";
      child.stdout.on("data", (data) => {
        version = (version + data).slice(0, 250);
      });
      child.once("error", () => {
        clearTimeout(timer);
        done(null);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        done(code === 0 ? (version.match(/\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?/)?.[0] ?? null) : null);
      });
    });
  } catch {
    return null;
  }
}

// The executable, arguments and per-server secrets stay off CLI command lines.
// The native CLIs start this tiny stdio relay. Each server gets an explicit
// environment, never provider credentials inherited from the calling CLI.
const relay = `
const {spawn}=require("node:child_process");
const cfg=JSON.parse(require("node:fs").readFileSync(process.argv[2],"utf8"));
const child=spawn(cfg.command,cfg.args,{
  cwd:cfg.cwd,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,...cfg.env},
  shell:false,windowsHide:true,stdio:["pipe","inherit","ignore"]
});
child.on("error",()=>process.exit(1));
child.on("exit",code=>process.exit(code ?? 1));
child.stdin.on("error",()=>child.kill());
process.stdin.pipe(child.stdin);
process.stdin.once("end",()=>setTimeout(()=>child.kill(),300).unref());
`;

// On Linux the CLI re-enters its sandbox through a temporary symlink to
// the native runtime. Both the launcher directory and the binary itself
// must be readable. Never grant read access to CODEX_HOME or the project parent.
async function sandboxRuntime(path: string) {
  if (process.platform !== "linux") return "";
  const entry = await realpath(path);
  const home = resolve(process.env.CODEX_HOME || join(homedir(), ".codex"));
  const roots = [join(home, "tmp", "arg0-linux")];
  const triplet = (process.arch === "arm64" ? "aarch64" : "x86_64") + "-unknown-linux-musl";
  const runtime = join("vendor", triplet, "bin", "codex");
  if (entry.endsWith(".js")) {
    const local = createRequire(entry);
    const pkg = "@openai/codex-linux-" + process.arch + "/package.json";
    let binary = resolve(dirname(entry), "..", runtime);
    try {
      binary = join(dirname(local.resolve(pkg)), runtime);
    } catch {
      /* standalone npm layout */
    }
    const file = await realpath(binary).catch(() => undefined);
    if (file) roots.push(file);
  } else roots.push(entry);
  return roots.map((p) => "," + JSON.stringify(p) + '="read"').join("");
}
async function argsFor(input: Run, temp: string, cli: string) {
  const { engine, cwd, model, servers } = input;
  const names = Object.keys(servers);
  if (names.length > 12 || names.some((n) => !/^[A-Za-z0-9_-]{1,64}$/.test(n)))
    throw Error("Invalid MCP server selection.");
  const bridge = join(temp, "transport.cjs");
  const config: Record<string, { command: string; args: string[] }> = Object.create(null);
  if (names.length) {
    await writeFile(bridge, relay, { mode: 0o600 });
    for (const name of names) {
      const file = join(temp, `server-${name}.json`);
      await writeFile(file, JSON.stringify({ ...servers[name], cwd }), {
        mode: 0o600,
      });
      config[name] = { command: process.execPath, args: [bridge, file] };
    }
  }
  if (model && !/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,159}$/.test(model)) throw Error("Invalid CLI model name.");
  const choose = model ? ["--model", model] : [];
  if (engine === "claude") {
    const tools = ["Read", "Edit", "Write", "Glob", "Grep"];
    const allowed = [...tools, ...names.map((name) => `mcp__${name}__*`)];
    return [
      "-p",
      "--restricted",
      "--no-session-persistence",
      "--disable-slash-commands",
      "--strict-mcp-config",
      "--mcp-config",
      JSON.stringify({ mcpServers: config }),
      "--verbose",
      "--output-format",
      "stream-json",
      "--tools",
      tools.join(","),
      "--allowedTools",
      allowed.join(","),
      "--permission-mode",
      "dontAsk",
      ...choose,
    ];
  }

  // A workspace-only Codex permission profile keeps its tool filesystem rooted
  // at the copy (plus Codex's minimal system files). Do not trust the project.
  const settings = [
    'default_permissions="smoothway"',
    'permissions.smoothway={extends=":workspace",filesystem={":root"="deny",":minimal"="read",":tmpdir"="deny",":slash_tmp"="deny"' +
      (await sandboxRuntime(cli)) +
      "}}",
    'approval_policy="never"',
    'web_search="disabled"',
    "allow_login_shell=false",
    "analytics.enabled=false",
    'shell_environment_policy.inherit="core"',
    "shell_environment_policy.ignore_default_excludes=false",
  ];
  if (process.env.OPENAI_BASE_URL && process.env.CODEX_API_KEY)
    settings.push("openai_base_url=" + JSON.stringify(process.env.OPENAI_BASE_URL));
  for (const [name, { command, args }] of Object.entries(config)) {
    settings.push(
      "mcp_servers." +
        name +
        "={command=" +
        JSON.stringify(command) +
        ",args=" +
        JSON.stringify(args) +
        ",required=true}",
    );
  }
  return [
    "exec",
    "--ignore-user-config",
    "--skip-git-repo-check",
    "--ephemeral",
    "--json",
    ...choose,
    ...settings.flatMap((s) => ["-c", s]),
    "-",
  ];
}

function failure(engine: Engine, error: string) {
  const name = label(engine);
  if (/not logged in|401\b|invalid.*key|authenticat|sign in|login required/i.test(error))
    return Error(`Sign in to ${name} in a terminal, then retry.`);
  if (/quota|rate.limit|429\b/i.test(error)) return Error(`${name} reached a usage limit. Retry later.`);
  if (/NETLINK_ROUTE|[Uu]ser namespace|[Ee]rror creating namespace|uid map|[Nn]ew namespace/.test(error))
    return Error(`${name} needs a host that supports sandbox namespaces. Check the CLI on this machine.`);
  if (/bwrap:.*(mount|bind|directory|stat|path)/i.test(error))
    return Error(`${name} could not mount the staged folder. Check the work and temp directory permissions.`);
  if (/bwrap|sandbox helper|sandbox setup|sandbox initialization/i.test(error))
    return Error(`${name} could not start its sandbox. Check the CLI on this machine.`);
  if (/unknown option|unsupported option|unexpected argument|unknown flag/i.test(error))
    return Error(`Update ${name} to a recent version and restart Studio.`);
  if (/mcp.*(fail|error|unavailable)/i.test(error)) return Error("A selected MCP server did not start.");
  return Error(`${name} did not complete the job. Check CLI login, version, model and MCP settings.`);
}

// Keep raw terminal output, tool arguments, reasoning and credentials out of
// the office log. Accept only a terminal success event AND a clean exit.
export async function runCli(input: Run): Promise<string> {
  const { engine, signal, prompt, cwd, progress, servers } = input;
  signal.throwIfAborted();
  const { bin, args } = await executable(engine);
  const temp = await mkdtemp(join(tmpdir(), "smoothway-cli-"));
  try {
    const argv = [...args, ...(await argsFor(input, temp, args[0] ?? bin))];
    signal.throwIfAborted();
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(bin, argv, {
        cwd,
        env: environment(engine),
        shell: false,
        windowsHide: true,
        detached: !windows,
        stdio: ["pipe", "pipe", "pipe"],
      });
      let carry = "",
        report = "",
        err = "",
        done = false,
        failed = false,
        size = 0,
        halted: Error | undefined;
      const abort = (e: Error) => {
        if (halted) return;
        halted = e;
        child.stdin.destroy();
        stop(child);
      };
      const cancel = () => abort(Error("Stopped."));
      signal.addEventListener("abort", cancel, { once: true });
      const timer = setTimeout(() => abort(Error(`${label(engine)} timed out.`)), 20 * 60_000);
      const fail = (detail: unknown) => {
        failed = true;
        err = (err + String(detail)).slice(-8192);
      };
      function line(raw: string) {
        if (!raw.trim() || halted) return;
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        if (!msg || typeof msg !== "object") return;
        if (engine === "codex") {
          if (msg.type === "error") err = (err + String(msg.message)).slice(-8192);
          if (msg.type === "turn.failed") fail(msg.error?.message);
          if (msg.type === "turn.completed") done = true;
          if (
            msg.type === "item.completed" &&
            msg.item?.type === "agent_message" &&
            typeof msg.item.text === "string"
          )
            report = msg.item.text;
          if (msg.type === "item.started") {
            if (msg.item?.type === "command_execution") progress("Running a command");
            else if (msg.item?.type === "mcp_tool_call") progress("Using an MCP tool");
            else if (msg.item?.type === "file_change") progress("Editing files");
          }
        } else {
          if (msg.type === "system" && msg.subtype === "init") {
            const connected = new Set(
              (Array.isArray(msg.mcp_servers) ? msg.mcp_servers : [])
                .filter((m: { status: string }) => m?.status === "connected")
                .map((m: { name: string }) => m.name),
            );
            if (Object.keys(servers).some((n) => !connected.has(n)))
              abort(Error("A selected MCP server did not connect."));
          }
          if (msg.type === "assistant" && Array.isArray(msg.message?.content)) {
            for (const item of msg.message.content)
              if (item?.type === "tool_use" && typeof item.name === "string")
                progress(
                  item.name.startsWith("mcp__")
                    ? "Using an MCP tool"
                    : /^(Edit|Write)$/.test(item.name)
                      ? "Editing files"
                      : "Reading files",
                );
          }
          if (msg.type === "result") {
            if (msg.is_error || msg.subtype !== "success") fail(msg.result);
            else if (typeof msg.result === "string") {
              report = msg.result;
              done = true;
            }
          }
        }
      }
      child.on("error", () => abort(Error(`Cannot start ${label(engine)}. Check the CLI installation.`)));
      child.stdin.on("error", () => {
        /* Exit status and final event determine success. */
      });
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        if (halted) return;
        size += chunk.length;
        if (carry.length + chunk.length > 4_194_304 || size > 32_000_000)
          return abort(Error("CLI output limit reached."));
        const lines = (carry + chunk).split("\n");
        carry = lines.pop()!;
        try {
          for (const text of lines) line(text);
        } catch {
          abort(Error("Could not record CLI progress."));
        }
      });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        err = (err + chunk).slice(-8192);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        try {
          line(carry);
        } catch {
          return reject(Error("Could not record CLI progress."));
        }
        if (halted) return reject(halted);
        if (code !== 0 || failed || !done || !report.trim()) return reject(failure(engine, err));
        resolve(report.trim());
      });
      child.stdin.end(prompt);
    });
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}
