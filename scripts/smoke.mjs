// Compiled entry point, fresh process per transition. Local fixtures only.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { strict as assert } from "node:assert";
import { fixtures, pain, rivals, prospects } from "../dist/business/demo.js";
const cli = resolve("dist/index.js");
const dir = await mkdtemp(join(tmpdir(), "company-qa-"));
const native = process.argv.includes("--native");
const hits = [];
const srv = createServer(async (req, res) => {
  let s = "";
  for await (const chunk of req) s += chunk;
  const prompt = s || "{}";
  const content = JSON.stringify(
    prompt.includes("Market researcher")
      ? fixtures.ideas
      : prompt.includes("skeptical procurement")
        ? fixtures.reviews
        : prompt.includes("Audit the funnel")
          ? fixtures.summary
          : fixtures.draft,
  );
  hits.push([req.url, content]);
  const message = { role: "assistant", content };
  res.writeHead(200, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      model: "qwen3:8b",
      message,
      done: true,
      response: content,
      choices: [{ index: 0, message, finish_reason: "stop" }],
      prompt_eval_count: 15,
      eval_count: 10,
      created_at: new Date().toISOString(),
      models: [{ name: "qwen3:8b" }],
    }),
  );
});
try {
  srv.listen(native ? 11434 : 0, "127.0.0.1");
  await once(srv, "listening");
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: dir,
    VENTURE_AI: native ? "native" : "ollama",
    OLLAMA_HOST: "http://127.0.0.1:" + srv.address().port,
    ZEROCLAW_BIN: process.env.ZEROCLAW_BIN,
    MAIL_FROM: "ceo@example.org",
    POSTAL_ADDRESS: "Fictional address",
    BUSINESS_NAME: "Sample Company",
    VENTURE_MODE: "test",
    ALLOW_SEND: "false",
  };
  const run = async (...args) =>
    (
      await promisify(execFile)(process.execPath, [cli, "venture", ...args], {
        cwd: dir,
        timeout: 30000,
        env,
      })
    ).stdout;
  for (const [name, items] of Object.entries({ pain, rivals, prospects }))
    await writeFile(join(dir, name + ".json"), JSON.stringify(items));
  assert.match(await run("demo"), /P1 +delivered/);
  assert.equal(hits.length, 0);
  await run("discover", "order entry", "--file", "pain.json", "--alternatives", "rivals.json");
  await run("choose", "I1", "--why", "Confirmed separate first-party reports.");
  await run("source", "--file", "prospects.json");
  await run(
    "qualify",
    "P1",
    "--company",
    "Oak Supply",
    "--email",
    "contact@example.org",
    "--reason",
    "Explicit request for a pilot.",
  );
  const report = await run("draft", "P1");
  const code = report.match(/Review ([a-f0-9]{12})/)[1];
  await assert.rejects(run("send", "P1", "--approve", code), /ALLOW_SEND/);
  await run("review");
  const html = await readFile(join(dir, ".company-agents", "test", "dashboard.html"), "utf8");
  assert.ok(html.includes("Oak Supply") && html.includes("contact@example.org") && html.includes(code));
  assert.match(await run("show", "P1"), /One question about/);
  await run("stop", "contact@example.org");
  await assert.rejects(run("send", "P1", "--approve", code), /suppressed/);
  assert.equal(hits.filter(([u]) => u.includes("chat") || u.includes("generate")).length, 4);
  console.log("Compiled CLI smoke passed", env.VENTURE_AI, "with local model fixture");
} finally {
  srv.close();
  await rm(dir, { recursive: true, force: true });
}
