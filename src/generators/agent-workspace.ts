import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentDef } from "../schemas.js";

export const packageRoot = fileURLToPath(new URL("../../", import.meta.url));
export interface Model { provider?: string; model?: string; thinking?: boolean }
export const DEEPSEEK_FLASH = "deepseek-flash";
export const ROUTER_FLASH = "deepseek/deepseek-v4.1-flash";

export async function readPersona(agent: AgentDef): Promise<string> {
  const names: Record<string, string> = { cmo: "social-manager", general: "content-writer" };
  const file = agent.soulTemplate ?? (names[agent.role] ?? agent.role) + ".soul.md";
  if (!/^[a-z0-9-]+\.soul\.md$/.test(file)) throw new Error("Invalid persona file");
  return fs.readFile(path.join(packageRoot, "personas", file), "utf8");
}

// The provider table is deliberately last. The worker injects credentials only
// into a private throwaway copy, never the prompt or an adapter argument.
export function buildConfig(slug: string, config: Model, budget: number): string {
  const { provider = "ollama", model = provider === "deepseek" ? DEEPSEEK_FLASH : "qwen3:8b" } = config;
  const direct = provider === "deepseek" && model === DEEPSEEK_FLASH;
  const routed = provider === "openrouter" && model === ROUTER_FLASH;
  if (!["ollama", "deepseek", "openai", "anthropic", "openrouter"].includes(provider)
    || !/^[a-z0-9][a-z0-9-]*$/.test(slug) || !/^[\w./:+-]+$/.test(model)) {
    throw new Error("Invalid ZeroClaw profile");
  }
  return [
    "schema_version = 4",
    "[runtime_profiles.limited]", "agentic = false",
    "[risk_profiles.review]", 'level = "readonly"', "deny_all_tools = true", "allowed_commands = []",
    "[tools]", "optional = []",
    "[memory]", 'search_mode = "bm25"', "auto_save = false",
    "[cost]", "enabled = true", "monthly_limit_usd = " + budget,
    "[cost.enforcement]", 'mode = "block"',
    // Conservative estimates for board budgets. See docs/deepseek.md for rate assumptions.
    ...(direct || routed ? [
      '[cost.rates.providers.models.' + provider + '.' + JSON.stringify(model) + ']',
      'input_per_mtok = ' + (direct ? '0.30' : '0.375'),
      'output_per_mtok = ' + (direct ? '1.20' : '1.50'),
      'cached_input_per_mtok = ' + (direct ? '0.006' : '0.375'),
    ] : []),
    "[agents." + slug + "]", 'model_provider = "' + provider + '.company"',
    'risk_profile = "review"', 'runtime_profile = "limited"',
    "[agents." + slug + ".memory]", 'backend = "none"',
    "[providers.models." + provider + ".company]", "model = " + JSON.stringify(model),
    ...(direct ? [
      'uri = "https://api.deepseek.com/chat/completions"',
      'provider_extra = { thinking = { type = "' + (config.thinking ? "enabled" : "disabled") + '" } }',
    ] : []),
    ...(provider === "ollama" ? ['uri = "http://127.0.0.1:11434"'] : []),
    "",
  ].join("\n");
}

export async function createAgentWorkspace(
  baseDir: string, agent: AgentDef, companyName: string, soulContent: string, config: Model = {},
): Promise<string> {
  const profile = buildConfig(agent.slug, config, agent.budget);
  const root = path.join(baseDir, agent.slug, ".zeroclaw");
  const workspace = path.join(root, "workspace");
  await fs.mkdir(workspace, { recursive: true });
  const identity = [agent.name, agent.role, companyName, ...agent.goals].join("\n");
  const files = {
    "IDENTITY.md": identity,
    "SOUL.md": soulContent.replaceAll("{{company_name}}", companyName),
    "AGENTS.md": "Analyze only the supplied facts. Never claim a search, contact, sale or payment without evidence. All external actions require owner approval.",
    "MEMORY.md": "",
    "USER.md": "",
  };
  for (const [name, body] of Object.entries(files)) {
    await fs.writeFile(path.join(workspace, name), body, { flag: "wx", mode: 0o600 });
  }
  await fs.writeFile(path.join(root, "config.toml"), profile, { flag: "wx", mode: 0o600 });
  return root;
}
