import inquirer from "inquirer";
import { PaperclipClient } from "../paperclip/client.js";
import { createAgentWorkspace, readPersona } from "../generators/agent-workspace.js";
import { AgentDefSchema, CompanyTemplateSchema } from "../schemas.js";
import { seedCompany } from "../paperclip/seeder.js";
import { loadRuntime, persist } from "./init.js";

export async function addCommand(companyId: string): Promise<void> {
  const runtime = await loadRuntime();
  if (runtime.state.companyId !== companyId) throw new Error("Company ID must match the initialized project");
  const response = await inquirer.prompt([
    { type: "input", name: "name", message: "Agent name" },
    { type: "input", name: "slug", message: "Unique slug" },
    { type: "list", name: "role", message: "Role", choices: AgentDefSchema.shape.role.options },
    { type: "list", name: "reportsTo", message: "Manager", choices: Object.keys(runtime.state.agentMap) },
    { type: "number", name: "budget", message: "Monthly budget in USD", default: 10 },
    { type: "input", name: "heartbeat", message: "Cron schedule", default: "0 9 * * 1-5" },
    { type: "input", name: "goal", message: "Goal" },
  ]);
  const agent = AgentDefSchema.parse({ ...response, toolsets: [], goals: [response.goal] });
  const { template } = runtime;
  runtime.template = CompanyTemplateSchema.parse({ ...template, agents: [...template.agents, agent] });
  await createAgentWorkspace("agents", agent, template.name, await readPersona(agent), runtime.model);
  await persist(runtime);
  await seedCompany(new PaperclipClient("http://127.0.0.1:3100", ""), runtime.template,
    runtime.state, () => persist(runtime), runtime.timezone, false);
  console.log("Agent registered with a paused review schedule", agent.slug);
}
