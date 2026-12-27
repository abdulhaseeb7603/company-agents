import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildConfig } from "../generators/agent-workspace.js";
import { promptProvider, unattendedProvider, type Selection } from "../wizard/provider.js";
import { loadRuntime } from "./init.js";

type Edit = { path: string; before: string; after: string };

async function replace(path: string, content: string) {
  const staged = path + "." + randomUUID();
  try {
    await writeFile(staged, content, { flag: "wx", mode: 0o600 });
    await rename(staged, path);
  } finally {
    await rm(staged, { force: true });
  }
}

// Only generated profiles are replaceable. Never overwrite custom permission
// settings. Read and validate the entire set before changing any credentials.
export async function switchModel(selection: Selection) {
  const { apiKey, ...next } = selection;
  if (next.provider === "ollama" ? apiKey !== "" : !/^[!-~]+$/.test(apiKey))
    throw Error("Check the provider key.");
  const runtime = await loadRuntime();
  const edits: Edit[] = [];
  const roles = [
    ...runtime.template.agents.map(({ slug, budget }) => ({ slug, budget, dir: "agents" })),
    { slug: "analyst", budget: 20, dir: "agents/.analysis" },
  ];
  for (const { slug, budget, dir } of roles) {
    const path = join(dir, slug, ".zeroclaw", "config.toml");
    const before = await readFile(path, "utf8");
    const current = buildConfig(slug, runtime.model, budget);
    // The original OpenRouter preset had no rate sheet.
    const legacy = current.replace(
      /\[cost\.rates\.providers\.models\.openrouter\.[^\n]+\n(?:[^\n]+\n){3}/,
      "",
    );
    if (before !== current && before !== legacy)
      throw Error("Custom profile at " + path + ". Back up and merge its changes before switching.");
    edits.push({ path, before, after: buildConfig(slug, next, budget) });
  }
  const state = ".company-agents/runtime.json";
  const key = ".company-agents/model-key";
  edits.push({
    path: state,
    before: await readFile(state, "utf8"),
    after: JSON.stringify({ ...runtime, model: next }, null, 2),
  });
  edits.push({ path: key, before: await readFile(key, "utf8"), after: apiKey });
  const written: Edit[] = [];
  try {
    for (const edit of edits) {
      if (edit.before === edit.after) continue;
      await replace(edit.path, edit.after);
      written.push(edit);
    }
  } catch (error) {
    for (const edit of written.reverse()) await replace(edit.path, edit.before);
    throw error;
  }
}

export async function modelCommand() {
  // Docker bind mounts can keep the original key inode after a rename. A
  // stopped worker cannot accidentally use the previous provider's secret.
  if (execFileSync("docker", ["compose", "ps", "-q", "paperclip"], { encoding: "utf8" }).trim())
    throw Error("Finish active jobs, stop the office and run docker compose stop paperclip first.");
  const selection = process.env.COMPANY_AGENTS_PROVIDER
    ? unattendedProvider(process.env)
    : await promptProvider();
  await switchModel(selection);
  console.log("Configured", selection.provider, selection.model, "for every role and the analyst.");
  console.log("Recreate the service with docker compose up -d --build --force-recreate --wait paperclip");
}
