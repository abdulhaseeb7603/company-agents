// The board drives each encounter. A walk never completes, approves or creates a job.
window.officeMovement = function (T) {
  const cast = new Map(),
    received = new Set(),
    queue = [];
  const pace = 2.24,
    easeTime = 0.44,
    standTime = 1.15;
  let rooms = [],
    meeting;
  const clamp = (x) => Math.max(0, Math.min(x, 1));
  const ease = (v) => {
    const t = clamp(v);
    return t * t * (3 - 2 * t);
  };
  const envelope = (t, a, b, width = 0.24) => ease((t - a) / width) * ease((b - t) / width);
  const mix = (a, b, t) => a + (b - a) * t;
  const angle = (a, b) => Math.atan2(b.x - a.x, b.z - a.z);
  const delta = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
  const space = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const between = (a, b, t) => ({ x: mix(a.x, b.x, t), z: mix(a.z, b.z, t) });
  const point = (frame, x, z) => frame.localToWorld(new T.Vector3(x, 0, z));
  function seated(home, seat, stride = 0) {
    return {
      x: seat.x,
      z: seat.z,
      yaw: home.frame.rotation.y,
      speed: 0,
      stride,
      seated: 1,
      speaking: 0,
      listening: 0,
      peer: null,
      phase: "At desk",
      room: home.id,
      traveling: false,
      document: 0,
      offering: false,
      eventId: null,
    };
  }
  function reset(nextRooms, desks) {
    rooms = nextRooms;
    meeting = undefined;
    cast.clear();
    queue.length = 0;
    received.clear();
    for (const d of desks) {
      const home = rooms.find((r) => r.id === d.slug);
      if (!home) continue;
      const seat = point(d.root, 0.16, -0.425);
      cast.set(d.slug, { home, seat, pose: seated(home, seat) });
    }
  }

  // Blend waypoint corners with short, tangent-continuous curves. Measure arc
  // length once so motion and footfalls are independent of animation frame rate.
  function path(points) {
    const nodes = [{ x: points[0].x, z: points[0].z, d: 0 }];
    function push(p) {
      const prev = nodes.at(-1),
        length = space(prev, p);
      if (length > 0.00001) nodes.push({ x: p.x, z: p.z, d: prev.d + length });
    }
    for (let i = 1; i < points.length - 1; i++) {
      const a = points[i - 1],
        b = points[i],
        c = points[i + 1];
      const ab = space(a, b),
        bc = space(b, c);
      if (Math.min(ab, bc) < 0.00001) continue;
      const r = Math.min(b.bend ?? 0.85, ab * 0.46, bc * 0.46);
      const p = between(b, a, r / ab),
        q = between(b, c, r / bc);
      push(p);
      for (let j = 1; j <= 10; j++) {
        const t = j / 10;
        push(between(between(p, b, t), between(b, q, t), t));
      }
    }
    push(points.at(-1));
    const length = nodes.at(-1).d;
    function at(d) {
      if (d <= 0) return nodes[0];
      if (d >= length) return nodes.at(-1);
      let i = 0,
        j = nodes.length - 1;
      while (j > i + 1) {
        const k = (i + j) >> 1;
        if (nodes[k].d <= d) i = k;
        else j = k;
      }
      return between(nodes[i], nodes[j], (d - nodes[i].d) / (nodes[j].d - nodes[i].d));
    }
    const duration = length / pace + easeTime;
    const ramp = (t) => (0.5 * pace * t * t) / easeTime;
    function distance(t) {
      if (t <= 0) return 0;
      if (t >= duration) return length;
      if (t < easeTime) return ramp(t);
      if (t > duration - easeTime) return length - ramp(duration - t);
      return (t - easeTime / 2) * pace;
    }
    return { length, at, duration, distance };
  }

  // Room-local corridors: behind the table, between table and cabinet, then
  // through the center of the doorway. The destination has two visitor lanes.
  function route(actor, room, lane) {
    const { home, seat } = actor;
    const local = (r, x, z, bend) => Object.assign(point(r.frame, x, z), { bend });
    const table = home.frame.worldToLocal(seat.clone());
    const work = (x, z, bend) => local(home, x, z, bend);
    const side = table.x < 0 ? -1 : 1;
    const door = work(0, 0),
      endDoor = local(room, lane * 0.63, 0);
    const corridorLane = home.side * 0.88;
    const points = [
      work(table.x, table.z - 0.27),
      work(side * 2.29, table.z - 0.27, 0.71),
      work(side * 2.29, -1.94, 0.94),
      work(0, -0.84, 0.65),
      door,
    ];
    if (Math.abs(home.z - room.z) > 1) {
      points.push({ x: corridorLane, z: door.z, bend: 1.35 }, { x: corridorLane, z: endDoor.z, bend: 1.35 });
    }
    points.push(endDoor, local(room, lane * 0.66, -0.82));
    if (room.kind === "project") points.push(local(room, lane * 0.73, -3.72));
    else points.push(local(room, lane * 1.02, -1.93));
    return { actor, path: path(points), start: 0 };
  }

  // With five agents a room reservation and two timed lanes are sufficient.
  // Reserve simultaneous doorway crossings at most once per encounter. Reuse
  // the same trajectories in reverse for the return to avoid head-on traffic.
  function schedule(routes) {
    const longest = Math.max(...routes.map((r) => r.path.duration));
    for (const r of routes) r.start = longest - r.path.duration;
    if (routes.length > 1) {
      const [a, b] = routes;
      const location = (route, t) => route.path.at(route.path.distance(t - route.start));
      const blocked = () => {
        for (let t = 0; t < longest; t += 0.07) if (space(location(a, t), location(b, t)) < 1.08) return true;
        return false;
      };
      while (b.start < longest && blocked()) b.start += 0.34;
    }
    return standTime + Math.max(...routes.map((r) => r.start + r.path.duration)) + 0.51;
  }

  function dispatch(e) {
    if (
      !e?.id ||
      !["delegate", "report"].includes(e.phase) ||
      e.from === e.to ||
      !cast.has(e.from) ||
      !cast.has(e.to)
    )
      return false;
    const key = JSON.stringify([e.id, e.phase, e.from, e.to]);
    if (received.has(key)) return false;
    received.add(key);
    if (received.size > 1024) received.delete(received.values().next().value);
    queue.push({
      id: e.id,
      group: e.group,
      phase: e.phase,
      projectId: e.projectId,
      from: e.from,
      to: e.to,
    });
    return true;
  }
  function begin() {
    const event = queue.shift();
    const manager = cast.get(event.from);
    const guests = [cast.get(event.to)];
    const eventIds = [event.id, event.id];
    const report = event.phase === "report";
    const next = queue[0];
    if (
      !report &&
      next?.from === event.from &&
      next.group === event.group &&
      next.projectId === event.projectId &&
      next.phase === "delegate" &&
      next.to !== event.to
    ) {
      eventIds.push(next.id);
      guests.push(cast.get(queue.shift().to));
    }
    const project = report && rooms.find((r) => r.id === "project:" + event.projectId);
    const room = project || manager.home;
    const actors = [manager, ...guests];
    const visitors = project ? actors : guests;
    const routes = visitors.map((actor, i) => route(actor, room, i === 0 ? -1 : 1));
    const travel = schedule(routes);
    const discuss = report ? 6.6 : 4.6;
    for (const [index, a] of actors.entries()) {
      a.pose.eventId = eventIds[index];
      a.pose.peer = (a === manager ? guests[0] : manager).home.id;
    }
    return {
      actors,
      routes,
      room,
      report,
      manager,
      guests,
      travel,
      discuss,
      elapsed: 0,
      total: travel * 2 + discuss,
    };
  }

  function face(p, yaw, dt) {
    const change = delta(p.yaw, yaw);
    p.yaw += Math.sign(change) * Math.min(Math.abs(change), dt * 4.9);
  }
  function travel(r, scene, elapsed, returning, dt) {
    const { actor, path, start } = r;
    const p = actor.pose;
    const t = elapsed - start - standTime;
    const d = path.distance(t);
    const standing = ease((t + standTime) / 0.84);
    const target = between(actor.seat, path.at(d), standing);
    p.x = target.x;
    p.z = target.z;
    p.seated = 1 - standing;
    p.speed = pace * clamp(Math.min(t, path.duration - t) / easeTime);
    p.traveling = p.speed > 0;
    p.stride = (r.initialStride ??= p.stride) + (returning ? path.length * 2 - d : d);
    const offset = returning ? -1 : 1;
    const heading = angle(path.at(d - 0.16 * offset), path.at(d + 0.4 * offset));
    const homeYaw = actor.home.frame.rotation.y;
    const aligned = homeYaw + delta(homeYaw, heading) * ease((t + 0.48) / 0.5);
    if (t < path.duration || (returning && t < path.duration + 0.5)) face(p, aligned, dt);
    // Each route visits exactly two rooms. Outside the hall the closer
    // threshold identifies the room, including rooms across from each other.
    const homeDoor = actor.home.frame.position,
      destination = scene.room.frame.position;
    p.room =
      Math.abs(p.x) <= Math.abs(homeDoor.x)
        ? "hall"
        : space(p, homeDoor) < space(p, destination)
          ? actor.home.id
          : scene.room.id;
    p.phase =
      t < -standTime
        ? "At desk"
        : t < 0
          ? returning
            ? "Sitting down"
            : "Standing up"
          : p.traveling
            ? returning
              ? "Returning to desk"
              : "Walking to " + scene.room.name
            : "Waiting for " + cast.get(p.peer).home.name;
  }

  function step(scene, dt) {
    const { actors, routes, manager, guests, elapsed, total, discuss, report } = scene;
    const conversation = elapsed - scene.travel;
    const returning = conversation > discuss;
    const clock = returning ? total - elapsed : elapsed;
    for (const actor of actors) {
      const p = actor.pose;
      p.speaking = p.listening = p.document = 0;
      p.offering = false;
      if (actor === manager && scene.room === manager.home) p.phase = "At desk";
    }
    for (const r of routes) travel(r, scene, clock, returning, dt);
    const person = guests.length === 2 && conversation > discuss * 0.51 ? guests[1] : guests[0];
    manager.pose.peer = person.home.id;
    const first = report ? person : manager;
    const second = report ? manager : person;
    const active = envelope(conversation, 0, discuss);
    const answering =
      guests.length === 2
        ? envelope(conversation, 1.1, 2.24) + envelope(conversation, 2.62, 3.7)
        : envelope(conversation, discuss * 0.41, discuss * 0.77);
    for (const actor of actors) {
      const p = actor.pose;
      const peer = cast.get(p.peer).pose;
      const route = routes.find((r) => r.actor === actor);
      const near = route
        ? clock >= route.start + standTime + route.path.duration
        : clock > scene.travel - 1.8;
      if (near && (!returning || !route || clock >= route.start + standTime + route.path.duration + 0.5))
        face(p, angle(p, peer), dt);
      else if (!route) face(p, actor.home.frame.rotation.y, dt);
      if (conversation < 0 || returning) continue;
      p.phase = report ? "Reviewing report" : "Briefing";
      p.speaking = active * (actor === first ? 1 - answering : actor === second ? answering : 0);
      p.listening = active - p.speaking;
      if (report && scene.room !== manager.home) {
        p.offering = actor === first;
        p.document = envelope(conversation, p.offering ? 0.87 : 1.54, p.offering ? 3.52 : 5.41, 0.8);
      }
    }
  }
  function tick(seconds) {
    if (!(seconds > 0) || !Number.isFinite(seconds)) return;
    while (seconds > 0 && (meeting || queue.length)) {
      meeting ??= begin();
      const dt = Math.min(seconds, meeting.total - meeting.elapsed, 0.05);
      meeting.elapsed += dt;
      seconds -= dt;
      step(meeting, dt);
      if (meeting.elapsed >= meeting.total - 1e-7) {
        for (const a of meeting.actors) Object.assign(a.pose, seated(a.home, a.seat, a.pose.stride));
        meeting = undefined;
      }
    }
  }
  return {
    reset,
    dispatch,
    tick,
    status: (slug) => cast.get(slug)?.pose,
    current: () => meeting,
    busy: () => !!meeting || queue.length > 0,
  };
};
