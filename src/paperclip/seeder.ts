import type { CompanyTemplate } from "../schemas.js";
import type { PaperclipClient } from "./client.js";
import type { CreateAgentRequest } from "../types.js";

export interface SeedResult {
  companyId?: string;
  goalId?: string;
  projectId?: string;
  agentMap: Record<string, string>;
  routines: Record<string, string>;
  scheduled: Record<string, boolean>;
}

export function topologicalSort(agents: CompanyTemplate["agents"]): CompanyTemplate["agents"] {
  const sorted: CompanyTemplate["agents"] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();

  function visit(slug: string) {
    if (visited.has(slug)) return;
    if (visiting.has(slug)) {
      throw new Error(`Circular dependency detected: agent "${slug}" forms a cycle in reportsTo`);
    }
    const agent = agents.find(a => a.slug === slug);
    if (!agent) return;
    visiting.add(slug);
    if (agent.reportsTo && !visited.has(agent.reportsTo)) {
      visit(agent.reportsTo);
    }
    visiting.delete(slug);
    visited.add(slug);
    sorted.push(agent);
  }

  for (const agent of agents) {
    visit(agent.slug);
  }

  return sorted;
}

export function agentRegistration(
  agent: CompanyTemplate["agents"][number], children: string[], reportsTo?: string,
): CreateAgentRequest {
  return {
    name: agent.name, role: agent.role, reportsTo,
    adapterType: "process",
    adapterConfig: {
      command: "node",
      args: ["/opt/company/worker.mjs", agent.slug, ...children],
      cwd: "/opt/company", timeoutSec: 180,
    },
    budgetMonthlyCents: Math.round(agent.budget * 100),
  };
}

type SeedClient = Pick<PaperclipClient,
  "createCompany" | "createProject" | "createGoal" | "createAgent"
  | "setHiringApproval" | "createRoutine" | "scheduleRoutine">;

export async function seedCompany(
  client: SeedClient, template: CompanyTemplate,
  state: SeedResult = { agentMap: {}, routines: {}, scheduled: {} },
  save: () => Promise<void> = async () => {},
  timezone = "UTC",
  activate = false,
): Promise<SeedResult> {
  const agents = topologicalSort(template.agents);
  const { name, mission } = template;
  if (!state.companyId) {
    state.companyId = (await client.createCompany(name, mission)).id;
    await save();
  }
  const id = state.companyId;
  if (!state.goalId) {
    state.goalId = (await client.createGoal(id, { title: mission, level: "company" })).id;
    await save();
  }
  if (!state.projectId) {
    state.projectId = (await client.createProject(id, name + " operations")).id;
    await save();
  }
  const remaining = agents.filter(a => !state.agentMap[a.slug]);
  if (remaining.length) {
    // Board-only operation for a brand new, private company. Restore before
    // creating any schedules, including when an adapter registration fails.
    await client.setHiringApproval(id, false);
    try {
      for (const agent of remaining) {
        const children = agents.filter(a => a.reportsTo === agent.slug).map(a => a.slug);
        const manager = agent.reportsTo ? state.agentMap[agent.reportsTo] : undefined;
        const record = await client.createAgent(id, agentRegistration(agent, children, manager));
        state.agentMap[agent.slug] = record.id;
        await save();
      }
    } finally {
      await client.setHiringApproval(id, true);
    }
  }
  for (const agent of agents) {
    const slug = agent.slug;
    if (!state.routines[slug]) {
      const routine = await client.createRoutine(id, {
        title: agent.name + " review",
        description: agent.goals.join("\n"),
        assigneeAgentId: state.agentMap[slug],
        projectId: state.projectId, goalId: state.goalId,
        status: activate ? "active" : "paused",
      });
      state.routines[slug] = routine.id;
      await save();
    }
    if (!state.scheduled[slug]) {
      await client.scheduleRoutine(state.routines[slug], agent.heartbeat, timezone);
      state.scheduled[slug] = true;
      await save();
    }
  }
  return state;
}
