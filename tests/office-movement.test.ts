import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import * as Three from "three";
import { expect, it } from "vitest";

// Exercise the browser script with real Three.js transforms, without a GPU.
const makeMovement = runInNewContext(readFileSync("office/movement.js", "utf8"), { window: {} });
const names = ["growth", "research", "sales", "product", "operations"];
const projects = ["pilot", "design", "delivery"];
function office() {
  const rooms = [...names, ...projects.map((id) => "project:" + id)].map((id, i) => {
    const frame = new Three.Group();
    const side = i % 2 ? 1 : -1;
    const z = 16.8 - (Math.floor(i / 2) + 0.5) * 8.4;
    frame.position.set(side * 2.5, 0, z);
    frame.rotation.y = (-side * Math.PI) / 2;
    return { id, name: id, kind: names.includes(id) ? "department" : "project", frame, side, z };
  });
  const desks = names.map((slug, i) => {
    const root = new Three.Group();
    const { frame, side } = rooms[i];
    root.scale.x = side;
    root.rotation.y = frame.rotation.y;
    root.position.copy(frame.localToWorld(new Three.Vector3(0, 0, -3.987)));
    return { slug, root };
  });
  const movement = makeMovement(Three);
  movement.reset(rooms, desks);
  return { movement, rooms, desks };
}
const job = { id: "one", from: "growth", to: "research", phase: "delegate", projectId: "pilot" };

it("deduplicates polls, ignores unavailable agents, and replays from a clean reset", () => {
  const { movement: m, rooms, desks } = office();
  expect(m.dispatch({ ...job, to: "missing" })).toBe(false);
  expect(m.dispatch({ ...job, to: job.from })).toBe(false);
  expect(m.dispatch({ ...job, phase: "approve" })).toBe(false);
  expect(m.busy()).toBe(false);
  expect(m.dispatch(job)).toBe(true);
  m.tick(5);
  const pos = { ...m.status(job.to) };
  expect(pos.traveling).toBe(true);
  expect(m.dispatch(job)).toBe(false);
  m.reset(rooms, desks);
  expect(m.status(job.to)).toMatchObject({ phase: "At desk", stride: 0, peer: null });
  expect(m.dispatch(job)).toBe(true);
  for (let i = 0; i < 300; i++) m.tick(1 / 60);
  expect(m.status(job.to).x).toBeCloseTo(pos.x, 5);
  expect(m.status(job.to).z).toBeCloseTo(pos.z, 5);
  expect(m.status(job.to).stride).toBeCloseTo(pos.stride, 5);
  m.tick(80);
  expect(m.dispatch(job)).toBe(false);
  expect(m.busy()).toBe(false);
});

it("stages a two-guest briefing and waits to deliver the report until it ends", () => {
  const { movement: m } = office();
  m.dispatch(job);
  m.dispatch({ ...job, id: "two", to: "product" });
  m.dispatch({ ...job, phase: "report" });
  const phases = new Set<string>();
  let minSpace = Infinity;
  for (let i = 0; i < 2000 && m.busy(); i++) {
    m.tick(0.05);
    const a = m.status("research"),
      b = m.status("product");
    minSpace = Math.min(minSpace, Math.hypot(a.x - b.x, a.z - b.z));
    if (
      a.phase === "Briefing" &&
      b.phase === "Briefing" &&
      a.room === "growth" &&
      b.room === "growth" &&
      a.eventId === "one" &&
      b.eventId === "two"
    )
      phases.add("briefing");
    if (a.phase === "Reviewing report" && b.seated === 1) phases.add("report");
  }
  expect([...phases]).toEqual(["briefing", "report"]);
  expect(minSpace).toBeGreaterThan(1);
  expect(m.busy()).toBe(false);
});

