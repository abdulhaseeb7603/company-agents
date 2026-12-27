import { it, expect, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import YAML from "yaml";
import { seedCompany } from "../src/paperclip/seeder.js";
import { CompanyTemplateSchema } from "../src/schemas.js";
import { readPersona } from "../src/generators/agent-workspace.js";

const template = CompanyTemplateSchema.parse(YAML.parse(readFileSync("templates/venture.yaml","utf8")));
function client() {
  return {
    createCompany: vi.fn().mockResolvedValue({id:"company"}),
    createGoal: vi.fn().mockResolvedValue({id:"goal"}),
    createProject: vi.fn().mockResolvedValue({id:"project"}),
    createAgent: vi.fn().mockImplementation(async (_id, a) => ({id: a.name})),
    setHiringApproval: vi.fn().mockResolvedValue(undefined),
    createRoutine: vi.fn().mockImplementation(async (_id,r) => ({id:r.title})),
    scheduleRoutine: vi.fn().mockResolvedValue(undefined),
  };
}
it.each(readdirSync("templates"))("validates shipped profiles in %s", async name => {
  const data = CompanyTemplateSchema.parse(YAML.parse(readFileSync("templates/" + name, "utf8")));
  for (const agent of data.agents) {
    const persona = await readPersona(agent);
    expect(persona.length).toBeGreaterThan(50);
    if (agent.slug === "outreach" || agent.slug === "sales") expect(persona).toContain("Outreach Specialist");
  }
});
it("registers managers first and wires all five routines to the correct process and timezone", async () => {
  const api = client();
  const state = await seedCompany(api,{ ...template, agents: [...template.agents].reverse() }, undefined, undefined, "Asia/Karachi");
  expect(api.createAgent.mock.calls[0][1].name).toBe("Growth Manager");
  for (const agent of template.agents) {
    expect(api.createAgent).toHaveBeenCalledWith("company", expect.objectContaining({
      name: agent.name, reportsTo: agent.reportsTo ? "Growth Manager" : undefined,
      adapterType: "process", budgetMonthlyCents: agent.budget * 100,
      adapterConfig: expect.objectContaining({ args: expect.arrayContaining([agent.slug]) }),
    }));
    expect(api.scheduleRoutine).toHaveBeenCalledWith(agent.name + " review", agent.heartbeat, "Asia/Karachi");
  }
  expect(api.createRoutine.mock.calls.every(c => c[1].status === "paused")).toBe(true);
  await seedCompany(api, template, state);
  expect(api.createAgent).toHaveBeenCalledTimes(5);
  expect(api.createRoutine).toHaveBeenCalledTimes(5);
  expect(api.scheduleRoutine).toHaveBeenCalledTimes(5);
});
it("restores hiring policy even if the process adapter rejects an agent", async () => {
  const api = client();
  api.createAgent.mockRejectedValueOnce(new Error("Unavailable"));
  await expect(seedCompany(api, template)).rejects.toThrow("Unavailable");
  expect(api.setHiringApproval).toHaveBeenLastCalledWith("company", true);
  expect(api.createRoutine).not.toHaveBeenCalled();
});
it("refuses cyclic reporting structures before any POST", async () => {
  const api = client(), bad = structuredClone(template);
  bad.agents[0].reportsTo = "sales";
  await expect(seedCompany(api, bad)).rejects.toThrow("Circular");
  expect(api.createCompany).not.toHaveBeenCalled();
});
