import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import YAML from "yaml";
import { scaffold, loadRuntime } from "../src/commands/init.js";
import { switchModel } from "../src/commands/model.js";
import { buildConfig, packageRoot } from "../src/generators/agent-workspace.js";
import { CompanyTemplateSchema } from "../src/schemas.js";
import { unattendedProvider } from "../src/wizard/provider.js";
import { usageAccounting } from "../docker/worker.mjs";

const input = { COMPANY_AGENTS_PROVIDER: "deepseek", DEEPSEEK_API_KEY: "local-test-value" };
const direct = unattendedProvider(input);
it("only selects the remote Flash endpoint on explicit opt-in", () => {
  expect(unattendedProvider({ DEEPSEEK_API_KEY: "unused" })).toEqual({
    provider: "ollama",
    model: "qwen3:8b",
    apiKey: "",
  });
  expect(direct).toMatchObject({ provider: "deepseek", model: "deepseek-flash" });
  expect(() => unattendedProvider({ COMPANY_AGENTS_PROVIDER: "deepseek" })).toThrow("DEEPSEEK_API_KEY");
  expect(() => unattendedProvider({ ...input, COMPANY_AGENTS_MODEL: "deepseek-v4.1-flash" })).toThrow(
    "deepseek-flash",
  );
  const config = buildConfig("growth", direct, 10);
  expect(config).toContain('uri = "https://api.deepseek.com/chat/completions"');
  expect(config).toContain('type = "disabled"');
  expect(config).toContain('model_provider = "deepseek.company"');
  expect(config).toContain("input_per_mtok = 0.30");
  expect(config).not.toContain(direct.apiKey);
  const extended = unattendedProvider({ ...input, COMPANY_AGENTS_THINKING: "1" });
  expect(buildConfig("growth", extended, 10)).toContain('type = "enabled"');
  const via = unattendedProvider({ COMPANY_AGENTS_PROVIDER: "openrouter", OPENROUTER_API_KEY: "router-key" });
  const routed = buildConfig("growth", via, 20);
  expect(routed).toContain('model_provider = "openrouter.company"');
  expect(routed).toContain('model = "deepseek/deepseek-v4.1-flash"');
  expect(routed).not.toContain("api.deepseek.com");
});

it("recognizes the pinned Rust worker's positive price receipt and keeps unknowns unpriced", async () => {
  const config = buildConfig("growth", direct, 10);
  const paid = { model: direct.model, cost_usd: 0.0000276, input_tokens: 110, output_tokens: 20 };
  expect(await usageAccounting(config, direct.apiKey, paid)).toEqual({ costStatus: "estimated" });
  for (const sample of [{ cost_usd: 0 }, { pricing_available: false }]) {
    expect(await usageAccounting(config, direct.apiKey, { ...paid, ...sample })).toEqual({
      costStatus: "unpriced",
    });
  }
});

it("switches all generated roles and the analyst together without changing work or exposing a key", async () => {
  const root = process.cwd();
  const dir = await mkdtemp(join(tmpdir(), "company-model-"));
  try {
    process.chdir(dir);
    const template = CompanyTemplateSchema.parse(
      YAML.parse(await readFile(join(packageRoot, "templates", "venture.yaml"), "utf8")),
    );
    const runtime = {
      template,
      model: { provider: "ollama", model: "qwen3:8b" },
      state: { agentMap: {}, routines: {}, scheduled: {} },
      active: false,
      timezone: "UTC",
    };
    await scaffold(runtime, "");
    const memory = "agents/growth/.zeroclaw/workspace/MEMORY.md";
    await writeFile(memory, "keep this report");
    const analyst = "agents/.analysis/analyst/.zeroclaw/config.toml";
    const original = await readFile(analyst, "utf8");
    await writeFile(analyst, "# customized\n" + original);
    await expect(switchModel(direct)).rejects.toThrow("Custom profile");
    expect(await readFile(".company-agents/model-key", "utf8")).toBe("");
    expect(await loadRuntime()).toEqual(runtime);
    await writeFile(analyst, original);
    await switchModel(direct);
    expect(await readFile(memory, "utf8")).toBe("keep this report");
    expect(await readFile(".company-agents/model-key", "utf8")).toBe(direct.apiKey);
    expect(await loadRuntime()).toEqual({ ...runtime, model: { provider: "deepseek", model: direct.model } });
    for (const slug of [...template.agents.map((a) => a.slug), ".analysis/analyst"]) {
      const cfg = await readFile("agents/" + slug + "/.zeroclaw/config.toml", "utf8");
      expect(cfg).toContain('model = "deepseek-flash"');
      expect(cfg).toContain("deny_all_tools = true");
      expect(cfg).not.toContain(direct.apiKey);
    }
    await switchModel(unattendedProvider({}));
    expect(await readFile(analyst, "utf8")).toBe(original);
    expect(await readFile(".company-agents/model-key", "utf8")).toBe("");
  } finally {
    process.chdir(root);
    await rm(dir, { recursive: true, force: true });
  }
});
