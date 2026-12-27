import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

const host: Record<string, Function> = {};
runInNewContext(readFileSync("office/handoff.js", "utf8"), { window: host });
const events = host.officeHandoffs;
const roster = [
  { slug: "growth" },
  { slug: "product", manager: "growth" },
  { slug: "sales", manager: "growth" },
];
const time = (s: number) => new Date(1700000000000 + s * 1000).toISOString();
const id = (n: number) => "11111111-2222-4333-8444-" + String(n).padStart(12, "0");
const goal = { id: id(1), projectId: "pilot", slug: "growth", action: "goal", at: time(1), status: "done" };
const child = {
  id: id(3),
  parent: goal.id,
  projectId: "pilot",
  slug: "product",
  action: "delegate",
  taskId: "task-3",
  at: time(3),
  status: "done",
};
const task = {
  id: child.taskId,
  slug: child.slug,
  projectId: child.projectId,
  status: "done",
  created: time(3),
  description: "[Office delegate " + child.id + "]\nPrepare the preview",
  comments: [{ body: "Preview checked", at: time(4) }],
};
const edge = { id: child.id, group: goal.id, from: goal.slug, to: child.slug, projectId: goal.projectId };
const assignment = { ...edge, phase: "delegate" };
const report = { ...edge, phase: "report" };

it("keeps interleaved assignments on the explicitly referenced goal", () => {
  const newer = { ...goal, id: id(2), at: time(2) };
  const another = { ...child, id: id(4), taskId: "task-4", slug: "sales", parent: newer.id };
  const rows = [goal, newer, child, another];
  expect(events(rows, [task], roster, Infinity)).toEqual([
    assignment,
    { ...assignment, id: another.id, to: "sales", group: newer.id },
    report,
  ]);
});

it("excludes future, unrelated, unattached and cross-project assignments", () => {
  expect(events([goal, child], [task], roster, Date.parse(time(2)))).toEqual([]);
  for (const patch of [
    { action: "assign" },
    { action: "chat" },
    { action: "summary" },
    { parent: id(99) },
    { slug: "alien" },
    { projectId: "other" },
  ]) {
    expect(events([goal, { ...child, ...patch }], [task], roster, Infinity)).toEqual([]);
  }
});

it("requires a finished job and its completed board report before the return visit", () => {
  for (const tasks of [
    [],
    [{ ...task, status: "in_progress" }],
    [{ ...task, comments: [] }],
    [{ ...task, id: "different" }],
    [{ ...task, slug: "sales" }],
    [{ ...task, projectId: "elsewhere" }],
    [{ ...task, comments: [{ body: "  " }] }],
  ]) {
    expect(events([goal, child], tasks, roster, Infinity)).toEqual([assignment]);
  }
  for (const status of ["running", "queued", "blocked"]) {
    expect(events([goal, { ...child, status }], [task], roster, Infinity)).toEqual([assignment]);
  }
  expect(events([goal, child], [task], roster, Date.parse(time(3)))).toEqual([assignment]);
  expect(events([goal, child], [{ ...task, finished: time(6) }], roster, Date.parse(time(5)))).toEqual([
    assignment,
  ]);
  expect(events([goal, child], [task], roster, Infinity)).toEqual([assignment, report]);
});

it("reconstructs the read-only board in creation order without inventing jobs from prose", () => {
  const parent = {
    ...task,
    id: "task-1",
    slug: goal.slug,
    created: goal.at,
    description: "[Office goal " + goal.id + "]\nAssess the offer",
  };
  const other = { ...task, id: "task-4", description: "Customer notes about " + task.description };
  const tasks = Object.freeze([task, other, parent]);
  expect(events(undefined, tasks, roster, Infinity)).toEqual([assignment, report]);
  expect(events(undefined, [task, other], roster, Infinity)).toEqual([]);
  expect(events(undefined, [other, parent], roster, Infinity)).toEqual([]);
  expect(events(undefined, [{ ...task, status: "in_progress" }, parent], roster, Infinity)).toEqual([
    assignment,
  ]);
  expect(events([], tasks, roster, Infinity)).toEqual([]);
});
