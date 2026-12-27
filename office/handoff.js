// Consume only real delegation edges. Replaying an edge never writes to a board.
window.officeHandoffs = function (jobs, tasks, roster, clock) {
  const index = new Map(tasks.map((t) => [t.id, t]));
  const managers = new Map(roster.map((a) => [a.slug, a.manager]));
  const plans = new Map(),
    goals = new Map();
  const assignments = [],
    reports = [];
  // Ordinary read-only windows only receive the board projection.
  const rows =
    jobs ||
    tasks
      .flatMap((t) => {
        const tag = /^\[Office (delegate|goal) ([a-f0-9-]{36})\]\n/.exec(t.description);
        return tag
          ? [
              {
                slug: t.slug,
                taskId: t.id,
                id: tag[2],
                action: tag[1],
                at: t.created,
                projectId: t.projectId,
                status: t.status,
              },
            ]
          : [];
      })
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const j of rows) {
    if (Date.parse(j.at) > clock) continue;
    const k = j.projectId + "|";
    if (j.action === "goal") {
      plans.set(k + j.slug, j);
      goals.set(j.id, j);
    }
    if (j.action !== "delegate") continue;
    const from = managers.get(j.slug),
      plan = j.parent ? goals.get(j.parent) : plans.get(k + from);
    if (!plan || !from || plan.slug !== from || plan.projectId !== j.projectId) continue;
    const e = {
      id: j.id,
      group: plan.id,
      from,
      to: j.slug,
      projectId: j.projectId,
    };
    assignments.push({ ...e, phase: "delegate" });
    const t = index.get(j.taskId);
    if (
      t?.status === "done" &&
      j.status === "done" &&
      t.slug === j.slug &&
      t.projectId === j.projectId &&
      (!t.finished || Date.parse(t.finished) <= clock) &&
      t.comments?.some((c) => c.body?.trim() && (!c.at || Date.parse(c.at) <= clock))
    )
      reports.push({ ...e, phase: "report" });
  }
  return [...assignments, ...reports];
};

