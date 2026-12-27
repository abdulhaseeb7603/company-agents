// Run after npm run build, with ZeroClaw 0.9.1 on PATH or ZEROCLAW_BIN set.
// Only the generated endpoint is substituted. No DeepSeek credentials or quota.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { buildConfig } from "../dist/generators/agent-workspace.js";
import { usageAccounting } from "../docker/worker.mjs";

const key = "fixture-only";
const dir = await mkdtemp(join(tmpdir(), "deepseek-smoke-"));
const calls = [];
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  calls.push({ url: req.url, method: req.method, auth: req.headers.authorization, body });
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      id: "chat-fixture",
      object: "chat.completion",
      created: 1234567,
      model: body.model,
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "OK-fixture" } }],
      usage: {
        prompt_tokens: 110,
        completion_tokens: 20,
        total_tokens: 130,
        prompt_cache_hit_tokens: 100,
        prompt_cache_miss_tokens: 10,
        prompt_tokens_details: { cached_tokens: 100 },
      },
    }),
  );
});

try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  for (const thinking of [false, true]) {
    const slug = "product";
    const root = join(dir, String(thinking));
    const cwd = join(root, "agents", slug, "workspace");
    await mkdir(cwd, { recursive: true });
    const config = buildConfig(slug, { provider: "deepseek", thinking }, 20);
    const uri = "https://api.deepseek.com/chat/completions";
    assert.ok(config.includes(uri));
    const local = config.replace(uri, "http://127.0.0.1:" + server.address().port + "/chat/completions");
    assert.ok(!local.includes("https://"));
    await writeFile(join(root, "config.toml"), local + 'api_key = "' + key + '"\n', { mode: 0o600 });
    const { stdout } = await promisify(execFile)(
      process.env.ZEROCLAW_BIN || "zeroclaw",
      ["agent", "--config-dir", root, "-a", slug, "-m", "Reply with the fixture result."],
      { cwd, env: { PATH: process.env.PATH, HOME: root, NO_COLOR: "1" }, timeout: 15000 },
    );
    assert.equal(stdout.trim(), "OK-fixture");
    assert.equal(calls.length, 1);
    const request = calls.pop();
    assert.equal(request.auth, "Bearer " + key);
    assert.equal(request.url, "/chat/completions");
    assert.equal(request.method, "POST");
    assert.equal(request.body.model, "deepseek-flash");
    assert.equal(request.body.thinking.type, thinking ? "enabled" : "disabled");
    assert.equal(request.body.tools?.length ?? 0, 0);
    assert.ok(!JSON.stringify(request.body).includes(key));
    const { usage } = JSON.parse(await readFile(join(root, "data/state/costs.jsonl"), "utf8"));
    assert.equal(usage.cached_input_tokens, 100);
    assert.ok(Math.abs(usage.cost_usd - 0.0000276) < 1e-10);
    assert.deepEqual(await usageAccounting(config, key, usage), { costStatus: "estimated" });
  }
  console.log(
    "ZeroClaw direct Flash request, both thinking modes, reply and cached price receipts passed on loopback.",
  );
} finally {
  server.close();
  await rm(dir, { recursive: true, force: true });
}
