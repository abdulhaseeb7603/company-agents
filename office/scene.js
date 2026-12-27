// A compact team overview and a full-scale gallery share the same desks, workers and interaction targets.
window.makeStudio = function (container, onInspect, onMode, onAim, onRoom = () => {}) {
  const T = window.THREE;
  const canvas = document.createElement("canvas");
  const options = {
    antialias: true,
    alpha: true,
    powerPreference: "default",
  };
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
  const eye = new T.PerspectiveCamera(68, 1, 0.079, 64);
  const world = new T.Group();
  scene.add(world);
  const clock = new T.Clock();
  const team = window.officePeople(T, () => {
    dirty = true;
  });
  const hands = window.officeHands(T);
  const motion = window.officeMovement(T);
  let stepDistance = 0,
    walkAmount = 0,
    pointed = -2,
    directing = null,
    replaying = false,
    replayClock;
  let observed = null,
    lastTime = 0;
  const queued = [];
  const center = new T.Vector3(),
    previous = new T.Vector3();
  const frustum = new T.Frustum(),
    vp = new T.Matrix4(),
    vol = new T.Sphere();
  const actorHits = [];
  const follow = document.getElementById("follow");
  const note = document.getElementById("note");
  const castLight = new T.DirectionalLight(0xfffbf6, 1.22);
  castLight.position.set(-2, 5, 4);
  scene.add(castLight);
  const castLayer = 1;
  castLight.layers.set(castLayer);
  iso.layers.enable(castLayer);
  eye.layers.enable(castLayer);

  const pi = Math.PI,
    clamp = T.MathUtils.clamp;
  const keyLight = new T.DirectionalLight(0xffedd2, 2.17);
  keyLight.position.set(3.5, 10, 5.5);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  Object.assign(keyLight.shadow.camera, {
    left: -10,
    right: 10,
    bottom: -10,
    top: 10,
    near: 0.1,
    far: 33,
  });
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
  const ballGeo = new T.SphereGeometry(0.5, 12, 8),
    cylinder = new T.CylinderGeometry(0.5, 0.5, 1, 16);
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
  const reticle = new T.Vector2();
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
    for (let i = 0; i < 3; i++) tube(cart, 0.05 + i * 0.032, 1.12 + i * 0.074, 0.216, 0.149, 0.146, 0xe4b181);
  }
  architecture();
  // Bake stationary opaque pieces into room-local vertex-colour buffers. Keep
  // maps, glass, moving chairs and monitor faces separate for live editing.
  const finishes = new Map();
  function batch(root) {
    root.updateWorldMatrix(true, true);
    const inverse = root.matrixWorld.clone().invert(),
      batches = new Map();
    root.traverse((m) => {
      if (!m.isMesh || m.isInstancedMesh || m.material.transparent || m.material.map || m.isSkinnedMesh)
        return;
      const material = m.material;
      if (!(material.isMeshLambertMaterial || material.isMeshBasicMaterial)) return;
      const key = material.type + "/" + material.side;
      if (!finishes.has(key)) {
        const shader = material.isMeshBasicMaterial ? T.MeshBasicMaterial : T.MeshLambertMaterial;
        finishes.set(key, new shader({ side: material.side, vertexColors: true }));
      }
      if (!batches.has(key)) batches.set(key, []);
      batches.get(key).push(m);
    });
    const v = new T.Vector3(),
      matrix = new T.Matrix4(),
      normal = new T.Matrix3();
    for (const [key, meshes] of batches) {
      let vertices = 0,
        indices = 0;
      for (const { geometry: g } of meshes) {
        vertices += g.attributes.position.count;
        indices += g.index?.count ?? g.attributes.position.count;
      }
      const positions = new Float32Array(3 * vertices),
        normals = new Int16Array(3 * vertices),
        colors = new Uint16Array(3 * vertices);
      const index = vertices > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
      let n = 0,
        b = 0;
      for (const mesh of meshes) {
        matrix.multiplyMatrices(inverse, mesh.matrixWorld);
        normal.getNormalMatrix(matrix);
        const g = mesh.geometry,
          { position: p, normal: a, color: c } = g.attributes,
          tint = mesh.material.color;
        const mirror = matrix.determinant() < 0;
        for (let i = 0, j = n * 3; i < p.count; i++, j += 3) {
          v.fromBufferAttribute(p, i).applyMatrix4(matrix).toArray(positions, j);
          v.fromBufferAttribute(a, i).applyNormalMatrix(normal).multiplyScalar(32767).toArray(normals, j);
          if (c) v.fromBufferAttribute(c, i);
          else v.set(1, 1, 1);
          colors[j] = Math.round(65535 * tint.r * v.x);
          colors[j + 1] = Math.round(65535 * tint.g * v.y);
          colors[j + 2] = Math.round(65535 * tint.b * v.z);
        }
        const count = g.index?.count ?? p.count;
        for (let i = 0; i < count; i += 3) {
          for (let k = 0; k < 3; k++) {
            const j = i + (mirror ? 2 - k : k);
            index[b++] = n + (g.index ? g.index.getX(j) : j);
          }
        }
        n += p.count;
        mesh.removeFromParent();
        if (g.type === "TorusGeometry") g.dispose();
      }
      const baked = new T.BufferGeometry();
      baked.setAttribute("position", new T.BufferAttribute(positions, 3));
      baked.setAttribute("normal", new T.BufferAttribute(normals, 3, true));
      baked.setAttribute("color", new T.BufferAttribute(colors, 3, true));
      baked.setIndex(new T.BufferAttribute(index, 1));
      baked.userData.officeBatch = true;
      baked.computeBoundingSphere();
      const mesh = new T.Mesh(baked, finishes.get(key));
      mesh.castShadow = mesh.receiveShadow = meshes[0].castShadow;
      root.add(mesh);
    }
    function prune(node) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        const child = node.children[i];
        if (!child.isGroup) continue;
        prune(child);
        if (!child.children.length) node.remove(child);
      }
    }
    prune(root);
  }
  function freeze(root) {
    root.updateMatrixWorld(true);
    root.matrixWorldAutoUpdate = false;
  }
  function releaseBatch(o) {
    if (o.geometry?.userData.officeBatch) o.geometry.dispose();
  }
  batch(world);
  freeze(world);
  scene.matrixAutoUpdate = false;
  const furniture = group(scene);
  furniture.matrixAutoUpdate = false;
  // Desk order follows the roster in cutaway mode. In walk mode it follows the room map.
  const seats = [
    [-4.43, -2.59],
    [0, -2.59],
    [4.43, -2.59],
    [-2.41, 1.993],
    [2.15, 1.993],
  ];
  // Walk mode uses a central gallery with a separate physical room per role/project.
  // Each room's local origin is the middle of its threshold and negative z points in.
  let corridor;
  const gallery = group(scene),
    halfHall = 2.5,
    bay = 8.4,
    depth = 6.9,
    top = 4.22;
  gallery.visible = false;
  let rooms = [],
    halfLength = 0,
    layoutKey = "",
    lastRoom,
    boardHits = [],
    galleryMaterials = [];
  const luminous = (col) => mat(col, true);
  // Architectural finishes are CPU-baked once. Only view-dependent reflections, window
  // parallax and the project displays change at runtime. No fetches leave this document.
  function finish(width, height, draw) {
    const tex = texture(width, height, draw);
    galleryMaterials.push(tex);
    return tex;
  }
  function floorPanel(p, x, z, width, length, color, y = 0) {
    const m = panel(p, x, y, z, width, length, color);
    m.rotation.x = -pi / 2;
    return m;
  }
  function gradient(ctx, h, colors) {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    colors.forEach((col, i) => g.addColorStop(i / (colors.length - 1), col));
    return g;
  }
  function lightPool(c, x, y, w, h, center) {
    c.save();
    c.translate(x, y);
    c.scale(w, h);
    const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, center);
    g.addColorStop(1, "transparent");
    c.fillStyle = g;
    c.fillRect(-1, -1, 2, 2);
    c.restore();
  }
  function randomSequence(seed) {
    return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  }
  function grain(c, width, height, amount) {
    const pixels = c.getImageData(0, 0, width, height),
      a = pixels.data;
    const random = randomSequence(492);
    for (let i = 0; i < a.length; i += 4) {
      const n = (random() + random() - 1) * amount;
      a[i] += n;
      a[i + 1] += n;
      a[i + 2] += n;
    }
    c.putImageData(pixels, 0, 0);
  }
  function shadeSides(c, w, h, strength = 0.42) {
    const s = c.createLinearGradient(0, 0, w, 0);
    for (const x of [0, 0.045, 0.17, 0.83, 0.955, 1]) {
      const k = Math.min(x, 1 - x);
      s.addColorStop(x, "rgba(11,19,25," + strength * (k === 0 ? 1 : k < 0.1 ? 0.51 : 0) + ")");
    }
    c.fillStyle = s;
    c.fillRect(0, 0, w, h);
  }
  const veneer = texture(1024, 832, (c, w, h) => {
    const rng = randomSequence(19373);
    c.fillStyle = "#544131";
    c.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 26) {
      for (let x = -rng() * 267; x < w; x += 267) {
        const lightness = 58 + rng() * 10;
        c.fillStyle = "hsl(" + (29 + rng() * 4) + ",32%," + lightness + "%)";
        c.fillRect(x, y, 266.4, 25.45);
        // Shallow, wandering grain with a dark return on each board.
        for (let j = 0; j < 36; j++) {
          c.strokeStyle = j % 5 === 0 ? "#faf4cf20" : "#62432720";
          c.lineWidth = 0.15 + rng() * 0.65;
          const y0 = y + rng() * 26;
          c.beginPath();
          c.moveTo(x, y0);
          c.bezierCurveTo(x + 65, y0 - 4 + rng() * 8, x + 180, y0 + rng() * 4 - 2, x + 266, y0);
          c.stroke();
        }
      }
    }
    lightPool(c, 280, 0, 610, 900, "#fff6e995");
    lightPool(c, 930, 330, 590, 760, "#fcf9f337");
    for (let i = 0; i < 5; i++) {
      c.fillStyle = "#3f324118";
      c.beginPath();
      const left = 135 + i * 180;
      c.moveTo(left, 0);
      c.lineTo(left + 8, 0);
      c.lineTo(left + 149, 245);
      c.lineTo(left + 137, 245);
      c.fill();
    }
    shadeSides(c, w, h, 0.5);
    grain(c, w, h, 19);
  });
  const stone = texture(612, 1024, (c, w, h) => {
    const rng = randomSequence(2513);
    for (let ix = 0; ix < 5; ix++)
      for (let iy = 0; iy < 8; iy++) {
        const x = Math.round((ix * w) / 5),
          y = (iy * h) / 8;
        const l = 61 + rng() * 4;
        c.fillStyle = "hsl(218, 10%, " + l + "%)";
        c.fillRect(x, y, 124, 128);
        for (let k = 0; k < 14; k++) {
          c.fillStyle = k % 2 ? "#3138431a" : "#ffffff24";
          const u = x + rng() * 117,
            v = y + rng() * 124;
          c.fillRect(u, v, rng() * 2.8, rng() * 1.5);
        }
        c.fillStyle = "#2531405a";
        c.fillRect(x, y, 1, 128);
        c.fillRect(x, y, 124, 1);
        c.fillStyle = "#f3e9dc48";
        c.fillRect(x + 1, y + 1, 1, 127);
        c.fillRect(x + 1, y + 1, 123, 1);
      }
    // Indirect light arriving through the two facing doorways.
    for (const v of [0, w]) lightPool(c, v, h * 0.5, 405, 366, "#f9f5e882");
    for (const y of [256, 768]) lightPool(c, w / 2, y, w * 0.6, 260, "#dae6f255");
    shadeSides(c, w, h, 0.42);
    for (const x of [15, w - 16]) {
      c.fillStyle = "#32393e";
      c.fillRect(x - 1, 0, 4, h);
      c.fillStyle = "#c8b39b";
      c.fillRect(x, 0, 1.5, h);
    }
    grain(c, w, h, 17);
  });
  // Approximate brushed reflection of the ceiling with a virtual light plane.
  // Its highlights move with the viewer, without a second render or reflection probe.
  stone.onBeforeCompile = (s) => {
    s.vertexShader =
      "varying vec3 floorPos;\n" +
      s.vertexShader.replace(
        "#include <project_vertex>",
        "#include <project_vertex>\n floorPos = (modelMatrix * vec4(position,1.0)).xyz;",
      );
    s.fragmentShader =
      "varying vec3 floorPos;\n" +
      s.fragmentShader.replace(
        "#include <map_fragment>",
        `#include <map_fragment>
  vec2 r=floorPos.xz+(floorPos.xz-cameraPosition.xz)*4.09/max(cameraPosition.y,0.25);
  float z=abs(mod(r.y,4.2)-2.1);
  float glow=(1.0-smoothstep(0.05,1.31,abs(r.x))) * (1.0-smoothstep(0.1,1.17,z));
  float strip=(1.0-smoothstep(0.,.42,abs(abs(r.x)-1.82)));
  float edge=smoothstep(.4,2.5,abs(floorPos.x));
  float finish=(1.-edge*.28)*(1.-smoothstep(10.0,19.0,abs(r.y)));
  diffuseColor.rgb+=vec3(.89,.94,1.)*(.162*glow+.086*strip)*finish;

  `,
      );
  };
  const ceilingTiles = (isHall) =>
    texture(672, 768, (c, w, h) => {
      const count = isHall ? 5 : 8;
      const u = w / count,
        v = h / 8;
      c.fillStyle = "#68717c";
      c.fillRect(0, 0, w, h);
      for (let ix = 0; ix < count; ix++)
        for (let iy = 0; iy < 8; iy++) {
          const x = u * ix,
            y = v * iy;
          c.fillStyle = "#edf0f1";
          c.fillRect(x + 1.1, y + 1.2, u - 1.9, v - 2);
          c.fillStyle = "#bfc5ce";
          c.fillRect(x + 2, y + 2, u - 4, v - 4);
          if ((ix === (isHall ? 0 : 1) || ix === count - (isHall ? 1 : 2)) && (iy === 2 || iy === 6)) {
            c.fillStyle = "#818894";
            c.fillRect(x + 8, y + 8, u - 16, v - 16);
            for (let i = 0; i < 12; i++) {
              c.fillStyle = "#30383d";
              c.fillRect(x + 10, y + 11 + i * 6.55, u - 20, 4);
              c.fillStyle = "#c8cfd4";
              c.fillRect(x + 10, y + 15 + i * 6.55, u - 20, 1);
            }
          }
        }
      for (const y of [h * 0.25, h * 0.75])
        for (const x of isHall ? [w * 0.5] : [w * 0.27, w * 0.73]) {
          lightPool(c, x, y, 225, 175, "#fffdf9a0");
        }
      shadeSides(c, w, h, 0.4);
      grain(c, w, h, 7);
    });
  const officeTiles = ceilingTiles(false),
    hallTiles = ceilingTiles(true);
  const vignette = texture(384, 320, (c, w, h) => {
    const g = gradient(c, h, ["#121a295c", "#0e1d2312", "#0d1d2300", "#0e172401", "#0d1c2138"]);
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
    for (const x of [40, w - 40]) {
      lightPool(c, x, 44, 38, 35, "#191727cd");
      lightPool(c, x, 175, 65, 110, "#100f13c8");
    }
  });
  vignette.transparent = true;
  vignette.depthWrite = false;
  const cloth = texture(640, 382, (c, w, h) => {
    c.fillStyle = gradient(c, h, [
      "#485059",
      "#a3a4a3",
      "#c4c4bf",
      "#c9cac5",
      "#c0bfb9",
      "#8a8c8b",
      "#535658",
    ]);
    c.fillRect(0, 0, w, h);
    for (let i = 1; i < 5; i++) {
      c.fillStyle = "#30343e46";
      c.fillRect(i * 128, 0, 1, h);
      c.fillStyle = "#f8efe545";
      c.fillRect(i * 128 + 1, 0, 1, h);
    }
    for (let x of [175, 460]) {
      lightPool(c, x, 12, 90, 275, "#ffedd1bc");
      lightPool(c, x, 54, 51, 154, "#fff7ddd0");
    }
    shadeSides(c, w, h, 0.5);
    grain(c, w, h, 9);
  });
  const walnut = texture(768, 384, (c, w, h) => {
    const rng = randomSequence(18351);
    c.fillStyle = gradient(c, h, ["#4f362a", "#91705b", "#765340", "#523c34", "#362b2b"]);
    c.fillRect(0, 0, w, h);
    for (let i = 0; i < 64; i++) {
      c.fillStyle = "#221c1c";
      c.fillRect(i * 12, 0, 2, h);
      c.fillStyle = "#2b1b1986";
      c.fillRect(i * 12 + 2, 0, 3, h);
      c.fillStyle = "#ffdbb052";
      c.fillRect(i * 12 + 5, 0, 1, h);
      for (let k = 1; k < 6; k++) {
        c.fillStyle = k % 3 ? "#231e1a2f" : "#ffdccd31";
        c.fillRect(i * 12 + 5 + rng() * 7, rng() * 134, 1, h * rng());
      }
    }
    for (const x of [110, 384, 658]) lightPool(c, x, 0, 94, 320, "#ffe6bca0");
    shadeSides(c, w, h, 0.4);
    grain(c, w, h, 18);
  });
  // Exterior panorama adapted from Poly Haven, Sunset JHB Central, CC0.
  // https://polyhaven.com/a/sunset_jhbcentral
  const skylineImage = new T.TextureLoader().load(
    "data:image/webp;base64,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",
    () => {
      dirty = true;
    },
  );
  const skylines = [0.32, 0.68, 0.49].map(
    (offset) =>
      new T.ShaderMaterial({
        uniforms: {
          exterior: { value: skylineImage },
          offset: { value: offset },
        },
        vertexShader: `
    varying vec3 sight;
    varying vec2 frame;
    void main() {
      mat4 transform = modelMatrix;
      #ifdef USE_INSTANCING
      transform = modelMatrix * instanceMatrix;
      #endif
      vec4 world = transform * vec4(position,1.);
      vec3 ray = world.xyz-cameraPosition;
      sight = vec3(dot(ray,normalize(transform[0].xyz)),ray.y,-dot(ray,normalize(transform[2].xyz)));
      frame=uv;
      gl_Position=projectionMatrix*viewMatrix*world;
    }`,
        fragmentShader: `
    uniform sampler2D exterior;
    uniform float offset;
    varying vec3 sight;
    varying vec2 frame;
    void main() {
      vec3 dir = normalize(sight);
      vec2 coord = vec2(offset+dir.x*.402,.302+dir.y*.955);
      coord=1.-abs(1.-abs(coord));
      vec3 sky=texture2D(exterior,coord).rgb;
      // Diffuse atmospheric haze and a grazing reflection from the room.
      sky=mix(sky*vec3(.988,1.,1.037),vec3(.84,.91,1.),.18+.11*(1.-dir.z));
      float edge=min(min(frame.x,frame.y),min(1.-frame.x,1.-frame.y));
      gl_FragColor=vec4(sky*(.82+.18*smoothstep(0.,.015,edge)),1.);
    }`,
      }),
  );
  // Clear laminated glass with stronger reflections at a grazing angle.
  const glass = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    extensions: { derivatives: true },
    vertexShader: `
    varying vec3 pos;
    varying vec2 glassUV;
    void main() {
      pos=(modelMatrix*vec4(position,1.)).xyz;
      glassUV=uv;
      gl_Position=projectionMatrix*viewMatrix*vec4(pos,1.);
    }`,
    fragmentShader: `
    varying vec3 pos;
    varying vec2 glassUV;
    void main() {
      vec3 ray=normalize(pos-cameraPosition);
      float fresnel=pow(1.-abs(ray.x),3.);
      vec3 reflected=pos+reflect(ray,vec3(1.,0.,0.))*4.7/max(abs(ray.x),.26);
      float height=reflected.y;
      float col=abs(mod(reflected.z+1.05,2.1)-1.05);
      float mullion=1.-smoothstep(.03,.08,col);
      float light=(1.-smoothstep(.1,.64,abs(height-4.05)))*(1.-smoothstep(.1,.46,col));
      float room=smoothstep(.2,1.1,height)*(1.-smoothstep(3.25,3.8,height));
      float stripe=1.-smoothstep(.01,.15,abs(glassUV.x-.21+glassUV.y*.31));
      vec3 hue=mix(vec3(.49,.63,.71),vec3(.92,.96,1.),room+light);
      float width=max(.001,fwidth(pos.y)*.5);
      float distanceToStripe=min(min(abs(pos.y-1.207)-.071,abs(pos.y-1.317)-.013),abs(pos.y-1.37)-.0065);
      float frost=1.-smoothstep(-width,width,distanceToStripe);
      float alpha=.065+fresnel*.32+room*.036+mullion*.06+light*.21+stripe*.035;
      gl_FragColor=vec4(mix(hue*(1.-mullion*.65),vec3(.91,.96,.98),frost),mix(alpha,.55,frost));
    }`,
  });

  glass.forceSinglePass = true;
  const trim = 0x30363a,
    zinc = 0x7a8083,
    aluminum = 0xbec6cc;
  function ceiling(p, x, z, a, b) {
    const hallway = p === corridor;
    panel(p, x, top, z, a, b, hallway ? hallTiles : officeTiles).rotation.x = pi / 2;
    // Flush metallic louvers, a dark gasket, and a diffused lens.
    for (const row of [-1, 1])
      for (const sign of hallway ? [0] : [-1, 1]) {
        const xx = x + sign * a * 0.24,
          zz = z + row * b * 0.25;
        box(p, xx, 4.19, zz, 1.84, 0.056, 0.84, trim);
        box(p, xx, 4.156, zz, 1.79, 0.026, 0.785, aluminum);
        box(p, xx, 4.139, zz, 1.729, 0.021, 0.727, luminous(0xf9fbff));
      }
  }
  function write(c, text, x, y, px, color, limit, center = false) {
    c.fillStyle = color;
    c.font = "bold " + px + "px Arial, sans-serif";
    c.textAlign = center ? "center" : "left";
    c.fillText(text, x, y, limit);
  }
  function doorTag(r) {
    const draw = (c, w, h) => {
      c.fillStyle = gradient(c, h, ["#373f49", "#1f2530", "#151c26"]);
      c.fillRect(0, 0, w, h);
      c.fillStyle = "#ffffff25";
      c.fillRect(0, 0, w, 2);
      c.fillStyle = r.color;
      c.fillRect(193, 33, 6, 98);
      write(c, r.number, 96, 114, 92, r.color, 120, true);
      write(c, r.name.toUpperCase(), 710, 112, 81, "#f7f9ff", 932, true);
    };
    if (!r.sign) r.sign = finish(1280, 164, draw);
    else {
      const image = r.sign.map.image;
      draw(image.getContext("2d"), image.width, image.height);
      r.sign.map.needsUpdate = true;
    }
    return r.sign;
  }
  function wallWindow(p, x, a, material) {
    box(p, x, 2.11, 0.074, a + 0.14, 3.39, 0.134, trim);
    panel(p, x, 2.11, 0.155, a, 3.26, material);
    const panes = Math.ceil(a / 1.87);
    for (let i = 0; i <= panes; i++) {
      const xx = x + a * (i / panes - 0.5);
      box(p, xx, 2.11, 0.191, 0.047, 3.26, 0.089, trim);
      box(p, xx - 0.016, 2.11, 0.238, 0.009, 3.26, 0.005, zinc);
    }
    box(p, x, 1.048, 0.188, a, 0.034, 0.067, trim);
    box(p, x, 0.44, 0.15, a + 0.175, 0.07, 0.41, 0x716759);
    box(p, x, 3.765, 0.187, a + 0.16, 0.127, 0.164, 0x736e68);
    for (let i = 0; i < 4; i++) box(p, x, 3.66 - i * 0.042, 0.224, a, 0.022, 0.075, 0xbab3a2);
  }
  function facade(r) {
    const p = r.frame,
      face = 0x202632;
    box(p, 0, 3.69, 0, bay, 1.07, 0.18, face);
    box(p, 0, 4.145, 0.119, bay, 0.09, 0.08, trim);
    box(p, 0, 4.09, 0.1, bay, 0.022, 0.067, zinc);
    box(p, 0, 3.206, 0.109, bay, 0.089, 0.09, zinc);
    box(p, 0, 3.177, 0.114, bay, 0.022, 0.104, luminous(0xedf3f7));
    panel(p, 0, 3.678, 0.114, 5.405, 0.692, doorTag(r));
    box(p, 0, 0.009, 0, 2.87, 0.018, 0.26, trim);
    box(p, 0, 0.022, 0.012, 2.84, 0.009, 0.15, zinc);
    for (const s of [-1, 1]) {
      const mid = s * 2.84;
      box(p, mid, 0.097, 0, 2.74, 0.194, 0.14, trim);
      box(p, mid, 0.171, 0.074, 2.74, 0.013, 0.042, zinc);
      const pane = panel(p, mid, 1.684, 0, 2.63, 2.988, glass);
      pane.renderOrder = 1;
      for (const x of [1.454, 4.117]) {
        box(p, s * x, 1.613, 0, 0.119, 3.226, 0.16, trim);
        box(p, s * (x - 0.046), 1.627, 0.084, 0.016, 3.056, 0.01, zinc);
        box(p, s * x, 1.627, 0.087, 0.035, 3.056, 0.01, 0x252b2e);
        if (x > 4) box(p, s * x, 3.681, 0.105, 0.045, 0.899, 0.033, zinc);
      }
      // Pull rails on either side of the open passage.
      for (const y of [0.881, 2.142]) {
        box(p, s * 1.635, y, 0.038, 0.087, 0.073, 0.179, zinc);
        box(p, s * 1.635, y, -0.02, 0.126, 0.113, 0.037, trim);
      }
      tube(p, s * 1.635, 1.513, 0.133, 0.044, 1.356, aluminum);
      tube(p, s * 1.635, 1.513, -0.078, 0.044, 1.356, trim);
      for (let i = 0; i < 6; i++) box(p, s * (2.959 + i * 0.13), 3.68, 0.104, 0.015, 0.686, 0.036, zinc);
    }
    const lock = group(p, 1.449, 1.44, 0.113);
    box(lock, 0, 0, 0, 0.217, 0.321, 0.077, 0x171b20);
    box(lock, 0, 0.118, 0.041, 0.135, 0.011, 0.015, luminous(r.color));
    for (let j = 0; j < 3; j++) box(lock, 0, -0.011 - j * 0.048, 0.04, 0.116, 0.014, 0.019, zinc);
    panel(p, 0, 3.71, -0.109, 2.38, 0.595, board).rotation.y = pi;
  }
  // A folded, tapered blade with a curved central vein. Reusing the same indexed
  // geometry keeps the large planters lighter than modelling leaves as ellipsoids.
  function makeBlade() {
    const geo = new T.BufferGeometry(),
      coords = [],
      indices = [],
      colors = [];
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const w = 0.003 + 0.096 * Math.sin(pi * t) ** 0.7;
      const y = t * 1.54 - 0.415 * t ** 3;
      for (const a of [-1, 0, 1]) {
        coords.push(t * (0.18 + 0.43 * t), y + (a === 0 ? -0.28 * w : 0), a * w);
        const v = 0.48 + 0.81 * t + (a === 0 ? 0.16 : 0);
        colors.push(0.97 * v, v, v * 0.89);
      }
      const q = i * 3;
      if (i > 0) indices.push(q - 3, q, q - 2, q, q + 1, q - 2, q - 2, q + 1, q - 1, q + 1, q + 2, q - 1);
    }
    geo.setAttribute("position", new T.Float32BufferAttribute(coords, 3));
    geo.setAttribute("color", new T.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }
  const blade = makeBlade();
  const planter = new T.CylinderGeometry(0.314, 0.252, 0.666, 28);
  const leaves = [0x68834a, 0x2a5538, 0x4d7543, 0x3e6a39].map(
    (color) =>
      new T.MeshLambertMaterial({
        color,
        vertexColors: true,
        side: T.DoubleSide,
      }),
  );
  function greenery(p, x, y, z, size) {
    const g = group(p, x, y, z);
    g.scale.setScalar(size);
    shadow(g, 0, 0.023, 0, 1.61, 1.59);
    solid(g, planter, 0xcccac1, 0, 0.376, 0, 1, 1, 1);
    tube(g, 0, 0.04, 0, 0.48, 0.08, trim);
    tube(g, 0, 0.735, 0, 0.63, 0.059, 0xe9e4d8);
    tube(g, 0, 0.768, 0, 0.572, 0.01, 0x302621);
    const rng = randomSequence(Math.floor((x + z + 20) * 109));
    for (let i = 0; i < 29; i++) {
      const g2 = group(g, 0, 0.764, 0);
      g2.rotation.y = i * 2.399 + 0.6;
      const tilt = 1.01 * (i / 28) - 0.38;
      const leaf = solid(
        g2,
        blade,
        leaves[i % 4],
        0.01,
        0,
        0,
        0.78 + rng() * 0.25,
        1.23 - i * 0.021,
        0.91 + rng() * 0.45,
      );
      leaf.rotation.z = -tilt;
      leaf.rotation.x = rng() * 0.28 - 0.14;
    }
  }
  function sideBench(r, sign) {
    const p = group(r.frame, sign * 3.52, 0, -2.86);
    p.rotation.y = (-sign * pi) / 2;
    shadow(p, 0, 0.018, 0, 3.98, 2.18);
    rounded(p, 0, 0.334, 0, 3.31, 0.58, 1.074, 0.13, ink);
    rounded(p, 0, 0.855, -0.407, 3.31, 1.124, 0.279, 0.126, 0x434854);
    for (const s of [-1, 1]) {
      rounded(p, s * 1.486, 0.59, 0, 0.322, 0.841, 1.16, 0.133, 0x434854);
      rounded(p, s * 0.647, 0.696, 0.135, 1.267, 0.293, 0.862, 0.121, 0x555e6c);
      const cushion = rounded(
        p,
        s * 0.928,
        1.068,
        -0.082,
        0.657,
        0.65,
        0.237,
        0.101,
        s < 0 ? r.color : white,
      );
      cushion.rotation.z = s * 0.27;
      cushion.rotation.x = -0.18;
    }
    r.blocks.push([sign * 3.52, -2.86, 0.835, 1.918]);
  }
  // Quarter-sawn veneer and contact darkening around each cabinet door.
  const oakFace = texture(256, 208, (c, w, h) => {
    const rand = randomSequence(577);
    c.fillStyle = gradient(c, h, ["#704832", "#987658", "#947256", "#805e46", "#694a37"]);
    c.fillRect(0, 0, w, h);
    for (let i = 0; i < 255; i++) {
      c.strokeStyle = rand() > 0.4 ? "#442f2031" : "#dfc7b039";
      c.lineWidth = 0.3 + 0.71 * rand();
      c.beginPath();
      c.moveTo(i, 0);
      c.bezierCurveTo(i + 5, 52, i - 4, 167, i + rand() * 4, h);
      c.stroke();
    }
    shadeSides(c, w, h, 0.3);
    grain(c, w, h, 8);
  });
  function cabinet(r, side) {
    const p = group(r.frame, side * 3.55, 0, -3.09);
    p.rotation.y = (-side * pi) / 2;
    shadow(p, 0, 0.014, 0, 3.85, 1.9);
    box(p, 0, 0.101, 0, 3.167, 0.2, 0.796, trim);
    box(p, 0, 0.574, 0, 3.31, 0.891, 0.869, 0x503b32);
    box(p, 0, 1.065, 0, 3.403, 0.084, 0.974, 0x51453e);
    box(p, 0, 1.036, 0.487, 3.402, 0.013, 0.009, zinc);
    for (let i = -1; i <= 1; i++) {
      const x = i * 1.088;
      panel(p, x, 0.569, 0.452, 1.077, 0.868, oakFace);
      box(p, x, 0.919, 0.466, 0.398, 0.038, 0.052, trim);
      box(p, x, 0.939, 0.467, 0.401, 0.007, 0.057, aluminum);
    }
    r.blocks.push([side * 3.55, -3.09, 0.755, 1.943]);
    return p;
  }
  function roomProps(r) {
    const p = r.frame;
    // The furniture has its own footprint in the collision map.
    for (const s of [-1, 1]) {
      greenery(p, s * 3.419, 0.01, -5.992, s === 1 ? 1.211 : 1.025);
      r.blocks.push([s * 3.419, -5.992, 0.72, 0.755]);
    }
    sideBench(r, -1);
    const shelf = cabinet(r, 1);
    const left = group(p, -4.063, 0, -3.222);
    left.rotation.y = pi / 2;
    const right = group(p, 4.063, 0, -3.222);
    right.rotation.y = -pi / 2;
    wallWindow(left, 0, 4.94, skylines[(r.index + 1) % 3]);
    if (r.id === "operations") {
      for (const x of [-0.99, 0, 0.99]) {
        box(shelf, x, 2.069, 0, 0.918, 1.943, 0.666, navy);
        for (let i = 0; i < 7; i++) {
          const y = 1.298 + i * 0.238;
          box(shelf, x, y, 0.345, 0.804, 0.19, 0.06, ink);
          box(shelf, x - 0.103, y, 0.386, 0.453, 0.044, 0.038, steel);
          box(shelf, x + 0.239, y, 0.386, 0.097, 0.044, 0.038, luminous(i % 3 ? r.color : 0xffca76));
        }
      }
    } else if (r.id === "research") {
      bookshelf(right, 0.173, 2.02, 0.29);
      bookshelf(right, -0.203, 2.91, 0.29);
      greenery(shelf, -0.876, 1.115, 0.008, 0.459);
      for (let i = 0; i < 4; i++)
        box(shelf, 0.794, 1.178 + i * 0.123, 0, 0.755, 0.117, 0.52, [white, steel, wood, r.color][i]);
    } else if (r.id === "product") {
      // Samples and prototypes on a low plinth.
      for (let i = -1; i <= 1; i++) {
        const y = 1.241 + 0.157 * (i + 1);
        tube(shelf, i, y, 0, 0.702, 2 * (y - 1.108), ink);
        const height = 2 * y - 1.108;
        tube(shelf, i, height, 0, 0.72, 0.037, luminous(r.color));
        if (i === 0) ball(shelf, i, height + 0.356, 0, 0.702, 0.702, 0.702, r.color);
        else if (i === 1)
          rounded(shelf, i, height + 0.329, 0, 0.532, 0.57, 0.531, 0.056, 0xff9b65).rotation.y = 0.52;
        else tube(shelf, i, height + 0.321, 0, 0.57, 0.642, 0x5dcbb3);
      }
      bookshelf(right, 0.074, 2.739, 0.28);
    } else {
      greenery(shelf, 1.08, 1.115, 0, 0.617);
      for (let i = 0; i < 3; i++) {
        box(shelf, -1.16 + i * 0.29, 1.361, 0, 0.261, 0.509, 0.487, [ink, steel, r.color][i]);
        box(shelf, -1.16 + i * 0.29, 1.418, 0.25, 0.161, 0.079, 0.021, white);
      }
      if (r.id === "growth") {
        box(right, 0, 2.612, 0.074, 3.35, 1.41, 0.073, ink);
        panel(right, 0, 2.612, 0.144, 3.283, 0.811, board);
        box(right, 0, 1.923, 0.173, 3.338, 0.046, 0.052, luminous(r.color));
      } else
        for (let i = 0; i < 3; i++) {
          const x = (i - 1) * 1.013;
          box(right, x, 2.623, 0.074, 0.944, 1.562, 0.073, ink);
          box(right, x, 2.623, 0.119, 0.832, 1.451, 0.02, white);
          box(right, x, 2.623, 0.142, 0.714, 1.33, 0.018, [0x476697, r.color, 0x493f71][i]);
          const disc = tube(right, x, 2.938 - i * 0.238, 0.165, 0.531, 0.025, [0xf6b452, ink, r.color][i]);
          disc.rotation.x = pi / 2;
          box(right, x, 2.136, 0.166, 0.399, 0.033, 0.021, white);
        }
    }
  }
  function interiorRoom(r) {
    const p = r.frame;
    const back = group(p, 0, 0, -depth);
    box(back, 0, top / 2, 0, bay, top, 0.145, ink);
    floorPanel(p, 0, -depth / 2, bay, depth, veneer);
    floorPanel(p, 0, -depth / 2, bay, depth, vignette, 0.01);
    ceiling(p, 0, -depth / 2, bay, depth);
    for (const s of [-1, 1]) {
      const wall = group(p, (s * bay) / 2, 0, -depth / 2);
      wall.rotation.y = (-s * pi) / 2;
      box(wall, 0, top / 2, 0, depth, top, 0.137, ink);
      panel(wall, 0, top / 2, 0.075, depth, top, cloth);
      box(wall, 0, 0.125, 0.084, depth, 0.25, 0.066, ink);
      box(wall, 0, 4.061, 0.168, depth, 0.288, 0.204, ink);
      box(wall, 0, 3.951, 0.277, depth, 0.038, 0.026, luminous(0xfff7ec));
    }
    panel(back, 0, top / 2, 0.09, bay, top, walnut);
    box(back, 0, 4.004, 0.169, bay, 0.036, 0.071, luminous(0xffecd3));
    if (r.kind === "project") {
      const m = finish(1440, 720, () => {});
      r.screen = m;
      rounded(back, 0, 2.265, 0.237, 5.92, 3.044, 0.156, 0.073, ink);
      panel(back, 0, 2.265, 0.321, 5.75, 2.875, m);
      box(back, 0, 0.663, 0.198, 5.816, 0.038, 0.087, luminous(r.color));
      rounded(p, 0, 0.018, -3.55, 4.9, 0.03, 4.76, 0.014, 0x364763);
      const hit = new T.Mesh(boxGeo, mat(white));
      hit.position.copy(p.localToWorld(new T.Vector3(0, 2.265, -depth + 0.321)));
      hit.scale.set(0.16, 3.04, 5.92);
      r.hit = hit;
      hit.userData.slug = r.id;
      hit.updateMatrixWorld();
      boardHits.push(hit);
    } else {
      wallWindow(back, 0, 6.33, skylines[r.index % 3]);
    }
    roomProps(r);
    facade(r);
  }
  function roomList(agents, projects) {
    const ids = ["growth", "research", "sales", "product", "operations"];
    const rank = (agent) => (ids.includes(agent.slug) ? ids.indexOf(agent.slug) : ids.length);
    const sorted = agents.slice().sort((a, b) => rank(a) - rank(b));
    const entries = sorted.map((a) => ({
      id: a.slug,
      name: a.name,
      kind: "department",
      color: a.color,
    }));
    projects.slice(0, 3).forEach((p, i) =>
      entries.push({
        id: "project:" + p.id,
        name: p.name,
        kind: "project",
        color: ["#a7a0ff", "#74e2ea", "#ffd980"][i],
      }),
    );
    return entries;
  }
  function wallReport(room, project) {
    const tasks = project.tasks || [];
    const key = JSON.stringify(tasks.slice(0, 5).map((t) => [t.code, t.title, t.status])) + tasks.length;
    if (room.screenKey === key) return;
    room.screenKey = key;
    const c = room.screen.map.image.getContext("2d");
    c.fillStyle = gradient(c, 720, ["#283858", "#121a2e"]);
    c.fillRect(0, 0, 1440, 720);
    c.fillStyle = room.color;
    c.fillRect(0, 0, 1440, 14);
    write(c, "PROJECT    /    " + room.number, 64, 85, 37, room.color, 900);
    write(c, room.name, 62, 170, 75, "#fafbff", 1280);
    write(c, tasks.length + (tasks.length === 1 ? " TASK" : " TASKS"), 1224, 85, 35, room.color, 183);
    if (!tasks.length) write(c, "No tasks yet", 66, 333, 55, "#c8d4f1", 1280);
    for (const [i, t] of tasks.slice(0, 5).entries()) {
      const y = 231 + i * 91;
      c.fillStyle = "#8595ba2f";
      c.fillRect(56, y - 13, 1328, 2);
      write(c, t.code || "—", 67, y + 40, 33, room.color, 157);
      write(c, t.title.length > 45 ? t.title.slice(0, 43) + "…" : t.title, 257, y + 40, 36, "#f2f5ff", 821);
      write(
        c,
        t.status.replaceAll("_", " ").toUpperCase(),
        1117,
        y + 40,
        32,
        t.status === "done" ? "#6ae0b6" : t.status === "blocked" ? "#ff9678" : "#ffcf85",
        252,
      );
    }
    room.screen.map.needsUpdate = true;
  }
  // Floor changes can often reuse the same GPU buffers and canvas textures.
  // Only four department IDs select custom furniture in interiorRoom.
  const decor = (id) => (["growth", "operations", "research", "product"].includes(id) ? id : "");
  function buildGallery(entries) {
    if (
      corridor &&
      entries.length === rooms.length &&
      entries.every((e, i) => {
        const r = rooms[i];
        return r.kind === e.kind && r.color === e.color && decor(r.id) === decor(e.id);
      })
    ) {
      entries.forEach((entry, i) => {
        const r = rooms[i];
        if (entry.name === r.name && entry.id === r.id) return;
        Object.assign(r, entry);
        if (r.hit) r.hit.userData.slug = r.id;
        r.screenKey = undefined;
        doorTag(r);
      });
      return;
    }
    gallery.traverse(releaseBatch);
    gallery.clear();
    galleryMaterials.forEach((m) => {
      m.map.dispose();
      m.dispose();
    });
    galleryMaterials = [];
    boardHits = [];
    const rows = Math.max(1, Math.ceil(entries.length / 2));
    halfLength = (rows * bay) / 2;
    rooms = entries.map((entry, index) => {
      const side = index % 2 ? 1 : -1;
      const z = halfLength - (Math.floor(index / 2) + 0.5) * bay;
      const frame = group(gallery, side * halfHall, 0, z);
      frame.rotation.y = (-side * pi) / 2;
      return {
        ...entry,
        index,
        number: String(index + 1).padStart(2, "0"),
        frame,
        z,
        side,
        blocks: [],
      };
    });
    rooms.forEach((room) => {
      interiorRoom(room);
      batch(room.frame);
      const x = room.side * halfHall,
        z = room.z;
      room.bounds = new T.Box3(
        new T.Vector3(Math.min(x, x + room.side * depth) - 0.24, -0.2, z - bay / 2 - 0.15),
        new T.Vector3(Math.max(x, x + room.side * depth) + 0.24, top + 0.2, z + bay / 2 + 0.15),
      );
      room.opening = new T.Box3(
        new T.Vector3(x - 0.23, 0, z - bay / 2),
        new T.Vector3(x + 0.23, top, z + bay / 2),
      );
    });
    corridor = group(gallery);
    for (let i = 0; i < rows; i++) {
      const z = halfLength - (i + 0.5) * bay;
      floorPanel(corridor, 0, z, halfHall * 2, bay, stone);
      ceiling(corridor, 0, z, halfHall * 2, bay);
      for (let s of [-1, 1]) {
        const x = s * 1.82;
        box(corridor, x, 4.137, z, 0.183, 0.156, bay, trim);
        box(corridor, x, 4.049, z, 0.07, 0.012, bay, luminous(0xf8fcff));
        box(corridor, s * 2.34, 4.112, z, 0.32, 0.216, bay, trim);
        box(corridor, s * 2.307, 3.998, z, 0.093, 0.012, bay, luminous(0xffe4c4));
      }
      if (!rooms[i * 2 + 1]) {
        const g = group(corridor, halfHall, 0, z);
        g.rotation.y = -pi / 2;
        box(g, 0, top / 2, 0, bay, top, 0.112, ink);
        wallWindow(g, 0, 7.32, skylines[2]);
      }
    }
    for (const s of [-1, 1]) {
      const end = group(corridor, 0, 0, s * halfLength);
      end.rotation.y = s > 0 ? pi : 0;
      box(end, 0, top / 2, 0, halfHall * 2, top, 0.112, ink);
      wallWindow(end, 0, 4.51, skylines[1]);
      box(end, 0, 3.055, 0.25, 3.62, 0.998, 0.126, ink);
      panel(end, 0, 3.055, 0.317, 3.512, 0.878, board);
      for (const sign of [-1, 1]) greenery(end, sign * 1.993, 0, 0.52, 0.79);
    }
    batch(corridor);
    freeze(gallery);
  }
  function arrangeDesks() {
    for (const [i, d] of desks.entries()) {
      const room = rooms.find((r) => r.id === d.slug);
      // Place monitors away from the approach down the corridor. The local
      // reflection must not mirror the words on either side of the display.
      const facing = walking ? room.side : 1;
      d.room = room;
      d.root.matrixAutoUpdate = true;
      d.root.scale.x = facing;
      d.faces.forEach((f) => (f.scale.x = 1.205 * facing));
      d.root.rotation.y = walking ? room.frame.rotation.y : 0;
      if (walking) d.root.position.copy(room.frame.localToWorld(new T.Vector3(0, 0, -3.987)));
      else d.root.position.set(seats[i][0], 0, seats[i][1]);
      d.x = d.root.position.x;
      d.z = d.root.position.z;
      d.anchor.copy(d.root.localToWorld(new T.Vector3(0.16, 2.83, -0.36)));
      d.target.position.copy(d.root.localToWorld(new T.Vector3(0, 1.26, 0.117)));
      d.target.rotation.y = d.root.rotation.y;
      const center = d.root.localToWorld(new T.Vector3(0.16, 0, -0.425));
      d.seat = {
        x: center.x,
        z: center.z,
        yaw: d.root.rotation.y,
        seated: 1,
        speed: 0,
        stride: 0,
        speaking: 0,
        listening: 0,
        document: 0,
      };
      d.pose = d.seat;
      d.target.updateMatrixWorld();
      d.root.updateMatrixWorld(true);
      d.root.matrixAutoUpdate = false;
      d.stationary.matrixWorldAutoUpdate = false;
    }
    if (walking) {
      motion.reset(rooms, desks);
      for (const e of queued.splice(0)) motion.dispatch(e);
    }
    renderer.shadowMap.needsUpdate = true;
  }
  function roomAt(p) {
    if (Math.abs(p.x) <= halfHall) return;
    return rooms.find((r) => r.side * p.x > 0 && Math.abs(p.z - r.z) < bay / 2);
  }
  function insideCampus(p) {
    const x = Math.abs(p.x),
      z = Math.abs(p.z);
    if (z > halfLength - 0.49) return false;
    if (x < halfHall - 0.28) return x < 1.35 || z < halfLength - 1.165;
    if (x > halfHall + depth - 0.54) return false;
    const r = rooms.find((q) => q.side * p.x > 0 && Math.abs(p.z - q.z) < bay / 2 - 0.32);
    if (!r) return false;
    const a = r.side * (p.z - r.z),
      b = halfHall - x;
    if (b > -0.33) return Math.abs(a) < 1.14;
    if (r.kind === "department" && Math.abs(a) < 1.897 && b > -5.201 && b < -2.525) return false;
    return !r.blocks.some(([x, z, w, h]) => Math.abs(a - x) < w && Math.abs(b - z) < h);
  }
  function roomView(id) {
    const entry = rooms.find((r) => r.id === id);
    const doorway = rooms.find((r) => "door:" + r.id === id);
    if (entry) {
      eye.position.copy(
        entry.frame.localToWorld(
          new T.Vector3(
            entry.kind === "project" ? 0 : 0.38 * entry.side,
            1.81,
            entry.kind === "project" ? -2.107 : -0.625,
          ),
        ),
      );
      heading = entry.frame.rotation.y + (entry.kind === "project" ? 0 : 0.109 * entry.side);
      tilt = entry.kind === "project" ? 0.068 : -0.091;
    } else if (doorway) {
      eye.position.set(-doorway.side * 1.37, 1.826, doorway.z);
      heading = doorway.frame.rotation.y;
      tilt = 0.032;
    } else {
      eye.position.set(1.25, 1.852, halfLength - 0.635);
      heading = 0.516;
      tilt = -0.014;
    }
    previous.copy(eye.position);
    lastRoom = undefined;
  }
  function roomVisible(id) {
    const room = rooms.find((r) => r.id === id);
    if (!room) return false;
    const p = eye.position;
    if (Math.abs(p.x) > halfHall) return roomAt(p) === room;
    // Project the ray from the eye to the target onto the front wall.
    const offset = halfHall - room.side * p.x;
    const distance = room.kind === "project" ? depth - 0.321 : 3.987;
    return (Math.abs(p.z - room.z) * distance) / (offset + distance) < 1.35;
  }
  const getRooms = () => rooms.map(({ id, name, kind, number }) => ({ id, name, kind, number }));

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
    rounded(stationary, 0, 0.919, 0.508, 3.36, 0.165, 1.37, 0.078, 0x785841);
    floorPanel(stationary, 0, 0.508, 3.24, 1.248, oakFace, 1.003);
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
    const faces = [
      panel(monitor, 0, 0.637, 0.062, 1.205, 0.755, display),
      panel(monitor, 0, 0.637, -0.062, 1.205, 0.755, display),
    ];
    faces[1].rotation.y = pi;
    // Small mug, handle, book and a succulent.
    tube(stationary, 1.009, 1.133, 0.738, 0.235, 0.251, color);
    tube(stationary, 1.009, 1.261, 0.738, 0.192, 0.009, 0x4a2e31);
    const handle = new T.Mesh(new T.TorusGeometry(0.071, 0.022, 6, 12), mat(color));
    stationary.add(handle);
    handle.position.set(1.134, 1.144, 0.738);
    greenery(stationary, 1.369, 1.006, 0.266, 0.285);
    const notebook = box(stationary, 1.373, 1.045, 0.849, 0.293, 0.063, 0.435, white);
    notebook.rotation.y = -0.18;
    // The chair moves independently so an actor can stand and leave.
    const body = group(root, 0.16, 0, -0.425);
    tube(body, 0, 0.277, 0, 0.169, 0.392, steel);
    for (let i = 0; i < 5; i++) {
      const foot = group(body);
      foot.rotation.y = i * pi * 0.4;
      box(foot, 0, 0.159, 0.245, 0.065, 0.073, 0.53, ink);
      ball(foot, 0, 0.112, 0.48, 0.116, 0.118, 0.116, navy);
    }
    rounded(body, 0, 0.565, 0, 1.09, 0.233, 0.92, 0.107, ink);
    rounded(body, 0, 1.092, -0.391, 1.108, 1.192, 0.304, 0.144, ink);
    rounded(body, 0, 1.186, -0.281, 0.919, 0.912, 0.238, 0.116, 0x333d50);
    const actor = team.make(item.slug, index);
    actor.person.traverse((m) => m.layers.enable(castLayer));
    scene.add(actor.person);
    const contact = new T.Mesh(boxGeo, mat(ink));
    contact.userData.slug = item.slug;
    contact.scale.set(0.87, actor.height, 0.69);
    actorHits.push(contact);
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
    label.onclick = () => onInspect(label.dataset.agent);
    container.append(label);
    labels.push(label);
    return {
      root,
      target,
      stationary,
      faces,
      slug: item.slug,
      x,
      z,
      label,
      chair: body,
      actor,
      contact,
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
    // Keep the 3D display legible. The full assignment lives in the inspector.
    c.fillStyle = "#171e34";
    c.fillRect(0, 0, 512, 320);
    c.fillStyle = a.color;
    c.fillRect(0, 0, 512, 7);
    write(c, a.short, 30, 62, 32, a.color, 430);
    const parts = s.split(" · ");
    const code = parts.length > 1 ? parts[0] : "";
    let label = parts.slice(parts.length > 2 ? 2 : 1).join(" · ") || parts[1] || s;
    c.font = "bold 27px Arial, sans-serif";
    c.fillStyle = "#eef1ff";
    for (let line = 0; line < 2 && label; line++) {
      let n = label.length;
      while (n > 1 && c.measureText(label.slice(0, n) + (n < label.length ? "…" : "")).width > 445) n--;
      const space = label.lastIndexOf(" ", n);
      if (n < label.length && space > 0 && line === 0) n = space;
      c.fillText(label.slice(0, n) + (n < label.length && line === 1 ? "…" : ""), 31, 131 + line * 39, 448);
      label = label.slice(n).trimStart();
    }
    c.fillStyle = "#303850";
    c.fillRect(30, 227, 452, 2);
    c.fillStyle = a.active ? "#6cf3b6" : "#a2acbf";
    c.beginPath();
    c.arc(39, 272, 8, 0, 2 * pi);
    c.fill();
    c.font = "bold 22px Arial, sans-serif";
    c.fillText(a.state, 60, 279, 225);
    if (code) {
      c.textAlign = "right";
      c.fillText(code, 480, 279, 165);
      c.textAlign = "left";
    }
    d.display.map.needsUpdate = true;
  }
  function update(people, current, projects = []) {
    const entries = roomList(people, projects),
      layout = JSON.stringify(entries);
    const changed = layout !== layoutKey;
    if (changed) {
      if (directing) finishTour();
      buildGallery(entries);
      layoutKey = layout;
      if (walking) {
        focus = lastAim = null;
        onAim();
        roomView();
      }
    }
    for (const project of projects.slice(0, 3)) {
      const room = rooms.find((r) => r.id === "project:" + project.id);
      if (room) wallReport(room, project);
    }
    const sig = JSON.stringify(people.map((a, i) => [team.roleFor(a.slug, i), a.color]));
    if (sig !== signature) {
      labels.forEach((el) => el.remove());
      labels = [];
      hits.length = actorHits.length = 0;
      desks.forEach((d) => d.actor.dispose());
      desks.forEach((d) => {
        d.display.map.dispose();
        d.display.dispose();
      });
      furniture.traverse(releaseBatch);
      furniture.clear();
      desks = people.map(workstation);
      // Keep each chair and monitor attached to the same desk in both layouts.
      for (const d of desks) {
        batch(d.stationary);
        batch(d.chair);
      }
      renderer.shadowMap.needsUpdate = true;
      signature = sig;
      arrangeDesks();
    } else if (changed) {
      desks.forEach((d, i) => {
        d.slug = d.label.dataset.agent = d.contact.userData.slug = d.target.userData.slug = people[i].slug;
        d.action = d.info = undefined;
      });
      arrangeDesks();
    }
    selected = current;
    desks.forEach((d, i) => {
      const a = people[i];
      if (d.short !== a.short) {
        d.label.textContent = a.short;
        d.action = d.info = undefined;
      }
      screen(d, a);
      d.active = a.active;
      d.short = a.short;
      d.label.classList.toggle("active", !!a.active);
      d.label.classList.toggle("selected", d.slug === selected);
      d.label.title = a.name + " · " + a.state + (a.info ? " · " + a.info : "");
    });
    dirty = true;
  }

  // A moving colleague can be inspected in the corridor or through an open door.
  function canSee(pos) {
    const distance = pos.distanceTo(eye.position);
    if (distance > 12) return false;
    for (let j = 0.18; j < distance - 0.1; j += 0.18) {
      center.lerpVectors(eye.position, pos, j / distance);
      if (Math.abs(center.x) > halfHall) {
        const r = roomAt(center);
        if (
          !r ||
          Math.abs(center.z - r.z) > bay / 2 - 0.1 ||
          (Math.abs(center.x) < halfHall + 0.15 && Math.abs(center.z - r.z) > 1.345)
        )
          return false;
      }
    }
    return true;
  }
  function point(e) {
    const box = canvas.getBoundingClientRect();
    return new T.Vector2(((e.clientX - box.left) / w) * 2 - 1, 1 - ((e.clientY - box.top) / h) * 2);
  }
  function pick(vector) {
    ray.setFromCamera(vector, walking ? eye : iso);
    const objects = walking ? [...hits, ...boardHits].filter((o) => roomVisible(o.userData.slug)) : hits;
    if (walking)
      for (const d of desks) {
        if (d.pose && d.pose.seated < 1 && canSee(d.contact.position)) objects.push(d.contact);
      }
    const hit = ray.intersectObjects(objects, false)[0];
    return hit?.object.userData.slug;
  }
  // Only change internal resolution on sustained frame pressure. Resize never
  // changes CSS pixels, hit targets or the camera's FOV. Keep Auto conservative
  // on HiDPI laptops and expose Native for screenshot or visual comparisons.
  const meter = document.createElement("output");
  meter.className = "frame-meter";
  meter.setAttribute("aria-hidden", "true");
  meter.hidden = true;
  container.append(meter);
  const optionsPanel = document.getElementById("modal");
  const settings = ["auto", "native", "eco"];
  let quality = "auto",
    level = 1;
  try {
    const saved = localStorage.getItem("office.graphics");
    if (settings.includes(saved)) quality = saved;
  } catch {} // Offline files and private windows may disallow storage.
  let frames = 0,
    windowStart = 0,
    pressured = 0,
    headroom = 0,
    lastActiveFrame = 0,
    lastInput = 0;
  function resolution() {
    const maximum = Math.min(devicePixelRatio, 1.8);
    const cap = quality === "eco" ? 875000 : 2350000;
    const ratio =
      quality === "native"
        ? maximum
        : Math.min(quality === "eco" ? 1 : 1.5, maximum, Math.sqrt(cap / Math.max(1, w * h))) * level;
    if (Math.abs(renderer.getPixelRatio() - ratio) > 0.001) renderer.setPixelRatio(ratio);
  }
  function observeFrames(t, interactive) {
    const continuous = interactive && lastActiveFrame > 0 && t - lastActiveFrame < 0.35;
    if (!continuous) {
      frames = 0;
      windowStart = t;
    }
    lastActiveFrame = interactive ? t : 0;
    if (!interactive) {
      if (!meter.hidden) meter.textContent = "Idle  ·  " + canvas.width + " × " + canvas.height;
      return;
    }
    if (!continuous) return;
    frames++;
    const elapsed = t - windowStart;
    if (elapsed < 0.72) return;
    const fps = frames / elapsed;
    if (!meter.hidden)
      meter.textContent =
        Math.round(fps) + " fps  ·  " + canvas.width + " × " + canvas.height + "  ·  " + quality;
    frames = 0;
    windowStart = t;
    if (quality === "native") return;
    const floor = quality === "eco" ? 0.62 : 0.72;
    pressured = fps < 48 ? pressured + 1 : 0;
    headroom = fps > 57 ? headroom + 1 : 0;
    let next = level;
    if (pressured >= 2) next = Math.max(floor, level - 0.1);
    else if (headroom >= 6) next = Math.min(1, level + 0.08);
    if (Math.abs(next - level) > 0.001) {
      pressured = headroom = 0;
      level = next;
      resolution();
    }
  }
  function syncOptions() {
    const option = optionsPanel.querySelector("#render-quality"),
      toggle = optionsPanel.querySelector("#render-meter");
    if (option) option.value = quality;
    if (toggle) toggle.checked = !meter.hidden;
  }
  new MutationObserver(syncOptions).observe(optionsPanel, {
    attributes: true,
    attributeFilter: ["open"],
    childList: true,
    subtree: true,
  });
  optionsPanel.addEventListener("change", (e) => {
    if (e.target.id === "render-quality" && settings.includes(e.target.value)) {
      quality = e.target.value;
      level = quality === "eco" ? 0.85 : 1;
      pressured = headroom = 0;
      try {
        localStorage.setItem("office.graphics", quality);
      } catch {}
      resolution();
    } else if (e.target.id === "render-meter") {
      meter.hidden = !e.target.checked;
    } else return;
    dirty = true;
  });
  if (quality === "eco") level = 0.85;
  function wake() {
    if (clock.elapsedTime - lastInput > 12) dirty = true;
    lastInput = clock.elapsedTime;
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      wake();
      dirty = true;
      lastActiveFrame = 0;
    }
  });
  canvas.addEventListener("pointermove", wake, { passive: true });
  canvas.addEventListener("pointerdown", wake, { passive: true });
  window.addEventListener("keydown", wake);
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
    // Keep the desk and the project board legible on portrait screens.
    eye.fov = clamp(T.MathUtils.radToDeg(2 * Math.atan(0.681 / eye.aspect)), 68, 108);
    eye.updateProjectionMatrix();
    dirty = true;
  }
  new ResizeObserver(() => {
    w = Math.max(1, container.clientWidth);
    h = Math.max(1, container.clientHeight);
    resolution();
    renderer.setSize(w, h, false);
    position();
  }).observe(container);
  function setWalk(enter, slug) {
    keys.clear();
    if (directing) finishTour();
    const switching = walking !== enter;
    walking = enter;
    lastAim = null;
    focus = null;
    lastRoom = undefined;
    world.visible = !walking;
    for (const d of desks) d.root.visible = true;
    gallery.visible = walking;
    renderer.shadowMap.enabled = !walking;
    if (switching) arrangeDesks();
    if (enter) {
      roomView(slug);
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
      if (target) {
        pointed = lastTime;
        onInspect(target);
      }
    }
    pointer = undefined;
  };
  function moveAxis(axis, d) {
    const p = eye.position;
    // Subdivide sprint steps to prevent tunnelling through door frames.
    const steps = Math.ceil(Math.abs(d) / 0.1);
    for (let n = 0; n < steps; n++) {
      const old = p[axis];
      p[axis] += d / steps;
      if (!insideCampus(p)) {
        p[axis] = old;
        break;
      }
    }
  }
  function move(dt) {
    previous.copy(eye.position);
    const pressed = (...codes) => +codes.some((code) => keys.has(code));
    const turn = pressed("ArrowLeft") - pressed("ArrowRight");
    const forward = pressed("KeyW", "ArrowUp") - pressed("KeyS", "ArrowDown");
    const side = pressed("KeyD") - pressed("KeyA");
    heading += turn * 1.83 * dt;
    const step =
      (dt * (pressed("ShiftLeft", "ShiftRight") ? 5.4 : 2.93)) / Math.max(1, Math.hypot(forward, side));
    moveAxis("x", (side * Math.cos(heading) - forward * Math.sin(heading)) * step);
    moveAxis("z", (-forward * Math.cos(heading) - side * Math.sin(heading)) * step);
    const id = roomAt(eye.position)?.id || "hall";
    if (lastRoom !== id) {
      lastRoom = id;
      onRoom(id);
    }
    const distance = Math.hypot(eye.position.x - previous.x, eye.position.z - previous.z);
    stepDistance += distance * 0.78;
    walkAmount +=
      (Math.min(1, distance / Math.max(0.0001, dt * 2.85)) - walkAmount) * (1 - Math.exp(-dt * 12));
    eye.position.y = 1.842 + (reduce ? 0 : 0.026 * walkAmount * Math.sin(8 * stepDistance));
    eye.rotation.set(tilt, heading, reduce ? 0 : walkAmount * 0.006 * Math.sin(4 * stepDistance), "YXZ");
    eye.updateMatrixWorld();
    focus = pick(reticle);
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
      e.target.matches?.("input,textarea,select,[contenteditable]")
    )
      return;
    if (directing && (motionKeys.includes(e.code) || e.code === "KeyE")) finishTour();
    if (walking && motionKeys.includes(e.code)) {
      e.preventDefault();
      keys.add(e.code);
    }
    if (walking && e.code === "KeyE" && focus && !e.repeat) {
      e.preventDefault();
      pointed = lastTime;
      onInspect(focus);
    }
  });
  window.addEventListener("keyup", (e) => keys.delete(e.code));
  window.addEventListener("blur", () => keys.clear());
  function finishTour() {
    if (!directing) return;
    directing = null;
    document.body.classList.remove("following");
    note.hidden = true;
    follow.textContent = "Watch team";
    position();
    roomView();
    for (const d of desks) d.pose = d.seat;
    motion.reset(rooms, desks);
    for (const event of queued.splice(0)) motion.dispatch(event);
    dirty = true;
  }
  function tour(events) {
    if (directing) return finishTour();
    if (!walking || !events.length) return;
    keys.clear();
    motion.reset(rooms, desks);
    directing = window.officeDirector(T, rooms, motion, events, eye.aspect);
    document.body.classList.add("following");
    note.hidden = false;
    follow.textContent = "Stop tour";
    onAim();
    focus = lastAim = null;
    dirty = true;
  }
  let previousEvents;
  function events(list, cursor) {
    const replay = Number.isFinite(cursor);
    const seeking = replay && (cursor < replayClock || cursor - replayClock > 8000);

    if (seeking) {
      queued.length = 0;
      if (walking && !directing) motion.reset(rooms, desks);
    }
    if (replay && !seeking && !directing && walking && replayClock !== undefined) {
      if (cursor !== replayClock && motion.busy()) dirty = true;
      motion.tick((cursor - replayClock) / 1000);
    }
    replaying = replay;
    replayClock = cursor;
    if (list === previousEvents) return;
    previousEvents = list;
    const current = new Set(list.map((e) => e.phase + e.id));
    if (observed && !seeking)
      for (const e of list) {
        if (!observed.has(e.phase + e.id)) {
          if (directing) queued.push(e);
          else if (walking) motion.dispatch(e);
          else if (!replay) {
            queued.push(e);
            if (queued.length > 36) queued.shift();
          }
        }
      }
    observed = current;
  }

  // Occlusion at the solid side walls. Project a conservative bound through
  // the entire glass front, not just the door used for interactions.
  function behindWall(r, x, z, radius) {
    if (!r) return false;
    const gap = halfHall - r.side * eye.position.x;
    const back = x * r.side - halfHall - radius;
    if (back <= 0 || gap < 0) return false;
    const side = Math.abs(eye.position.z - r.z) - bay / 2;
    return side > 0 && side * back > gap * (bay / 2 + Math.abs(z - r.z) + radius);
  }
  function visibility() {
    const area = roomAt(eye.position);
    const hallVisible = !area || frustum.intersectsBox(area.opening);
    corridor.visible = hallVisible;
    for (const room of rooms) {
      const otherSide = !area || room.side !== area.side || Math.abs(eye.position.x) < halfHall + 0.25;
      room.frame.visible = area === room || (hallVisible && otherSide && frustum.intersectsBox(room.bounds));
    }
    for (const d of desks) {
      d.root.visible = d.room.frame.visible && !behindWall(d.room, d.x, d.z, 2);
    }
  }
  function animate() {
    if (!canvas.isConnected) return;
    requestAnimationFrame(animate);
    const delta = clock.getDelta();
    const t = clock.elapsedTime;
    if (document.hidden) return;
    const active = desks.some((d) => d.active);
    const moving =
      walking &&
      (directing ||
        walkAmount > 0.01 ||
        t - pointed < 0.74 ||
        (motion.busy() && (!replaying || document.body.classList.contains("playing"))));
    const interactive = !!(keys.size || moving || pointer?.moved);
    if (interactive || dirty || active) lastInput = t;
    // Don't spend GPU time redrawing an unattended office. This only suspends
    // idle animation. Live work, input and scene changes wake the renderer.
    if (!dirty && !interactive && (reduce || t - lastInput > 12 || t - last < (active ? 0.032 : 0.083)))
      return;
    observeFrames(t, interactive);
    const dt = Math.min(0.15, delta);
    lastTime = t;
    last = t;
    if (walking) {
      if (directing) {
        const view = directing.step(dt);
        if (!view) finishTour();
        else {
          eye.position.copy(view.position);
          eye.lookAt(view.aim);
          eye.updateMatrixWorld();
          const r = roomAt(eye.position)?.id || "hall";
          if (r !== lastRoom) {
            lastRoom = r;
            onRoom(r);
          }
          if (view.fov !== eye.fov) {
            eye.fov = view.fov;
            eye.updateProjectionMatrix();
          }
          stepDistance += view.step;
          walkAmount = Math.min(1, view.step / Math.max(0.01, dt * 1.6));
          if (view.line !== note.lastElementChild.textContent) {
            note.firstElementChild.textContent = view.title;
            note.lastElementChild.textContent = view.line;
          }
        }
      } else {
        if (!replaying) motion.tick(dt);
        move(dt);
      }
    }
    const camera = walking ? eye : iso;
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    if (walking) visibility();
    indicator.visible = false;
    const used = [];
    for (const [i, d] of desks.entries()) {
      const highlighted = d.slug === selected || d.slug === focus;
      const p = (d.pose = (walking && motion.status(d.slug)) || d.seat);
      d.chair.position.z = -0.425 - (1 - p.seated) * 1.04;
      d.contact.position.set(p.x, d.actor.height * 0.5, p.z);
      d.contact.rotation.y = p.yaw;
      d.contact.updateMatrixWorld();
      const onStage =
        !walking ||
        Math.abs(p.x) < halfHall + 0.5 ||
        Math.abs(eye.position.x) < halfHall + 0.4 ||
        roomAt(eye.position) === roomAt(p) ||
        Math.abs(p.z - eye.position.z) < 3.98;
      d.actor.person.visible =
        onStage && (!walking || frustum.intersectsSphere(vol.set(d.contact.position, 1.45)));
      if (
        d.actor.person.visible &&
        walking &&
        p.seated === 1 &&
        (!d.room.frame.visible || behindWall(d.room, p.x, p.z, 0.6))
      )
        d.actor.person.visible = false;
      if (d.actor.person.visible) {
        const focal = h * 0.5 * camera.projectionMatrix.elements[5];
        const size =
          quality === "native"
            ? Infinity
            : (focal * d.actor.height) /
              (walking ? Math.max(0.1, d.contact.position.distanceTo(eye.position)) : 1);
        d.actor.detail(size);
        d.actor.pose(
          p,
          reduce && !moving ? 0 : t,
          d.active,
          highlighted || (directing && !p.peer),
          d.root.scale.x,
        );
      }
      d.anchor.set(p.x, d.actor.height + 0.18 - 0.4 * p.seated, p.z);
      const tag =
        p.speaking > 0.5 ? "Speaking" : p.listening > 0.5 ? "Listening" : p.traveling ? "Walking" : "";
      if (tag !== d.action) {
        d.action = tag;
        d.label.textContent = d.short + (tag ? " · " + tag : "");
      }
      if (highlighted && !walking) {
        indicator.position.set(d.x, 0.081, d.z + 0.12);
        indicator.visible = true;
      }
      if (!(dirty || keys.size || moving || walking)) continue;
      const v = aim.copy(d.anchor).project(camera),
        u = (v.x * 0.5 + 0.5) * w,
        b = (0.5 - v.y * 0.5) * h;
      let hide = Math.abs(v.z) > 1 || u < 30 || u > w - 30 || b < 0 || b > h;
      if (walking && !hide) {
        if (!onStage || !canSee(d.anchor) || (!tag && roomAt(eye.position)?.id !== d.slug)) hide = true;
        if (directing && !tag) hide = true;
      }
      if (walking && !hide) {
        if (used.some(([x, y]) => Math.abs(x - u) < 120 && Math.abs(y - b) < 34)) hide = true;
        else used.push([u, b]);
      }
      if (d.label.hidden !== hide) d.label.hidden = hide;
      if (!hide)
        d.label.style.transform =
          "translate(" + Math.round(u) + "px," + Math.round(b) + "px) translate(-50%,-95%)";
    }
    renderer.render(scene, camera);
    if (walking) {
      const pulse = reduce ? 0 : Math.sin(pi * clamp((t - pointed) / 0.72, 0, 1)) ** 2;
      hands.draw(renderer, w / h, reduce ? 0 : t, stepDistance, reduce ? 0 : walkAmount, pulse);
    }
    dirty = false;
  }
  let last = -1;
  setWalk(false);
  animate();
  return {
    update,
    getRooms,
    events,
    tour,
    finishTour,
    point: () => {
      pointed = lastTime;
      dirty = true;
    },
    getPose: () => ({
      x: eye.position.x,
      z: eye.position.z,
      heading,
      tilt,
      room: walking ? roomAt(eye.position)?.id || "hall" : undefined,
    }),
    setWalk,
    magnify,
    press: (key, down) => (down ? keys.add(key) : keys.delete(key)),
    stop: () => keys.clear(),
  };
};
