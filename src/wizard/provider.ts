import inquirer from "inquirer";
import { DEEPSEEK_FLASH, ROUTER_FLASH, type Model } from "../generators/agent-workspace.js";

export type Selection = Required<Pick<Model, "provider" | "model">> &
  Pick<Model, "thinking"> & { apiKey: string };

function defaultModel(provider: string) {
  if (provider === "deepseek") return DEEPSEEK_FLASH;
  if (provider === "openrouter") return ROUTER_FLASH;
  if (provider === "ollama") return "qwen3:8b";
}

function modelError(provider: string, value: string) {
  if (!/^[\w./:+-]+$/.test(value)) return "Enter a model ID";
  if (provider === "deepseek" && (value.includes("/") || value === "deepseek-v4.1-flash"))
    return "Use deepseek-flash for the direct DeepSeek V4.1 Flash API";
  if (provider === "openrouter" && [DEEPSEEK_FLASH, "deepseek-v4.1-flash"].includes(value))
    return "Use " + ROUTER_FLASH + " on OpenRouter";
}

// An ambient API key alone never opts a local deployment into hosted inference.
export function unattendedProvider(env: NodeJS.ProcessEnv): Selection {
  const provider = env.COMPANY_AGENTS_PROVIDER ?? "ollama";
  const model = env.COMPANY_AGENTS_MODEL || defaultModel(provider);
  if (!model || !["ollama", "deepseek", "openrouter"].includes(provider))
    throw Error("Choose deepseek, openrouter or ollama for COMPANY_AGENTS_PROVIDER.");
  const error = modelError(provider, model);
  if (error) throw Error(error);
  if (provider === "ollama") return { provider, model, apiKey: "" };
  const name = provider === "deepseek" ? "DEEPSEEK_API_KEY" : "OPENROUTER_API_KEY";
  const apiKey = env[name];
  if (!apiKey || !/^[!-~]+$/.test(apiKey)) throw Error("Set a valid " + name + " for this provider.");
  const thinking = env.COMPANY_AGENTS_THINKING;
  if (
    thinking !== undefined &&
    !(provider === "deepseek" && model === DEEPSEEK_FLASH && /^[01]$/.test(thinking))
  )
    throw Error("COMPANY_AGENTS_THINKING accepts 0 or 1 for direct deepseek-flash.");
  return { provider, model, apiKey, ...(thinking === "1" ? { thinking: true } : {}) };
}

export async function promptProvider(): Promise<Selection> {
  const { provider } = await inquirer.prompt([
    {
      type: "list",
      name: "provider",
      message: "Model provider",
      choices: ["ollama", "deepseek", "openrouter", "anthropic", "openai"],
    },
  ]);
  const { model } = await inquirer.prompt([
    {
      type: "input",
      name: "model",
      message: "Model ID (use a locally installed model for Ollama)",
      default: defaultModel(provider),
      validate: (s: string) => modelError(provider, s) ?? true,
    },
  ]);
  if (provider === "ollama") return { provider, model, apiKey: "" };
  const { thinking } =
    provider === "deepseek" && model === DEEPSEEK_FLASH
      ? await inquirer.prompt([
          {
            type: "confirm",
            name: "thinking",
            message: "Enable extended thinking? This takes more time and tokens.",
            default: false,
          },
        ])
      : {};
  const { apiKey } = await inquirer.prompt([
    {
      type: "password",
      name: "apiKey",
      mask: "*",
      message: "Provider key (stored locally)",
      validate: (s: string) => /^[!-~]+$/.test(s) || "Enter a key",
    },
  ]);
  return { provider, model, apiKey, ...(thinking ? { thinking: true } : {}) };
}
