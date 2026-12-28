import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";

export type StdioServer = { command: string; args: string[]; env: Record<string, string> };
export type StudioTool = {
  description: string;
  parameters: Record<string, unknown>;
  run: (args: Record<string, unknown>) => Promise<string>;
};

const revisions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const toolList = z.object({
  tools: z
    .array(
      z.object({
        name: z.string().min(1).max(128),
        description: z.string().optional(),
        inputSchema: z.object({ type: z.literal("object") }).passthrough(),
      }),
    )
    .max(128),
  nextCursor: z.string().optional(),
});
const toolResult = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional(),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});

// Only owner-selected local stdio servers. Their commands are trusted native code.
// No model input can choose a command, provide its environment, or start a shell.
function connect(config: StdioServer, cwd: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const windows = process.platform === "win32";
  const child = spawn(config.command, config.args, {
    cwd,
    shell: false,
    detached: !windows,
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...config.env },
  });
  let ended = false,
    serial = 0,
    received = 0,
    carry = "";
  let pending: { id: number; finish: (value: unknown, error?: Error) => void } | undefined;
  function close() {
    if (ended) return;
    ended = true;
    signal.removeEventListener("abort", close);
    pending?.finish(null, Error("MCP server disconnected or timed out."));
    child.stdin.destroy();
    child.stdout.destroy();
    if (!child.pid) return;
    if (windows) {
      if (child.exitCode === null && child.signalCode === null) {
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
    } else {
      // The server can be a wrapper. Stop its children too, including on cancellation.
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
  }
  signal.addEventListener("abort", close, { once: true });
  child.on("error", close);
  child.on("close", close);
  child.stdin.on("error", close);
  child.stdout.on("error", close);
  function send(msg: object) {
    if (!ended) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
  }
  function receive(line: string) {
    const msg = JSON.parse(line);
    if (!msg || msg.jsonrpc !== "2.0") return close();
    if (msg.method) {
      if (msg.id == null) return; // notification
      send(
        msg.method === "ping"
          ? { id: msg.id, result: {} }
          : { id: msg.id, error: { code: -32601, message: "Method not supported" } },
      );
      return;
    }
    if (!pending || msg.id !== pending.id) return close();
    pending.finish(
      msg.result,
      msg.error || !msg.result ? Error("MCP request failed. Check the server configuration.") : undefined,
    );
  }
  child.stdout.setEncoding("utf8").on("data", (data: string) => {
    received += Buffer.byteLength(data);
    if (received > 4_194_304 || carry.length + data.length > 1_048_576) return close();
    const lines = (carry + data).split("\n");
    carry = lines.pop()!;
    try {
      for (const line of lines) {
        if (ended) return;
        if (line.trim()) receive(line);
      }
    } catch {
      close();
    }
  });
  // The model loop calls tools serially. This also prevents competing writes.
  async function request(method: string, params: object) {
    signal.throwIfAborted();
    if (ended || pending) throw Error("MCP server unavailable.");
    return new Promise<unknown>((resolve, reject) => {
      const id = ++serial;
      const timer = setTimeout(close, 30_000);
      pending = {
        id,
        finish: (value, error) => {
          clearTimeout(timer);
          pending = undefined;
          if (error) reject(error);
          else resolve(value);
        },
      };
      send({ id, method, params });
    });
  }
  return { request, close, send };
}

export async function attachMcp(
  servers: Record<string, StdioServer>,
  cwd: string,
  signal: AbortSignal,
  tools: Map<string, StudioTool>,
): Promise<() => void> {
  if (Object.keys(servers).length > 12) throw Error("Select at most 12 MCP servers per agent.");
  const clients: ReturnType<typeof connect>[] = [];
  const close = () => {
    for (const client of clients) client.close();
  };
  try {
    for (const [server, cfg] of Object.entries(servers)) {
      const client = connect(cfg, cwd, signal);
      clients.push(client);
      const init = await client.request("initialize", {
        protocolVersion: revisions[0],
        capabilities: {},
        clientInfo: { name: "smoothway-studio", version: "1.0.0" },
      });
      const hello = z.object({ protocolVersion: z.string() }).safeParse(init);
      if (!hello.success || !revisions.includes(hello.data.protocolVersion))
        throw Error("Unsupported MCP protocol version.");
      client.send({ method: "notifications/initialized" });
      let cursor: string | undefined;
      const seen = new Set<string>();
      let pages = 0;
      do {
        if (++pages > 12) throw Error("MCP tool list is too large.");
        const parsed = toolList.safeParse(await client.request("tools/list", cursor ? { cursor } : {}));
        if (!parsed.success) throw Error("Invalid MCP tool list.");
        cursor = parsed.data.nextCursor;
        for (const tool of parsed.data.tools) {
          if (seen.has(tool.name)) throw Error("Ambiguous MCP tool names.");
          seen.add(tool.name);
          const base = ("mcp_" + server + "_" + tool.name).replace(/[^\w-]/g, "_");
          const key =
            base.length <= 64 && !tools.has(base)
              ? base
              : base.slice(0, 51) +
                "_" +
                createHash("sha256")
                  .update(JSON.stringify([server, tool.name]))
                  .digest("hex")
                  .slice(0, 12);
          if (tools.has(key) || tools.size >= 128) throw Error("Select fewer MCP tools with distinct names.");
          tools.set(key, {
            description: (tool.description || tool.name).slice(0, 2048),
            parameters: tool.inputSchema,
            async run(args) {
              const result = toolResult.safeParse(
                await client.request("tools/call", { name: tool.name, arguments: args }),
              );
              if (!result.success) throw Error("Invalid MCP result.");
              const { content, structuredContent, isError } = result.data;
              const value =
                structuredContent != null
                  ? JSON.stringify(structuredContent)
                  : content
                      ?.filter((part) => part.type === "text")
                      .map((part) => part.text)
                      .join("\n");
              return (isError ? "MCP tool reported an error. " : "") + (value || "No text returned.");
            },
          });
        }
      } while (cursor);
      if (!seen.size) throw Error("Selected MCP server exposes no tools.");
    }
    return close;
  } catch (e) {
    close();
    signal.throwIfAborted();
    // Never forward server-provided error payloads, executable paths or config.
    throw Error("Could not load MCP tools. Verify the selected stdio commands and environment.");
  }
}