it.each(projects)(
  "uses doorways and clear aisles to meet in %s and returns to the original seats",
  (projectId) => {
    const { movement: m, rooms } = office();
    let minSpace = Infinity,
      minDesk = Infinity,
      minCabinet = Infinity,
      minDoor = Infinity,
      maxStep = 0;
    for (const to of names.slice(1)) {
      m.dispatch({ ...job, projectId, to, phase: "report" });
      const actors = [m.status(job.from), m.status(to)];
      const seats = actors.map(({ x, z }) => ({ x, z }));
      let handoff = false,
        together = 0;
      for (let i = 0; i < 1500 && m.busy(); i++) {
        const before = actors.map(({ x, z }) => ({ x, z }));
        m.tick(0.05);
        const [a, b] = actors;
        const distance = Math.hypot(a.x - b.x, a.z - b.z);
        minSpace = Math.min(minSpace, distance);
        for (const [j, p] of actors.entries()) {
          maxStep = Math.max(maxStep, Math.hypot(p.x - before[j].x, p.z - before[j].z));
          if (p.seated > 0 || Math.abs(p.x) < 2) continue;
          const room = rooms.find((r) => r.side === Math.sign(p.x) && Math.abs(r.z - p.z) < 4.2)!;
          const x = (p.z - room.z) * room.side,
            z = 2.5 - Math.abs(p.x);
          // Distances to the physical edges of the glass, seat-side furniture and desk.
          const edge = (left: number, back: number, w: number, d: number) =>
            Math.hypot(Math.max(0, Math.abs(x - left) - w / 2), Math.max(0, Math.abs(z - back) - d / 2));
          if (Math.abs(z) < 0.35) minDoor = Math.min(minDoor, 1.38 - Math.abs(x));
          minCabinet = Math.min(minCabinet, edge(-3.52, -2.86, 1.18, 3.3), edge(3.55, -3.09, 1, 3.42));
          if (room.kind === "department") minDesk = Math.min(minDesk, edge(0, -3.479, 3.36, 1.37));
        }
        if (a.room === "project:" + projectId && b.room === a.room && a.phase === "Reviewing report") {
          together += 0.05;
          const facing = (p: typeof a, q: typeof b) =>
            Math.sin(p.yaw) * (q.x - p.x) + Math.cos(p.yaw) * (q.z - p.z);
          if (
            b.offering &&
            b.document > 0.9 &&
            a.document > 0.9 &&
            b.speaking > 0.6 &&
            a.listening > 0.6 &&
            facing(a, b) > 0.99 * distance &&
            facing(b, a) > 0.99 * distance
          )
            handoff = true;
        }
      }
      expect(handoff).toBe(true);
      expect(together).toBeGreaterThan(6);
      expect(m.busy()).toBe(false);
      for (const [j, p] of actors.entries())
        expect(p).toMatchObject({ ...seats[j], speed: 0, seated: 1, peer: null });
    }
    expect(maxStep).toBeLessThan(0.12);
    expect(minSpace).toBeGreaterThan(1);
    expect(minDesk).toBeGreaterThan(0.45);
    expect(minCabinet).toBeGreaterThan(0.45);
    expect(minDoor).toBeGreaterThan(0.45);
  },
);

it("uses the manager's desk when the project room is on another wing", () => {
  const { movement: m } = office();
  m.dispatch({ ...job, projectId: "other", phase: "report" });
  m.tick(10);
  expect(m.status("growth")).toMatchObject({ room: "growth", seated: 1, peer: "research" });
  expect(m.status("research")).toMatchObject({ room: "growth", seated: 0, phase: "Reviewing report" });
  m.tick(60);
  expect(m.busy()).toBe(false);
});

it("keeps separate goals in separate briefings even when both arrive in one poll", () => {
  const { movement } = office();
  movement.dispatch({ ...job, group: "plan-a" });
  movement.dispatch({ ...job, group: "plan-b", id: "two", to: "product" });
  movement.tick(5);
  expect(movement.status("research").peer).toBe("growth");
  expect(movement.status("product").peer).toBe(null);
  movement.tick(movement.current().total - 5 + 1);
  expect(movement.status("product").peer).toBe("growth");
});

it.each([16 / 9, 390 / 844])("completes all seven shots with a three-person plan at aspect %s", (aspect) => {
  const { movement, rooms } = office();
  const direct = runInNewContext(readFileSync("office/handoff.js", "utf8"), { window: {} });
  const team = [job, { ...job, id: "two", to: "sales" }, { ...job, id: "three", to: "product" }];
  const visitor = { ...team[2], phase: "report" };
  const tour = direct(Three, rooms, movement, [...team, visitor], aspect);
  const chapters = new Set<string>();
  let finished = false,
    document = false,
    briefed = false;
  for (let i = 0; i < 1800; i++) {
    const frame = tour.step(1 / 20);
    if (!frame) {
      finished = true;
      break;
    }
    chapters.add(frame.title.slice(0, 2));
    if (![...frame.position.toArray(), ...frame.aim.toArray(), frame.fov].every(Number.isFinite))
      throw Error("Invalid camera transform");
    const product = movement.status("product");
    briefed ||= product.phase === "Briefing";
    document ||= product.offering && product.document > 0.8;
  }
  expect([...chapters]).toEqual(["01", "02", "03", "04", "05", "06", "07"]);
  expect({ finished, document, briefed }).toEqual({ finished: true, document: true, briefed: true });
});
