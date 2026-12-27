// A cutaway and a walkable room share the same world, desks and interaction targets.
window.makeStudio = function (container, onInspect, onMode, onAim) {
  const T = window.THREE;
  const canvas = document.createElement("canvas");
  const options = { antialias: true, alpha: true, powerPreference: "low-power" };
  const context = canvas.getContext("webgl2", options) || canvas.getContext("webgl", options);
  if (!context) throw Error("WebGL is unavailable.");
  const renderer = new T.WebGLRenderer({ ...options, canvas, context });
  canvas.setAttribute("aria-label", "3D studio. Drag to look around and select a desk.");
  container.prepend(canvas);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.8));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const scene = new T.Scene(),
    iso = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 130);
  const eye = new T.PerspectiveCamera(68, 1, 0.045, 100);
  const world = new T.Group();
  scene.add(world);
  const clock = new T.Clock();
  const pi = Math.PI,
    clamp = T.MathUtils.clamp;
  const keyLight = new T.DirectionalLight(0xffedd2, 2.17);
  keyLight.position.set(3.5, 10, 5.5);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  Object.assign(keyLight.shadow.camera, { left: -10, right: 10, bottom: -10, top: 10, near: 0.1, far: 33 });
  keyLight.shadow.normalBias = 0.018;
  keyLight.shadow.bias = -0.00016;
  const rim = new T.DirectionalLight(0x99bfff, 1.65);
  rim.position.set(-3, 6, -7);
  scene.add(keyLight, rim, new T.HemisphereLight(0xfff5ff, 0xb7b9ef, 1.58));
  const ink = 0x27354d,
    navy = 0x17243a,
    steel = 0x56637e,
    white = 0xfff9ea,
    wood = 0xd89456;
  const boxGeo = new T.BoxGeometry(1, 1, 1),
    planeGeo = new T.PlaneGeometry(1, 1);
  const ballGeo = new T.SphereGeometry(0.5, 16, 12),
    cylinder = new T.CylinderGeometry(0.5, 0.5, 1, 20);
  const mats = new Map(),
    rounds = new Map();
  let desks = [],
    labels = [],
    selected,
    signature,
    walking = false,
    w = 1,
    h = 1,
    focus,
    lastAim,
    dirty = true;
  let yaw = 0.505,
    pitch = 0.55,
    zoom = 1,
    heading = 0,
    tilt = -0.055,
    keys = new Set(),
    pointer;
  const aim = new T.Vector3(),
    hits = [],
    ray = new T.Raycaster();
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const mat = (color, flat = false) => {
    if (color.isMaterial) return color;
    const key = color + ":" + flat;
    if (!mats.has(key))
      mats.set(key, flat ? new T.MeshBasicMaterial({ color }) : new T.MeshLambertMaterial({ color }));
    return mats.get(key);
  };
  function group(parent, x = 0, y = 0, z = 0) {
    const g = new T.Group();
    parent.add(g);
    g.position.set(x, y, z);
    return g;
  }
  function solid(p, geo, color, x, y, z, a, b, c) {
    const m = new T.Mesh(geo, mat(color));
    m.position.set(x, y, z);
    m.scale.set(a, b, c);
    m.castShadow = m.receiveShadow = !m.material.isMeshBasicMaterial;
    p.add(m);
    return m;
  }
  const box = (p, x, y, z, a, b, c, col) => solid(p, boxGeo, col, x, y, z, a, b, c);
  const ball = (p, x, y, z, a, b, c, col) => solid(p, ballGeo, col, x, y, z, a, b, c);
  const tube = (p, x, y, z, d, height, col) => solid(p, cylinder, col, x, y, z, d, height, d);
  // Move the vertices of a subdivided box onto the rounded edges of an inner box.
  function rounded(p, x, y, z, a, b, c, r, col) {
    const key = [a, b, c, r].join(",");
    if (!rounds.has(key)) {
      const geom = new T.BoxGeometry(1, 1, 1, 5, 5, 5);
      const pos = geom.attributes.position,
        nor = geom.attributes.normal;
      const v = new T.Vector3(),
        min = new T.Vector3(-a / 2 + r, -b / 2 + r, -c / 2 + r),
        max = min.clone().negate();
      for (let i = 0; i < pos.count; i++) {
        const u = v.fromBufferAttribute(pos, i).multiplyScalar(2);
        const base = new T.Vector3(Math.sign(u.x) * max.x, Math.sign(u.y) * max.y, Math.sign(u.z) * max.z);
        u.normalize();
        nor.setXYZ(i, u.x, u.y, u.z);
        base.addScaledVector(u, r);
        pos.setXYZ(i, base.x, base.y, base.z);
      }
      rounds.set(key, geom);
    }
    return solid(p, rounds.get(key), col, x, y, z, 1, 1, 1);
  }
  function texture(width, height, draw) {
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    draw(c.getContext("2d"), width, height);
    const t = new T.CanvasTexture(c);
    t.colorSpace = T.SRGBColorSpace;
    t.anisotropy = 4;
    return new T.MeshBasicMaterial({ map: t });
  }
  function panel(p, x, y, z, a, b, material) {
    return solid(p, planeGeo, material, x, y, z, a, b, 1);
  }
  const soft = texture(80, 80, (ctx) => {
    const fill = ctx.createRadialGradient(40, 40, 3, 40, 40, 40);
    fill.addColorStop(0, "#21173788");
    fill.addColorStop(0.58, "#19153544");
    fill.addColorStop(1, "#15153100");
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, 80, 80);
  });
  soft.transparent = true;
  soft.depthWrite = false;
  function shadow(parent, x, y, z, a, b) {
    panel(parent, x, y, z, a, b, soft).rotation.x = -pi / 2;
  }
  const board = texture(1440, 360, (ctx, w, h) => {
    ctx.fillStyle = "#1e2e49";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#ffcc67";
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.roundRect(103 + i * 66, 174 - i * 42, 49, 103 + i * 42, 10);
      ctx.fill();
    }
    ctx.fillStyle = "#f5f8ff";
    ctx.font = "bold 151px Arial, sans-serif";
    ctx.fillText("Smoothway", 360, 231);
  });
  // A skyline painted directly onto the window panes, so the city never occludes a desk.
  const city = (seed, sunset) =>
    texture(1280, 600, (c, w, h) => {
      const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const sky = c.createLinearGradient(0, 0, 0, h);
      ["#5357bd", "#9c89e6", "#f3abcd", "#ffcf91", "#e7888c"].forEach((v, i) => sky.addColorStop(i / 4, v));
      c.fillStyle = sky;
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#fff3c6";
      if (sunset) {
        c.beginPath();
        c.arc(857, 212, 73, 0, pi * 2);
        c.fill();
      }
      for (let i = 0; i < 75; i++) c.fillRect(rand() * w, rand() * 160, 2.4, 2.4);
      for (let j = 0; j < 3; j++) {
        for (let x = -15; x < w;) {
          const a = Math.floor(32 + rand() * 95),
            y = Math.floor(171 + j * 89 + rand() * 206);
          c.fillStyle = ["#957dc6", "#5c599f", "#35457d"][j];
          c.fillRect(x, y, a, h - y);
          if (rand() < 0.5) c.fillRect(x + a * 0.5, y - 42, 3, 42);
          for (let i = x + 9; i < x + a - 9; i += 16)
            for (let k = y + 12; k < h; k += 22) {
              c.fillStyle = rand() > 0.7 ? "#ffd9a6" : "#d9c6ff55";
              c.fillRect(i, k, 7, 10);
            }
          x += a + Math.floor(rand() * 15);
        }
      }
    });
  function windowWall(p, x, width) {
    box(p, x, 2.23, 0.075, width + 0.2, 2.88, 0.12, navy);
    panel(p, x, 2.23, 0.146, width, 2.66, city(76 + Math.round(6 * x), x > 3));
    for (let i = -1; i <= 1; i++) box(p, x + (i * width) / 4, 2.23, 0.2, 0.074, 2.73, 0.085, ink);
    box(p, x, 1.58, 0.19, width, 0.054, 0.08, ink);
    box(p, x, 0.795, 0.2, width + 0.34, 0.13, 0.44, wood);
    box(p, x, 3.7, 0.18, width + 0.31, 0.064, 0.14, mat(0xc4caff, true));
  }
  function plant(p, x, y, z, s) {
    const g = group(p, x, y, z);
    g.scale.setScalar(s);
    shadow(g, 0, 0.009, 0, 1.25, 1.25);
    tube(g, 0, 0.308, 0, 0.69, 0.616, white);
    tube(g, 0, 0.62, 0, 0.74, 0.1, 0xf1dcc2);
    tube(g, 0, 0.675, 0, 0.63, 0.014, 0x4d3542);
    for (let i = 0; i < 12; i++) {
      const turn = group(g, 0, 0.64, 0);
      turn.rotation.y = 2.4 * i;
      const leaf = group(turn);
      leaf.rotation.z = i * 0.077 + 0.06;
      ball(
        leaf,
        0,
        0.53 - i * 0.015,
        0,
        0.23,
        0.99 - i * 0.024,
        0.127,
        [0x319b76, 0x126352, 0x58bc7d, 0x298264][i % 4],
      );
    }
  }
  function bookshelf(p, x, y, z) {
    box(p, x, y, z, 2.65, 0.095, 0.46, wood);
    let l = x - 1.21;
    for (let i = 0; i < 10; i++) {
      const b = 0.27 + 0.061 * ((i * 3) % 5),
        a = 0.084 + ((i * 2) % 3) * 0.037;
      box(
        p,
        l + a / 2,
        y + 0.052 + b / 2,
        z,
        a,
        b,
        0.29,
        [0xbb644a, 0xffbc5f, 0x397078, 0x325193, white][i % 5],
      );
      l += a + 0.016;
    }
    plant(p, x + 0.87, y + 0.049, z, 0.44);
  }
  function architecture() {
    rounded(world, 0, -0.37, 0, 14.4, 0.56, 10.4, 0.15, ink);
    rounded(world, 0, -0.095, 0, 14.2, 0.16, 10.2, 0.06, wood);
    for (let i = 0; i < 20; i++) {
      for (let j = 0; j < 5; j++) {
        const x = -7 + j * 3.55 - (i % 3) * 1.18,
          left = Math.max(-7, x),
          right = Math.min(7, x + 3.55);
        if (left >= right) continue;
        box(
          world,
          (right + left) / 2,
          -0.013,
          i * 0.5 - 4.75,
          right - left - 0.012,
          0.026,
          0.489,
          [0xe4bc91, 0xebc69d, 0xe8c097, 0xeac19a][(i * 3 + j * 7) % 4],
        );
      }
    }
    for (const x of [-5.75, -4.85, 4.85, 5.75])
      box(world, x, -0.315, 5.201, 0.66, 0.046, 0.015, mat(0xffcb69, true));
    const back = group(world, 0, 0, -5.05),
      left = group(world, -7.05, 0, 0);
    left.rotation.y = pi / 2;
    for (const [p, a] of [
      [back, 14.2],
      [left, 10.2],
    ]) {
      box(p, 0, 2.035, -0.064, a, 4.07, 0.205, 0x838eae);
      box(p, 0, 4.1, -0.04, a + 0.04, 0.12, 0.337, ink);
      box(p, 0, 3.972, 0.061, a, 0.043, 0.04, mat(0xffdbac, true));
      box(p, 0, 0.185, 0.058, a, 0.37, 0.145, 0x414762);
    }
    windowWall(back, -4.385, 4.41);
    windowWall(back, 4.385, 4.41);
    windowWall(left, 1.65, 5.78);
    for (let i = -10; i <= 10; i++) box(back, i * 0.188, 2, 0.09, 0.136, 3.95, 0.135, 0x785449);
    rounded(back, 0, 2.98, 0.203, 3.82, 1.09, 0.15, 0.066, ink);
    panel(back, 0, 2.98, 0.284, 3.69, 0.923, board);
    box(back, 0, 2.441, 0.274, 3.48, 0.042, 0.024, mat(0xffcb55, true));
    bookshelf(left, -3.1, 2.77, 0.23);
    bookshelf(left, -3.1, 1.74, 0.23);
    plant(world, -6.225, 0, -4.18, 1.11);
    plant(world, 6.21, 0, -4.16, 1.2);
    // Break area, sideboard and coffee cart.
    const sofa = group(world, -6.12, 0, 2.31);
    sofa.rotation.y = pi / 2;
    shadow(sofa, 0, 0.01, 0, 4.42, 2.36);
    rounded(sofa, 0, 0.33, 0, 3.54, 0.55, 1.36, 0.155, 0x325f7c);
    rounded(sofa, 0, 0.825, -0.51, 3.52, 1.1, 0.36, 0.155, 0x4583a5);
    for (const i of [-1, 1]) {
      rounded(sofa, i * 1.57, 0.62, 0, 0.46, 0.813, 1.41, 0.175, 0x4380a4);
      rounded(sofa, i * 0.664, 0.656, 0.11, 1.318, 0.288, 1.047, 0.121, 0x66a9bb);
      const cushion = rounded(
        sofa,
        i * 0.878,
        1.065,
        -0.12,
        0.657,
        0.65,
        0.254,
        0.11,
        i < 0 ? 0xfab752 : white,
      );
      cushion.rotation.z = i * 0.28;
      cushion.rotation.x = -0.22;
    }
    plant(world, -6.15, 0, 4.36, 0.8);
    plant(world, -6.23, 0, -0.43, 0.76);
    const cart = group(world, 6.25, 0, 3.31);
    cart.rotation.y = -pi / 2;
    shadow(cart, 0, 0.01, 0, 3.8, 2.1);
    rounded(cart, 0, 0.48, 0, 2.44, 0.92, 0.96, 0.052, 0x815543);
    box(cart, 0, 0.975, 0, 2.52, 0.122, 1.04, 0xffd8a4);
    for (const i of [-1, 0, 1]) {
      box(cart, i * 0.79, 0.5, 0.492, 0.761, 0.816, 0.07, wood);
      box(cart, i * 0.79, 0.727, 0.537, 0.221, 0.047, 0.031, ink);
    }
    rounded(cart, -0.53, 1.43, 0, 0.799, 0.794, 0.578, 0.077, ink);
    box(cart, -0.53, 1.456, 0.292, 0.648, 0.36, 0.022, navy);
    box(cart, -0.53, 1.631, 0.335, 0.536, 0.134, 0.078, steel);
    tube(cart, -0.53, 1.238, 0.345, 0.21, 0.197, white);
    plant(cart, 0.69, 1.036, -0.076, 0.56);
    for (let i = 0; i < 3; i++)
      tube(cart, 0.05 + i * 0.032, 1.12 + i * 0.074, 0.216, 0.149, 0.146, 0xe4b181);
    // Only visible from inside when turned away from the open side.
    const reverse = texture(1800, 540, (c, w, h) => {
      c.fillStyle = "#677593";
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#384865";
      c.fillRect(0, 0, w, 55);
      c.fillRect(0, h - 45, w, 45);
      c.fillStyle = "#ffd59e";
      c.fillRect(0, 57, w, 5);
      for (let i = 0; i < 9; i++) {
        c.fillStyle = "#455370";
        c.fillRect(200 * i, 65, 5, h);
        if (i !== 4) {
          c.fillStyle = "#263451";
          c.fillRect(200 * i + 24, 134, 154, 236);
          c.fillStyle = ["#ffc35c", "#5fcab1", "#937ec6"][i % 3];
          c.beginPath();
          c.arc(200 * i + 100, 244, 50, 0, pi * 2);
          c.fill();
          c.fillStyle = "#e9edff";
          c.fillRect(200 * i + 58, 324, 84, 5);
        }
      }
      c.fillStyle = "#28304a";
      c.fillRect(818, 154, 168, 386);
      c.fillStyle = "#414e6c";
      c.fillRect(829, 166, 146, 374);
      c.fillStyle = "#ffcc79";
      c.fillRect(941, 362, 25, 8);
    });
    const front = panel(world, 0, 2, 5.15, 14.3, 4.25, reverse);
    front.rotation.y = pi;
    const right = panel(world, 7.15, 2, 0, 10.3, 4.25, reverse);
    right.rotation.y = -pi / 2;
    const tiles = texture(1400, 1000, (c, w, h) => {
      c.fillStyle = "#808ba8";
      c.fillRect(0, 0, w, h);
      for (let y = 0; y < 5; y++)
        for (let x = 0; x < 7; x++) {
          c.fillStyle = "#c2c9da";
          c.fillRect(x * 200 + 2, y * 200 + 2, 196, 196);
          if (x % 2 === 1 && y % 2 === 0) {
            c.fillStyle = "#667390";
            c.fillRect(x * 200 + 11, y * 200 + 11, 178, 178);
            c.fillStyle = "#fff9e5";
            c.fillRect(x * 200 + 16, y * 200 + 16, 168, 168);
          }
        }
    });
    const ceiling = panel(world, 0, 4.18, 0, 14.4, 10.4, tiles);
    ceiling.rotation.x = pi / 2;
    return [front, right, ceiling];
  }
  const interior = architecture();
  // Batch stationary props by material and geometry, reducing draw calls on integrated GPUs.
  function batch(root) {
    const sets = new Map();
    root.updateWorldMatrix(true, true);
    const inv = root.matrixWorld.clone().invert();
    root.traverse((m) => {
      if (!m.isMesh || m.material.transparent || m.material.map || m.isInstancedMesh || interior.includes(m))
        return;
      const k = m.material.id + "/" + m.geometry.id;
      if (!sets.has(k)) sets.set(k, []);
      sets.get(k).push(m);
    });
    for (const list of sets.values()) {
      if (list.length < 2) continue;
      const m = list[0],
        mesh = new T.InstancedMesh(m.geometry, m.material, list.length);
      mesh.castShadow = m.castShadow;
      mesh.receiveShadow = m.receiveShadow;
      list.forEach((child, i) => {
        mesh.setMatrixAt(i, child.matrixWorld.clone().premultiply(inv));
        child.removeFromParent();
      });
      root.add(mesh);
    }
  }
  batch(world);
  const furniture = group(world);
  const seats = [
    [-4.43, -2.59],
    [0, -2.59],
    [4.43, -2.59],
    [-2.41, 1.993],
    [2.15, 1.993],
  ];
  const obstacles = [
    [-6.1, 2.38, 1.02, 2.23],
    [6.25, 3.31, 0.81, 1.55],
    [-6.25, -4.18, 0.62, 0.69],
    [6.21, -4.16, 0.62, 0.69],
    [-6.2, -0.44, 0.57, 0.57],
  ];
  const indicator = new T.Mesh(
    new T.RingGeometry(1.77, 1.815, 72),
    new T.MeshBasicMaterial({ color: 0xffdd7c, side: T.DoubleSide }),
  );
  indicator.rotation.x = -pi / 2;
  indicator.visible = false;
  scene.add(indicator);
  function workstation(item, index) {
    const [x, z] = seats[index],
      color = item.color;
    const root = group(furniture, x, 0, z),
      stationary = group(root);
    const rug = rounded(stationary, 0, 0.034, 0.14, 3.73, 0.045, 2.783, 0.021, 0x475272);
    rounded(stationary, 0, 0.063, 0.14, 3.64, 0.022, 2.706, 0.01, 0x616c8b);
    shadow(stationary, 0, 0.078, 0.11, 4, 3.435);
    // Desk, drawers and keyboard.
    rounded(stationary, 0, 0.919, 0.508, 3.36, 0.165, 1.37, 0.078, 0xefb675);
    box(stationary, 0, 0.795, 0.52, 3.117, 0.109, 1.172, ink);
    box(stationary, -1.39, 0.478, 0.526, 0.102, 0.791, 1.137, ink);
    rounded(stationary, 1.107, 0.452, 0.52, 0.728, 0.754, 1.113, 0.059, 0xe2dcd6);
    for (const y of [0.286, 0.613]) {
      box(stationary, 1.107, y, 1.084, 0.62, 0.288, 0.04, white);
      box(stationary, 1.107, y + 0.03, 1.107, 0.246, 0.037, 0.022, ink);
    }
    box(stationary, -0.495, 0.89, 1.201, 1.287, 0.039, 0.022, mat(color, true));
    rounded(stationary, 0.03, 1.019, 0.447, 1.314, 0.035, 0.665, 0.016, ink);
    for (let r = 0; r < 4; r++)
      for (let k = 0; k < 10; k++)
        box(
          stationary,
          -0.488 + k * 0.086,
          1.049,
          0.192 + r * 0.076,
          0.072,
          0.023,
          0.059,
          k == 0 || k == 9 ? color : 0xaabbd2,
        );
    ball(stationary, 0.515, 1.066, 0.412, 0.144, 0.114, 0.238, white);
    // Articulated monitor angled toward the centre aisle.
    const monitor = group(stationary, -0.862, 1.01, 0.805);
    monitor.rotation.y = 0.115;
    rounded(monitor, 0, 0.028, 0, 0.581, 0.055, 0.384, 0.024, steel);
    box(monitor, 0, 0.282, 0, 0.116, 0.496, 0.089, navy);
    rounded(monitor, 0, 0.635, 0, 1.295, 0.872, 0.118, 0.054, navy);
    const display = texture(512, 320, () => {});
    panel(monitor, 0, 0.637, 0.062, 1.205, 0.755, display);
    panel(monitor, 0, 0.637, -0.062, 1.205, 0.755, display).rotation.y = pi;
    // Small mug, handle, book and a succulent.
    tube(stationary, 1.009, 1.133, 0.738, 0.235, 0.251, color);
    tube(stationary, 1.009, 1.261, 0.738, 0.192, 0.009, 0x4a2e31);
    const handle = new T.Mesh(new T.TorusGeometry(0.071, 0.022, 6, 12), mat(color));
    stationary.add(handle);
    handle.position.set(1.134, 1.144, 0.738);
    plant(stationary, 1.369, 1.006, 0.266, 0.379);
    const notebook = box(stationary, 1.373, 1.045, 0.849, 0.293, 0.063, 0.435, white);
    notebook.rotation.y = -0.18;
    // Chair, legs, and a small service robot with an expressive visor.
    const body = group(stationary, 0.16, 0, -0.425);
    tube(body, 0, 0.277, 0, 0.169, 0.392, steel);
    for (let i = 0; i < 5; i++) {
      const foot = group(body);
      foot.rotation.y = i * pi * 0.4;
      box(foot, 0, 0.159, 0.245, 0.065, 0.073, 0.53, ink);
      ball(foot, 0, 0.112, 0.48, 0.116, 0.118, 0.116, navy);
    }
    rounded(body, 0, 0.565, 0, 1.09, 0.233, 0.92, 0.107, ink);
    rounded(body, 0, 1.092, -0.391, 1.108, 1.192, 0.304, 0.144, ink);
    rounded(body, 0, 1.186, -0.281, 0.919, 0.912, 0.238, 0.116, color);
    rounded(body, 0, 1.125, 0, 0.779, 0.807, 0.621, 0.221, color);
    rounded(body, 0, 1.174, 0.262, 0.456, 0.32, 0.131, 0.065, white);
    const head = group(root, 0.16, 1.927, -0.363);
    head.rotation.y = 0.35;
    rounded(head, 0, 0, 0, 1.222, 1.011, 1.042, 0.245, color);
    rounded(head, 0, -0.016, 0.371, 1.092, 0.779, 0.384, 0.191, navy);
    rounded(head, 0, -0.015, 0.412, 1.01, 0.68, 0.344, 0.171, mat(0x101e30, true));
    const eyes = [],
      hands = [];
    for (const sign of [-1, 1]) {
      eyes.push(rounded(head, sign * 0.208, 0.013, 0.585, 0.117, 0.248, 0.052, 0.026, mat(0x9afffb, true)));
      rounded(head, sign * 0.61, -0.021, -0.056, 0.161, 0.438, 0.401, 0.08, steel);
      rounded(head, sign * 0.664, -0.021, -0.056, 0.097, 0.315, 0.311, 0.045, white);
      ball(body, sign * 0.405, 1.196, 0.166, 0.321, 0.326, 0.371, ink);
      const hand = group(root, sign * 0.348 + 0.122, 1.192, 0.133);
      rounded(hand, 0, 0, 0, 0.273, 0.261, 0.404, 0.126, color);
      hands.push(hand);
    }
    tube(head, -0.275, 0.591, -0.185, 0.041, 0.244, ink);
    ball(head, -0.275, 0.727, -0.185, 0.172, 0.172, 0.172, mat(0xffdd75, true));
    // A broad desk hit target avoids missing small mesh parts.
    const target = new T.Mesh(boxGeo, mat(white));
    target.scale.set(3.35, 2.481, 2.21);
    target.position.set(x, 1.26, z + 0.117);
    target.updateMatrixWorld();
    target.userData.slug = item.slug;
    hits.push(target);
    const label = document.createElement("button");
    label.type = "button";
    label.className = "tag";
    label.style.setProperty("--agent", color);
    label.textContent = item.short;
    label.dataset.agent = item.slug;
    label.title = "Inspect " + item.name;
    label.onclick = () => onInspect(item.slug);
    container.append(label);
    labels.push(label);
    return {
      slug: item.slug,
      x,
      z,
      label,
      head,
      hands,
      eyes,
      display,
      rug,
      anchor: new T.Vector3(x + 0.16, 2.9, z - 0.36),
    };
  }
  function screen(d, a) {
    const s = a.info || a.state;
    if (d.info === s && d.state === a.state) return;
    d.info = s;
    d.state = a.state;
    const c = d.display.map.image.getContext("2d");
    c.fillStyle = "#0b1b35";
    c.fillRect(0, 0, 512, 320);
    c.fillStyle = a.color;
    c.fillRect(0, 0, 512, 11);
    c.font = "bold 34px Arial, sans-serif";
    c.fillText(a.short, 29, 63, 446);
    c.font = "bold 24px Arial, sans-serif";
    c.fillStyle = "#e8edff";
    const words = s.split(/\s+/);
    let line = "",
      y = 120;
    for (const word of words) {
      if (line && c.measureText(line + " " + word).width > 436) {
        c.fillText(line, 29, y, 444);
        line = "";
        y += 34;
        if (y > 213) break;
      }
      line += (line ? " " : "") + word;
    }
    c.fillText(line, 29, y, 444);
    c.fillStyle = a.active ? "#6cf3b6" : "#b0bfda";
    c.fillText(a.state.toUpperCase(), 29, 285, 436);
    d.display.map.needsUpdate = true;
  }
  function update(people, current) {
    const sig = people.map((a) => a.slug + " " + a.color + " " + a.short).join("/");
    if (sig !== signature) {
      labels.forEach((el) => el.remove());
      labels = [];
      hits.length = 0;
      desks.forEach((d) => {
        d.display.map.dispose();
        d.display.dispose();
      });
      furniture.traverse((o) => {
        if (o.isInstancedMesh) o.dispose();
        if (o.geometry?.type === "TorusGeometry") o.geometry.dispose();
      });
      furniture.clear();
      desks = people.map(workstation);
      // Keep heads and arms movable. Combine matching parts across the stationary desks.
      const fixed = group(furniture);
      for (const d of desks) fixed.attach(d.rug.parent);
      batch(fixed);
      renderer.shadowMap.needsUpdate = true;
      signature = sig;
    }
    selected = current;
    desks.forEach((d, i) => {
      const a = people[i];
      screen(d, a);
      d.active = a.active;
      d.label.classList.toggle("active", !!a.active);
      d.label.classList.toggle("selected", d.slug === selected);
      d.label.title = a.name + " · " + a.state + (a.info ? " · " + a.info : "");
    });
    dirty = true;
  }

  function point(e) {
    const box = canvas.getBoundingClientRect();
    return new T.Vector2(((e.clientX - box.left) / w) * 2 - 1, 1 - ((e.clientY - box.top) / h) * 2);
  }
  function pick(vector) {
    ray.setFromCamera(vector, walking ? eye : iso);
    const hit = ray.intersectObjects(hits, false)[0];
    return hit?.object.userData.slug;
  }
  function position() {
    // Fit the projected extents of the cutaway. The open front has no upper wall.
    const corners = [];
    for (const x of [-7.2, 7.2])
      for (const z of [-5.2, 5.2]) {
        corners.push(new T.Vector3(x, -0.66, z));
        if (z < 0 || x < 0) corners.push(new T.Vector3(x, 4.22, z));
      }
    iso.position
      .set(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw))
      .multiplyScalar(33);
    iso.lookAt(0, 0, 0);
    iso.updateMatrixWorld();
    const bounds = new T.Box3().setFromPoints(corners.map((p) => p.applyMatrix4(iso.matrixWorldInverse)));
    const size = bounds.getSize(new T.Vector3()),
      offset = bounds.getCenter(new T.Vector3());
    const half = (Math.max((size.x * h) / w, size.y) * 0.532) / zoom;
    iso.left = offset.x - (half * w) / h;
    iso.right = offset.x + (half * w) / h;
    iso.bottom = offset.y - half;
    iso.top = offset.y + half;
    iso.updateProjectionMatrix();
    eye.aspect = w / h;
    eye.updateProjectionMatrix();
    dirty = true;
  }
  new ResizeObserver(() => {
    w = Math.max(1, container.clientWidth);
    h = Math.max(1, container.clientHeight);
    renderer.setSize(w, h, false);
    position();
  }).observe(container);
  function setWalk(enter, slug) {
    keys.clear();
    walking = enter;
    lastAim = null;
    focus = null;
    for (const surface of interior) surface.visible = walking;
    if (enter) {
      const desk = desks.find((d) => d.slug === slug);
      eye.position.set(desk ? desk.x : 0, 1.84, desk ? Math.min(4.65, desk.z + 2.78) : 4.61);
      heading = 0;
      tilt = desk ? -0.101 : -0.11;
    } else {
      yaw = 0.505;
      pitch = 0.55;
      zoom = 1;
      position();
    }
    onMode(walking);
    dirty = true;
  }
  function magnify(factor) {
    zoom = clamp(zoom * factor, 0.75, 2.7);
    position();
  }
  canvas.addEventListener(
    "wheel",
    (e) => {
      if (walking || e.ctrlKey) return;
      e.preventDefault();
      magnify(Math.exp(-clamp(e.deltaY, -100, 100) * 0.002));
    },
    { passive: false },
  );
  canvas.onpointerdown = (e) => {
    if (e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    pointer = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
  };
  canvas.onpointermove = (e) => {
    if (!pointer) {
      if (!walking) canvas.style.cursor = pick(point(e)) ? "pointer" : "grab";
      return;
    }
    if (pointer.id !== e.pointerId) return;
    const dx = e.clientX - pointer.x,
      dy = e.clientY - pointer.y;
    if (!pointer.moved && Math.hypot(dx, dy) < 4) return;
    pointer.moved = true;
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    if (walking) {
      heading -= dx * 0.005;
      tilt = clamp(tilt - dy * 0.004, -1.24, 1.19);
    } else {
      yaw = clamp(yaw - dx * 0.005, -0.1, 1.51);
      pitch = clamp(pitch + dy * 0.005, 0.235, 1.31);
      position();
    }
    dirty = true;
  };
  canvas.onpointercancel = () => {
    pointer = undefined;
  };
  canvas.onpointerup = (e) => {
    if (!pointer || pointer.id !== e.pointerId) return;
    if (!pointer.moved) {
      const target = pick(point(e));
      if (target) onInspect(target);
    }
    pointer = undefined;
  };
  function moveAxis(axis, d) {
    const p = eye.position,
      old = p[axis];
    p[axis] = clamp(old + d, axis === "x" ? -6.58 : -4.59, axis === "x" ? 6.58 : 4.65);
    if (
      desks.some((s) => Math.abs(p.x - s.x) < 1.876 && p.z > s.z - 1.19 && p.z < s.z + 1.432) ||
      obstacles.some(([x, z, a, b]) => Math.abs(p.x - x) < a && Math.abs(p.z - z) < b)
    )
      p[axis] = old;
  }
  function move(dt) {
    const pressed = (...codes) => +codes.some((code) => keys.has(code));
    const turn = pressed("ArrowLeft") - pressed("ArrowRight");
    const forward = pressed("KeyW", "ArrowUp") - pressed("KeyS", "ArrowDown");
    const side = pressed("KeyD") - pressed("KeyA");
    heading += turn * 1.83 * dt;
    const step =
      (dt * (pressed("ShiftLeft", "ShiftRight") ? 5.4 : 2.93)) / Math.max(1, Math.hypot(forward, side));
    moveAxis("x", (side * Math.cos(heading) - forward * Math.sin(heading)) * step);
    moveAxis("z", (-forward * Math.cos(heading) - side * Math.sin(heading)) * step);
    eye.rotation.set(tilt, heading, 0, "YXZ");
    eye.updateMatrixWorld();
    focus = pick(new T.Vector2());
    if (lastAim !== focus) {
      lastAim = focus;
      onAim(focus);
    }
  }
  const motionKeys = [
    "KeyW",
    "KeyA",
    "KeyS",
    "KeyD",
    "ArrowLeft",
    "ArrowRight",
    "ArrowUp",
    "ArrowDown",
    "ShiftLeft",
    "ShiftRight",
  ];
  window.addEventListener("keydown", (e) => {
    if (
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      document.querySelector("dialog[open]") ||
      e.target.matches("input,textarea")
    )
      return;
    if (walking && motionKeys.includes(e.code)) {
      e.preventDefault();
      keys.add(e.code);
    }
    if (walking && e.code === "KeyE" && focus && !e.repeat) onInspect(focus);
  });
  window.addEventListener("keyup", (e) => keys.delete(e.code));
  window.addEventListener("blur", () => keys.clear());
  function animate() {
    if (!canvas.isConnected) return;
    requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.095),
      t = clock.elapsedTime;
    if (document.hidden) return;
    const active = desks.some((d) => d.active);
    if (!dirty && !keys.size && (reduce || t - last < (active ? 0.043 : 0.105))) return;
    last = t;
    if (walking) move(dt);
    const camera = walking ? eye : iso;
    camera.updateMatrixWorld();
    indicator.visible = false;
    const used = [];
    for (const [i, d] of desks.entries()) {
      const phase = t + i * 5.48;
      const highlighted = d.slug === selected || d.slug === focus;
      const nod = reduce ? 0 : Math.sin(phase * (d.active ? 5.2 : 1.53));
      d.head.position.y = 1.927 + nod * 0.022;
      d.head.rotation.x = d.active ? 0.25 + nod * 0.094 : 0.024 + nod * 0.027;
      d.head.rotation.y = d.active ? -0.55 + 0.033 * nod : highlighted ? 0.22 : 0.373 + nod * 0.123;
      d.eyes.forEach((eye) => (eye.scale.y = !reduce && phase % 4.77 < 0.144 ? 0.19 : 1));
      d.hands.forEach((hand, j) => {
        hand.position.y = 1.192 + (!reduce && d.active ? 0.077 * Math.sin(17 * t + j * pi) : 0);
      });
      if (highlighted) {
        indicator.position.set(d.x, 0.081, d.z + 0.12);
        indicator.visible = true;
      }
      if (!(dirty || keys.size)) continue;
      const v = aim.copy(d.anchor).project(camera),
        u = (v.x * 0.5 + 0.5) * w,
        b = (0.5 - v.y * 0.5) * h;
      let hide = Math.abs(v.z) > 1 || u < 30 || u > w - 30 || b < 0 || b > h;
      if (walking && !hide) {
        if (used.some(([x, y]) => Math.abs(x - u) < 120 && Math.abs(y - b) < 34)) hide = true;
        else used.push([u, b]);
      }
      d.label.hidden = hide;
      if (!hide)
        d.label.style.transform =
          "translate(" + Math.round(u) + "px," + Math.round(b) + "px) translate(-50%,-95%)";
    }
    renderer.render(scene, camera);
    dirty = false;
  }
  let last = -1;
  setWalk(false);
  animate();
  return {
    update,
    setWalk,
    magnify,
    press: (key, down) => (down ? keys.add(key) : keys.delete(key)),
    stop: () => keys.clear(),
  };
};
