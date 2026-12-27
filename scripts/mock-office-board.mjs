// Disposable browser fixture. Real founder HTTP server, ledger, queue and approvals.
// In-memory board and scripted replies only. Never contacts Paperclip, a model or a mailbox.
// Run npm run build, then node scripts/mock-office-board.mjs. Ctrl+C removes the fixture.
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { makeControls, officeServer } from "../dist/office.js";

const template = parse(await readFile(new URL("../templates/venture.yaml", import.meta.url), "utf8"));
const agents = template.agents.map(({ slug, role, name, reportsTo }) => ({
  id: "agent-" + slug,
  slug,
  name,
  role,
  manager: reportsTo,
  status: "idle",
}));
const agentMap = Object.fromEntries(agents.map((a) => [a.slug, a.id]));
const dir = await mkdtemp(join(tmpdir(), "office-browser-"));
const companyId = "fixture",
  projectId = "pilot";
const projects = [{ id: projectId, name: "Artwork pilot", companyId }];
const tasks = [];
const now = () => new Date().toISOString();
const answers = {
  chat: "The next step is to ask for a sample order.",
  assign: "The pilot needs a measurable baseline.",
  revise: "Compare proof delays across five orders.",
  goal: JSON.stringify({ research: "Check proof requirements", product: "Define a small pilot" }),
  delegate: "The proof must match the order size.",
  summary: "Check artwork dimensions before printing.",
};
const read = async () =>
  structuredClone({
    at: now(),
    company: "Browser fixture",
    mode: "test",
    projects,
    defaultProjectId: projectId,
    agents,
    tasks,
    drafts: [],
    warnings: [],
    board: true,
    projectsAvailable: true,
    crm: false,
  });
read.getClient = async () => ({
  async createProject(companyId, name) {
    const project = { id: "project-" + projects.length, name, companyId };
    projects.push(project);
    return project;
  },
  async createIssue(companyId, { title, description, projectId, assigneeAgentId }) {
    const code = "PIL-" + (tasks.length + 1);
    const slug = agents.find((a) => a.id === assigneeAgentId).slug;
    const task = {
      id: code,
      code,
      companyId,
      assigneeAgentId,
      slug,
      title,
      description,
      projectId,
      status: "in_progress",
      version: "v1",
      created: now(),
      started: now(),
      updated: now(),
      comments: [],
    };
    tasks.push(task);
    // Use "hold-open" in a task title to keep it interruptible until explicitly stopped.
    if (!title.includes("hold-open"))
      setTimeout(() => {
        if (task.status !== "in_progress") return;
        const action = description.split(" ")[1];
        const body =
          action === "goal" && title.includes("hold-team")
            ? JSON.stringify({ research: "hold-open for input", product: "hold-open for approval" })
            : answers[action];
        task.comments.push({ body, at: now(), authorAgentId: assigneeAgentId });
        Object.assign(task, { status: "done", version: "v2", updated: now(), finished: now() });
      }, 350).unref();
    return { id: task.id };
  },
  async officeIssue(id) {
    return structuredClone(tasks.find((task) => task.id === id));
  },
  async cancelOfficeIssue(id) {
    const task = tasks.find((task) => task.id === id);
    if (task.status !== "in_progress") throw Error("Unexpected cancellation");
    Object.assign(task, { status: "cancelled", version: "v2", updated: now(), finished: now() });
    return structuredClone(task);
  },
  async comments(id) {
    return structuredClone(tasks.find((task) => task.id === id).comments);
  },
  async officeLiveRuns() {
    return [];
  },
});
let timer;
try {
  const state = { companyId, projectId, agentMap };
  await writeFile(join(dir, "runtime.json"), JSON.stringify({ template, state }));
  const controls = await makeControls(dir, read);
  const server = officeServer(read, controls).listen(0, "127.0.0.1");
  await once(server, "listening");
  console.log("http://127.0.0.1:" + server.address().port + "/#control=" + controls.token);
  timer = setInterval(() => void controls.tick(), 100);
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
      server.close();
      server.closeAllConnections();
    });
  await once(server, "close");
} finally {
  clearInterval(timer);
  await rm(dir, { recursive: true, force: true });
}
