// Each actor has its own skeleton. The immutable packed meshes and maps are
// shared across floors. Bind space is Y-up with the face pointing along +Z.
window.officePeople = function (T, invalidate) {
  const cast = window.OfficeCast;
  const assets = new Map();
  const V = (...args) => new T.Vector3(...args),
    Q = () => new T.Quaternion();
  const mix = T.MathUtils.lerp,
    pi = Math.PI;
  function decode(s, Type = Uint8Array) {
    if (Uint8Array.fromBase64) return new Type(Uint8Array.fromBase64(s).buffer);
    const raw = atob(s),
      bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return new Type(bytes.buffer);
  }
  function load(role) {
    if (assets.has(role)) return assets.get(role);
    const data = cast[role],
      parts = [];
    for (const [name, [url, p, u, b, w, idx, n]] of Object.entries(data.parts)) {
      const g = new T.BufferGeometry();
      g.setAttribute(
        "position",
        new T.BufferAttribute(
          Float32Array.from(decode(p, Int16Array), (v) => v / 2048),
          3,
        ),
      );
      g.setAttribute("normal", new T.BufferAttribute(decode(n, Int8Array), 3, true));
      g.setAttribute(
        "uv",
        new T.BufferAttribute(
          Float32Array.from(decode(u, Uint16Array), (v) => v / 32767),
          2,
        ),
      );
      g.setAttribute("skinIndex", new T.BufferAttribute(decode(b), 4));
      g.setAttribute("skinWeight", new T.BufferAttribute(decode(w), 4, true));
      g.setIndex(new T.BufferAttribute(decode(idx, Uint16Array), 1));
      const map = new T.TextureLoader().load(url, invalidate);
      map.colorSpace = T.SRGBColorSpace;
      map.anisotropy = 4;
      const hair = ["brows", "hair", "lashes"].includes(name);
      const skin = name === "skin";
      const colors = { tights: 0x42434b, eyes: 0xffffff, shoe: 0xbcbfc8 };
      const mat = new T.MeshPhongMaterial({
        map: name === "tights" ? null : map,
        color: colors[name] ?? (skin ? 0xffefed : 0xf7f6ff),
        specular: skin ? 0x261c19 : hair ? 0x1a1510 : 0x101216,
        shininess: skin ? 24 : hair ? 32 : 14,
        alphaTest: hair ? 0.33 : 0,
        side: hair || name === "outfit" || name === "eyes" ? T.DoubleSide : T.FrontSide,
      });
      const lower = window.OfficeDistance?.[role]?.[name];
      let distant = g;
      if (lower) {
        distant = new T.BufferGeometry();
        for (const [attr, buffer] of Object.entries(g.attributes)) distant.setAttribute(attr, buffer);
        distant.setIndex(new T.BufferAttribute(decode(lower, Uint16Array), 1));
      }
      parts.push({ g, mat, distant });
    }
    assets.set(role, parts);
    return parts;
  }
  const castRoles = Object.keys(cast);
  const roleFor = (slug, index) => (Object.hasOwn(cast, slug) ? slug : castRoles[index % 5]);
  function make(slug, index) {
    const role = roleFor(slug, index);
    const data = cast[role],
      person = new T.Group(),
      rig = new T.Group();
    const points = {},
      bones = {},
      names = Object.keys(data.p),
      parent = {};
    const scale = data.height / (data.p.head[1] + 1.54 - data.sole);
    for (const [i, n] of names.entries()) {
      const father = i < 5 ? [-1, 0, 1, 2, 3][i] : [1, i - 1, i - 1, 0, i - 1, i - 1, 3][(i - 5) % 7];
      const bone = (bones[n] = new T.Bone());
      const p = (points[n] = V(...data.p[n]));
      parent[n] = names[father];
      bone.position.copy(p);
      if (father < 0) rig.add(bone);
      else {
        bone.position.sub(points[parent[n]]);
        bones[parent[n]].add(bone);
      }
    }
    rig.updateMatrixWorld(true);
    const skeleton = new T.Skeleton(Object.values(bones));
    const meshes = [];
    for (const { g, mat, distant } of load(role)) {
      const m = new T.SkinnedMesh(g, mat);
      m.frustumCulled = false;
      m.castShadow = true;
      m.bind(skeleton, new T.Matrix4());
      rig.add(m);
      if (g !== distant) meshes.push({ m, g, distant });
    }
    person.add(rig);
    rig.scale.setScalar(scale);
    const footShade = new T.Group();
    person.add(footShade);
    const sm = new T.MeshBasicMaterial({
      transparent: true,
      map: shade,
      depthWrite: false,
    });
    const shadows = [-1, 1].map(() => {
      const m = new T.Mesh(floorGeo, sm);
      m.rotation.x = -pi / 2;
      footShade.add(m);
      return m;
    });
    const paper = new T.Group();
    person.add(paper);
    // A single folio opens during a project report.
    for (const [w, h, z, color] of [
      [0.322, 0.414, 0, 0x162537],
      [0.295, 0.389, 0.006, 0xe6edf4],
      [0.295, 0.389, -0.006, 0xe6edf4],
    ]) {
      const m = new T.Mesh(new T.BoxGeometry(w, h, 0.009), new T.MeshLambertMaterial({ color }));
      m.position.z = z;
      paper.add(m);
    }
    for (let i = 0; i < 8; i++) {
      const m = new T.Mesh(
        new T.BoxGeometry(i ? 0.206 : 0.134, i ? 0.005 : 0.023, 0.025),
        new T.MeshBasicMaterial({ color: i ? 0x8794a7 : 0x326baf }),
      );
      m.position.set(i ? 0 : -0.035, 0.139 - i * 0.033, 0);
      paper.add(m);
    }
    let low = false;
    function detail(projectedHeight) {
      // Hysteresis keeps meshes stable at the boundary in a moving camera.
      const next = projectedHeight < (low ? 184 : 148);
      if (low === next) return;
      low = next;
      for (const part of meshes) part.m.geometry = low ? part.distant : part.g;
    }
    const worldQ = {};
    for (const n of names) worldQ[n] = Q();
    // These rotations refer to the character's rest axes, so a planted foot
    // or wrist can keep its direction while its two parent bones flex.
    function orient(n, q) {
      worldQ[n].copy(q);
      bones[n].quaternion.copy(worldQ[parent[n]]).invert().multiply(q);
    }
    const limb = V(),
      direction = V(),
      rotation = Q(),
      palm = Q(),
      wristTurn = Q(),
      foot = new T.Euler(),
      hand = V();
    function aim(n, child, x, y, z) {
      const from = limb.subVectors(points[child], points[n]).normalize();
      orient(n, rotation.setFromUnitVectors(from, direction.set(x, y, z).normalize()));
    }
    function pose(p, t, active, focus, sign = 1) {
      person.position.set(p.x, 0, p.z);
      person.rotation.y = p.yaw;
      const sitting = p.seated,
        walk = Math.min(1, p.speed / 2.24),
        speak = p.speaking,
        listen = p.listening;
      const phase = (p.stride * pi) / 0.837,
        beat = Math.sin(phase),
        breath = Math.sin(t * 1.91 + index * 2.54);
      const gesture = Math.sin(t * 5.23 + index);
      const work = sitting * (1 - speak - listen),
        typing = work * (active ? 1 : 0.15);
      const pitch = 0.062 * work + 0.012 * breath + 0.07 * walk + 0.2 * Math.sin(sitting * pi);
      const twist = -0.103 * walk * beat + work * (focus ? 0 : -0.216 * sign) + speak * 0.075 * gesture;
      const sway = walk * 0.03 * Math.cos(phase);
      const hips = (data.p["upperleg01.L"][1] - data.sole) * scale;
      const ground = 0.02 + 0.06 * sitting;
      rig.position.set(
        sway,
        ground - data.sole * scale + (0.688 - hips) * sitting + walk * (0.016 + 0.03 * Math.cos(phase * 2)),
        0,
      );
      bones.spine03.rotation.set(pitch, twist, -sway * 1.65);
      worldQ.spine03.copy(bones.spine03.quaternion);
      const nod =
        listen * (0.084 * Math.sin(t * 6.2) + 0.11) + speak * (0.071 * gesture + 0.012) + p.document * 0.24;
      bones.neck01.rotation.set(0.02 + 0.032 * breath, 0, 0);
      bones.head.rotation.set(
        nod - pitch * 0.67 + work * (focus ? -0.08 : active ? 0.205 : 0.068),
        work * (focus ? 0 : -0.304 * sign) + 0.056 * Math.sin(t * 0.94 + index),
        0.025 * breath,
      );
      bones.jaw.rotation.x = speak * (0.08 + 0.071 * Math.sin(17 * t) + 0.02 * Math.sin(29 * t));
      for (const s of [-1, 1]) {
        const suffix = s === 1 ? ".L" : ".R";
        const hip = "upperleg01" + suffix,
          knee = "lowerleg01" + suffix,
          ankle = "foot" + suffix;
        const swing = s * beat,
          contact = -s * Math.cos(phase);
        const flex = 0.1 + walk * (0.14 + 0.49 * Math.max(0, contact));
        const angle = mix(
          0.043 + walk * (swing * 0.414 + 0.089 + 0.17 * Math.max(0, contact)),
          1.515,
          sitting,
        );
        const bend = mix(angle - flex, 0.058, sitting);
        aim(hip, knee, s * (0.045 + 0.104 * sitting), -Math.cos(angle), Math.sin(angle));
        aim(knee, ankle, 0.008 * s, -Math.cos(bend), Math.sin(bend));
        orient(
          ankle,
          rotation.setFromEuler(foot.set(walk * (0.4 * Math.max(0, contact) - 0.15 * swing), s * 0.03, 0)),
        );
        const shoulder = "upperarm01" + suffix,
          elbow = "lowerarm01" + suffix,
          wrist = "wrist" + suffix;
        const giving = (p.offering ? s === -1 : s === 1) ? p.document : 0;
        const emphasis = speak * (s === -1 ? 0.87 : 0.38) + 0.16 * listen;
        const lift = Math.max(emphasis, giving);
        const punch = typing * Math.sin(t * 13 + s * 1.8);
        const upper =
          mix(-0.11 - 0.34 * swing * walk, 0.42, sitting) +
          0.32 * lift +
          giving * 0.57 +
          0.073 * gesture * emphasis;
        const lower =
          mix(0.18 - 0.32 * swing * walk, 1.51 + 0.081 * punch, sitting) +
          lift * (1.31 - 0.93 * sitting + 0.19 * gesture) +
          giving * 0.32;
        aim(shoulder, elbow, s * (0.234 + 0.093 * lift), -Math.cos(upper), Math.sin(upper));
        aim(elbow, wrist, s * (0.06 - 0.375 * sitting - 0.247 * lift), -Math.cos(lower), Math.sin(lower));
        palm.copy(worldQ[elbow]);
        // Angle the palms down on the keyboard, inward during a conversation.
        wristTurn.setFromAxisAngle(
          direction.set(-s * 0.21, -Math.cos(lower), Math.sin(lower)).normalize(),
          s * (0.32 + 0.66 * work - 0.46 * lift),
        );
        orient(wrist, palm.premultiply(wristTurn));
        const shadeMesh = shadows[s === 1 ? 0 : 1];
        shadeMesh.position.set(
          0.16 * s,
          ground + 0.002,
          0.1 + sitting * 0.52 + (1 - sitting) * swing * walk * 0.383,
        );
        shadeMesh.scale.set(0.52, 0.84, 0.6);
      }
      footShade.visible = sitting < 0.999;
      sm.opacity = 0.61 * (1 - sitting);
      paper.visible = !!p.offering && p.document > 0.04;
      if (paper.visible) {
        bones["wrist.R"].updateWorldMatrix(true, false);
        person.worldToLocal(bones["wrist.R"].localToWorld(hand.set(-0.14, 0, 0.12)));
        paper.position.copy(hand);
        paper.position.x += 0.101;
        paper.position.z += 0.115;
        paper.position.y += 0.055;
        paper.rotation.set(-1.04 + 0.12 * gesture, 0.13, -0.14);
        paper.scale.setScalar(Math.min(1, p.document * 3));
      }
    }
    return {
      person,
      detail,
      pose,
      scale,
      height: data.height,
      dispose() {
        person.removeFromParent();
        skeleton.dispose();
        sm.dispose();
        paper.traverse((m) => {
          if (m.isMesh) {
            m.geometry.dispose();
            m.material.dispose();
          }
        });
      },
    };
  }
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d"),
    fill = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  fill.addColorStop(0, "#10162bde");
  fill.addColorStop(0.5, "#10162b7e");
  fill.addColorStop(1, "#10162b00");
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, 64, 64);
  const shade = new T.CanvasTexture(c);
  const floorGeo = new T.PlaneGeometry(1, 1);
  return { make, roleFor };
};