// A user-initiated, camera-guided reconstruction of one plan and one report.
// Cuts skip the return to the desk between the two events. The same paths,
// room transforms, interaction poses and agents run during normal live use.
window.officeDirector = function (T, rooms, motion, events, aspect) {
  const room = (id) => rooms.find((r) => r.id === id);
  const result = events.findLast((e) => e.phase === "report" && room("project:" + e.projectId));
  if (!result) return { step: () => null };
  const team = events.filter((e) => e.phase === "delegate" && e.group === result.group);
  // Always show the report author, including on a three-assignment plan.
  const start = Math.max(0, team.findIndex((e) => e.id === result.id) - 1);
  const subset = team.slice(start, start + 2);
  const boss = room(result.from),
    project = room("project:" + result.projectId),
    guest = room(result.to);
  const V = (...args) => new T.Vector3(...args);
  const local = (r, ...args) => r.frame.localToWorld(V(...args));
  const smooth = (v) => {
    const x = Math.min(1, Math.max(0, v));
    return x * x * (3 - 2 * x);
  };
  let time = 0,
    mode = 0,
    prev,
    shot;
  const take = (name, position, aim, title, line, fov = 61) => {
    const step = shot === name ? Math.min(0.15, position.distanceTo(prev) * 0.72) : 0;
    shot = name;
    prev = position;
    position = position.clone();
    position.y += 0.012 * Math.sin(time * 9) * Math.min(1, step * 20);
    return {
      position,
      aim,
      title,
      line,
      step,
      fov: Math.max(fov, Math.min(105, (2 * Math.atan(0.67 / aspect) * 180) / Math.PI)),
    };
  };
  const seat = (r, x, y, z) => local(r, x * r.side, y, z);
  const update = (dt) => {
    time += dt;
    const planName = boss.name + "  /  " + project.name;
    if (time < 3.65) {
      const t = time / 3.65;
      const pos = V(-boss.side * 1.32, 1.87, boss.z + Math.min(3.34, 3.34 * (1 - smooth(t * 1.36))));
      pos.x += boss.side * 5.58 * smooth((t - 0.3) / 0.75);
      const aim = V(
        boss.side * (3 + 3.96 * smooth(t)),
        2.15 - 0.48 * t,
        boss.z - 3.8 * (1 - smooth(t * 1.54)),
      );
      return take("walk", pos, aim, "01   /   Manager’s office", planName, 68);
    }
    if (time < 6.5) {
      const v = time - 3.65;
      return take(
        "desk",
        seat(boss, 0.88 - 0.13 * v, 1.79, -2.01),
        seat(boss, 0.07, 1.605, -4.25),
        "02   /   Goal received",
        boss.name + " prepares the assignments",
        48,
      );
    }
    if (mode === 0) {
      for (const e of subset) motion.dispatch(e);
      mode = 1;
    }
    motion.tick(dt);
    let scene = motion.current();
    if (!scene) return null;
    if (mode === 1 && scene.elapsed > scene.travel + scene.discuss + 0.55) {
      motion.tick(120);
      motion.dispatch(result);
      motion.tick(0.01);
      mode = 2;
      scene = motion.current();
    }
    const { elapsed: t, travel, discuss } = scene;
    const clock = t - travel;
    const chief = motion.status(boss.id),
      specialist = motion.status(guest.id);
    const subject = scene.routes.reduce((a, b) => (a.start < b.start ? a : b)).actor;
    const focus = subject.pose;
    const home = subject.home;
    const aimAt = (p, y = 1.42) => V(p.x, y, p.z);
    if (mode === 1) {
      if (t < 3.82)
        return take(
          "rise",
          seat(home, 1.02 - 0.32 * t, 1.79, -0.36),
          aimAt(focus, 1.37),
          "03   /   Delegation",
          home.name + " heads to the briefing",
          57,
        );
      if (t < 5.55 && clock < -2.57)
        return take(
          "exit",
          V(-home.side * 1.58, 1.74, home.z + (Math.sign(boss.z - home.z) || 1) * 2.08),
          aimAt(focus, 1.32),
          "03   /   Delegation",
          home.name + " leaves the office",
          55,
        );
      if (clock < -2.57) {
        const pos = V(-home.side * 1.37, 1.77, boss.z + 2.68 - 0.14 * (t - 5));
        return take("lane", pos, aimAt(focus, 1.27), "03   /   Delegation", "En route to " + boss.name, 56);
      }
      if (clock < 0.65)
        return take(
          "arrive",
          seat(boss, -2.91, 1.73, -3.09),
          local(boss, 0, 1.31, -1.16),
          "04   /   Team briefing",
          subset.map((e) => room(e.to).name).join("  +  "),
          66,
        );
      return take(
        "brief",
        local(boss, 0.42 - 0.15 * clock, 1.94, -0.37 - 0.115 * clock),
        local(boss, 0, 1.53, -3.1),
        "04   /   Team briefing",
        boss.name + " briefs " + (subset.length === 1 ? room(subset[0].to).name : "the specialists"),
        63,
      );
    }
    // Follow the lead out, then turn around to see the report arrive.
    if (t < 3.84)
      return take(
        "lead",
        seat(boss, 1.43 - 0.55 * t, 1.83, -0.21),
        aimAt(chief, 1.39),
        "05   /   Report ready",
        boss.name + " leaves for " + project.name,
        64,
      );
    if (t < 5.57 && clock < -3.85)
      return take(
        "depart",
        V(-boss.side * 1.52, 1.8, boss.z + (Math.sign(project.z - boss.z) || -1) * 2.28),
        aimAt(chief, 1.29),
        "05   /   Report ready",
        boss.name + " enters the corridor",
        56,
      );
    if (clock < -3.85) {
      const sign = Math.sign(project.z - boss.z) || -1;
      const pos = V(0.42 * boss.side, 1.85, Math.max(-Math.abs(project.z) - 4, chief.z + sign * 4.48));
      pos.x -= boss.side * 0.35;
      return take(
        "reverse",
        pos,
        aimAt(chief, 1.32),
        "05   /   Report ready",
        "Walking to " + project.name,
        54,
      );
    }
    if (clock < -1.14)
      return take(
        "enter",
        local(project, -1.55 + 0.1 * clock, 1.74, -5.28),
        V((chief.x + specialist.x) * 0.5, 1.28, (chief.z + specialist.z) * 0.5),
        "06   /   Project room",
        guest.name + " joins " + boss.name,
        60,
      );
    if (clock > discuss + 0.25) return null;
    const t2 = smooth((clock + 0.6) / 6.4);
    return take(
      "report",
      local(project, -0.59 + 1.24 * t2, 1.78, -0.42 - 0.97 * t2),
      local(project, 0, 1.54, -3.75),
      "07   /   " + project.name,
      guest.name + " reviews the report with " + boss.name,
      50,
    );
  };
  return { step: update };
};
