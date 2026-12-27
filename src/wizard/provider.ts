import inquirer from "inquirer";

export async function promptProvider(): Promise<{provider: string; model: string; apiKey: string}> {
  const { provider } = await inquirer.prompt([{
    type: "list", name: "provider", message: "Model provider",
    choices: ["ollama", "openrouter", "anthropic", "openai"],
  }]);
  const { model } = await inquirer.prompt([{
    type: "input", name: "model", message: "Model ID (use a locally installed model for Ollama)",
    default: provider === "ollama" ? "qwen3:8b" : undefined,
    validate: (s: string) => /^[\w./:+-]+$/.test(s) || "Enter a model ID",
  }]);
  if (provider === "ollama") return { provider, model, apiKey: "" };
  const { apiKey } = await inquirer.prompt([{
    type: "password", name: "apiKey", mask: "*", message: "Provider key (stored locally)",
    validate: (s: string) => /^[!-~]+$/.test(s) || "Enter a key",
  }]);
  return { provider, model, apiKey };
}
