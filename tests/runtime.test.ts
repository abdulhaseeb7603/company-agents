import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { scaffold, loadRuntime } from "../src/commands/init.js";
import { packageRoot } from "../src/generators/agent-workspace.js";
import { CompanyTemplateSchema } from "../src/schemas.js";

describe("fresh project", () => {
  it("packages the worker, isolates the model key and never overwrites an existing deployment", async () => {
    const root = process.cwd();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "company-init-"));
    const template = CompanyTemplateSchema.parse(YAML.parse(
      await fs.readFile(path.join(packageRoot, "templates", "venture.yaml"), "utf8")));
    const runtime = { template, model: { provider: "openrouter", model: "x/local" },
      state: { agentMap: {}, routines: {}, scheduled: {} }, active: false, timezone: "UTC" };
    try {
      process.chdir(dir);
      await scaffold(runtime, "fixture-key");
      expect(await loadRuntime()).toEqual(runtime);
      expect(JSON.stringify(await loadRuntime())).not.toContain("fixture-key");
      expect(await fs.readFile("docker/worker.mjs", "utf8")).toContain("zeroclaw");
      expect(YAML.parse(await fs.readFile(".company-agents/search/settings.yml", "utf8")).search.formats).toContain("json");
      for (const name of ["sales", ".analysis/analyst"]) {
        const config = await fs.readFile("agents/" + name + "/.zeroclaw/config.toml", "utf8");
        expect(config).toContain("deny_all_tools = true");
        expect(config).toContain("agentic = false");
        expect(config).not.toContain("fixture-key");
      }
      const memory = "agents/sales/.zeroclaw/workspace/MEMORY.md";
      await fs.writeFile(memory, "old review");
      await expect(scaffold(runtime, "replacement")).rejects.toThrow("Refusing");
      expect(await fs.readFile(memory, "utf8")).toBe("old review");
      expect(await fs.readFile(".company-agents/model-key", "utf8")).toBe("fixture-key");
    } finally {
      process.chdir(root);
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
