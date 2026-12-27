(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const saved = !!window.OFFICE_RUN;
  let data,
    people = [],
    tasks = [],
    drafts = [],
    snapshot,
    page = 0,
    activeTab = "team",
    detail,
    focused,
    selected,
    walk = false,
    flat = false;
  const inspector = $("inspector"),
    panel = $("drawer"),
    modal = $("modal"),
    space = $("space");
  const colors = ["#7bcaff", "#ffc35c", "#bda1ff", "#ff8979", "#5bd8b4"];
  const roles = ["research", "growth", "product", "sales", "operations"];
  const titles = ["Research", "Manager", "Product", "Sales", "Operations"];
  // Rebuild lookup tables once per board change, not once per desk, card or keystroke.
  let agents = new Map(),
    byAgent = new Map(),
    byProject = new Map(),
    taskIds = new Map();
  function groupTasks(field) {
    const groups = new Map();
    for (const t of tasks) {
      const key = t[field];
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    }
    return groups;
  }
  const bySlug = (slug) => agents.get(slug);
  const floorOf = (slug) => bySlug(slug)?.floor ?? 0;
  const explain = (s) =>
    String(s)
      .replaceAll("_", " ")
      .replace(/^./, (c) => c.toUpperCase());
  const escape = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const icon = (name) => '<svg aria-hidden="true"><use href="#' + name + '"/></svg>';
  const dot = '<span class="dot"></span>';
  const stamp = (s) => Date.parse(s);
  // Constructing a locale formatter for every timestamp dominates large activity lists.
  const clockFormat = new Intl.DateTimeFormat("en-GB", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const dayFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const format = (formatter) => (t) => {
    const ms = typeof t === "number" ? t : stamp(t);
    return Number.isFinite(ms) ? formatter.format(ms) : "Invalid Date";
  };
  const time = format(clockFormat),
    date = format(dayFormat);
  const at = (t) => date(t) + " · " + time(t);
  const recent = (a, b) => stamp(b.at) - stamp(a.at);
  const status = (s) => '<span class="pill ' + escape(s) + '">' + escape(explain(s)) + "</span>";
  const paragraph = (s) => '<div class="prose">' + escape(s) + "</div>";
  const eyebrow = (s) => '<div class="eyebrow">' + escape(s) + "</div>";
  const metric = (n, label) => "<div><b>" + escape(n) + "</b><small>" + escape(label) + "</small></div>";
  const order = (p) => (roles.includes(p.slug) ? roles.indexOf(p.slug) : 5);
  const sequence = ["growth", "research", "product", "sales", "operations"];
  const rowRank = (p) => (sequence.includes(p.slug) ? sequence.indexOf(p.slug) : 5);
  const activeTask = (t) => t.status === "in_progress" || t.status === "running";
  const mobile = () => matchMedia("(max-width:900px)").matches;
  const note = (title, body) => '<div class="note">' + eyebrow(title) + "<p>" + escape(body) + "</p></div>";
  const rule = '<div class="rule"></div>';
  const empty = (s) => '<p class="card">' + escape(s) + "</p>";
  let start = 0,
    end = 0,
    cursor = 0,
    playing = false,
    speed = 20,
    last = 0,
    stale = false,
    lastContent = "",
    lastEvent = -1;
  let studio, stopAt, runStart;
  const batchSize = 30;
  const limits = new Map();
  let query = "",
    renderResults;
  function cards(key, list, render) {
    const limit = limits.get(key) || batchSize;
    const more = list.length - limit;
    return (
      list.slice(0, limit).map(render).join("") +
      (more > 0
        ? '<button class="soft" data-more="' + key + '">Show more (' + more + " remaining)</button>"
        : "")
    );
  }
  // One active filter per inspector. Keep its query during background updates.
  function search(label, render) {
    renderResults = render;
    return (
      '<input type="search" class="find" id="find" aria-label="' +
      label +
      '" placeholder="' +
      label +
      '…" value="' +
      escape(query) +
      '"><div id="results" class="stack">' +
      render(query.trim().toLowerCase()) +
      "</div>"
    );
  }
  function colleagues() {
    if (people.length <= 5) return "";
    return search("Search all " + people.length + " agents", (q) => {
      if (!q) return "";
      const matching = people.filter((a) =>
        [a.slug, a.name, a.role, a.state, "floor " + (a.floor + 1)].join(" ").toLowerCase().includes(q),
      );
      return (
        cards(
          "colleagues",
          matching,
          (a) =>
            '<div class="roomrow"><button class="roomproject" data-seat="' +
            escape(a.slug) +
            '"><strong>' +
            escape(a.name) +
            "</strong><small>Floor " +
            (a.floor + 1) +
            " · " +
            escape(a.state) +
            "</small></button>" +
            (flat ? "" : '<button class="smallbtn" data-visit="' + escape(a.slug) + '">Visit</button>') +
            "</div>",
        ) || empty("No matching agents.")
      );
    });
  }

  function avatar(a) {
    return (
      '<span class="avatar" style="--agent:' +
      a.color +
      '"><b>' +
      escape(
        (a.name || a.slug)
          .split(/\s+/)
          .slice(0, 2)
          .map((w) => w[0])
          .join("")
          .toUpperCase(),
      ) +
      "</b></span>"
    );
  }
  let handoffs = [],
    watchable = [];
  const desk = window.makeDesk({
    $,
    saved,
    escape,
    bySlug,
    cards,
    colleagues,
    time,
    at,
    avatar,
    icon,
    open,
    inspect,
    dialog,
    refresh,
    jump,
    state: () => ({
      data,
      people,
      page,
      tasks,
      flat,
      detail,
      stale,
      now: saved ? cursor : Infinity,
      byProject,
      taskIds,
      get rooms() {
        return studio?.getRooms?.() || [];
      },
    }),
  });
  function jump(id) {
    if (flat) return;
    if (id !== "hall" && !id.startsWith("project:")) {
      page = floorOf(id);
    }
    desk.cancelAudio();
    paint();
    panel.classList.remove("open");
    studio.setWalk(true, id === "hall" ? undefined : id);
  }
  function inspect(slug) {
    selected = slug;
    page = floorOf(slug);
    open("team", { type: "seat", slug });
  }
  function aim(slug) {
    focused = slug;
    $("interact").hidden = !slug;
    $("guide").hidden = !!slug;
    $("interact").textContent = slug
      ? "E  ·  " +
        (slug.startsWith("project:") ? "View " : desk.enabled() ? "Talk to " : "Inspect ") +
        desk.roomName(slug)
      : "";
  }
  function camera(b) {
    walk = b;
    $("roomlabel").hidden = !b;
    if (!b) $("roomname").textContent = "Main corridor";
    document.body.classList.toggle("walking", b);
    $("overview").setAttribute("aria-pressed", String(!b));
    $("visit").setAttribute("aria-pressed", String(b));
    $("reticle").hidden = $("keypad").hidden = !b;
    $("guide").textContent = b
      ? "WASD to walk  ·  Drag to look  ·  E to inspect  ·  Esc to exit"
      : matchMedia("(pointer:coarse)").matches
        ? "Drag to rotate  ·  Tap any desk"
        : "Drag to rotate  ·  Scroll to zoom  ·  Click a desk to inspect";
    aim();
  }
  function fallback() {
    flat = true;
    walk = false;
    space.replaceChildren();
    document.body.classList.add("flat");
    document.body.classList.remove("walking");
    $("visit").disabled = $("overview").disabled = true;
    $("reticle").hidden = $("keypad").hidden = $("interact").hidden = true;
    $("guide").hidden = false;
    $("guide").textContent = "3D unavailable here. Select an agent to see their work.";
    let source;
    return {
      update(rows) {
        const still = page === 0 && data.still?.startsWith("data:image/webp;base64,");
        document.body.classList.toggle("still", !!still);
        if (source !== still) {
          source = still;
          space.replaceChildren();
          if (still) {
            const img = new Image();
            img.src = data.still;
            img.alt = "Saved office layout";
            space.append(img);
          }
        }
        for (const b of space.querySelectorAll("button")) b.remove();
        rows.forEach((a, i) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = still ? "tag" + (a.active ? " active" : "") : "";
          b.style.setProperty("--agent", a.color);
          if (still) {
            const [x, y] = [
              [0.39, 0.245],
              [0.575, 0.33],
              [0.761, 0.412],
              [0.369, 0.44],
              [0.559, 0.526],
            ][i];
            const size = Math.min(space.clientWidth / 1.565, space.clientHeight);
            b.style.left = space.clientWidth / 2 + (x - 0.5) * size * 1.565 + "px";
            b.style.top = space.clientHeight / 2 + (y - 0.5) * size + "px";
            b.style.transform = "translate(-50%,-50%)";
          }
          b.textContent = a.short;
          b.dataset.agent = a.slug;
          b.onclick = () => inspect(a.slug);
          space.append(b);
        });
      },
      stop() {},
      setWalk() {},
      press() {},
      magnify() {},
    };
  }
  function startRoom() {
    try {
      studio = window.makeStudio(space, desk.meet, camera, aim, desk.locate);
      space.querySelector("canvas").addEventListener("webglcontextlost", () => {
        studio = fallback();
        lastContent = "";
        paint();
      });
    } catch {
      studio = fallback();
    }
    window.addEventListener("resize", () => {
      if (flat) paint();
    });
  }
  function open(tab, view) {
    studio.finishTour?.();
    if (detail !== view) desk.cancelAudio();
    if (view?.type === "conversation") {
      selected = view.slug;
      page = floorOf(view.slug);
    }
    query = "";
    limits.clear();
    activeTab = tab;
    detail = view;
    lastContent = "";
    if (!view) selected = null;
    panel.classList.add("open");
    studio.stop();
    inspector.scrollTop = 0;
    paint();
  }
  const back = (target, label) =>
    '<button class="back" data-back="' + target + '">' + icon("back") + escape(label) + "</button>";
  const visit = (a) =>
    flat
      ? ""
      : '<button class="go" data-visit="' + escape(a.slug) + '">' + icon("walk") + "Visit desk</button>";
  function team() {
    const list = people.slice(page * 5, page * 5 + 5).sort((a, b) => rowRank(a) - rowRank(b));
    const count = Math.ceil(people.length / 5);
    const heading =
      '<div class="line"><h2>On this floor</h2><span class="dim">' + list.length + " agents</span></div>";
    const floors =
      count > 1
        ? '<div class="line"><button data-page="-1" ' +
          (page === 0 ? "disabled" : "") +
          ">‹ Previous</button>Floor " +
          (page + 1) +
          " / " +
          count +
          '<button data-page="1" ' +
          (page + 1 === count ? "disabled" : "") +
          ">Next ›</button></div>"
        : "";
    const roster = list
      .map((a) => {
        const n = byAgent.get(a.slug)?.length || 0;
        const summary = a.active
          ? a.state
          : a.state === "Idle" && n
            ? (saved ? "" : "Idle · ") + n + " task" + (n === 1 ? "" : "s")
            : a.state;
        const text = a.active ? a.info : summary;
        return (
          '<button class="entry" data-seat="' +
          escape(a.slug) +
          '">' +
          avatar(a) +
          '<span class="copy"><strong>' +
          escape(a.name) +
          '</strong><small class="' +
          (a.active ? "ok" : a.raw === "offline" ? "offline" : "") +
          '">' +
          (a.active || a.raw === "offline" ? dot : "") +
          escape(a.active ? a.state + " · " + text : text) +
          "</small></span>" +
          icon("next") +
          "</button>"
        );
      })
      .join("");
    const complete = tasks.filter((t) => t.status === "done").length;
    const blocked = tasks.filter((t) => t.status === "blocked" || t.status === "error").length;
    const metrics = data.board
      ? '<div class="metrics">' +
        metric(complete, "Done") +
        metric(blocked, "Blocked") +
        metric(drafts.length, "Drafts") +
        "</div>"
      : "";
    const review = snapshot.review;
    const card = review
      ? '<button class="card" data-review="1"><span class="line"><strong class="warm">Founder review</strong>' +
        icon("next") +
        "</span><p>" +
        escape(review.summary) +
        "</p></button>"
      : data.idea
        ? '<div class="card">' + eyebrow("Current offer") + paragraph(data.idea) + "</div>"
        : "";
    return (
      colleagues() +
      heading +
      floors +
      '<div class="roster">' +
      (roster ||
        empty("No agents are connected. Run the office from your initialized Paperclip workspace.")) +
      "</div>" +
      metrics +
      card
    );
  }
  function taskCard(t, who = true) {
    const a = bySlug(t.slug);
    return (
      '<button class="card" data-task="' +
      escape(t.id) +
      '"><span class="line"><span class="dim">' +
      escape(t.code) +
      "</span>" +
      status(desk.decision(t)?.decision || t.status) +
      "</span><strong>" +
      escape(t.title) +
      "</strong><p>" +
      escape(who ? (a?.name || "Unassigned") + " · " : "") +
      time(t.finished || t.started || t.created) +
      "</p></button>"
    );
  }
  function seat(slug) {
    const a = bySlug(slug);
    if (!a) return back("team", "Team") + empty("This agent is unavailable.");
    const list = byAgent.get(slug) || [];
    const supervisor = bySlug(a.manager);
    const calls = snapshot.calls.filter((c) => c.slug === slug);
    return (
      back("team", "Team") +
      '<div class="entry">' +
      avatar(a) +
      '<div class="copy"><h2>' +
      escape(a.name) +
      '</h2><small class="' +
      (a.active ? "ok" : "") +
      '">' +
      escape(a.state) +
      "</small></div></div>" +
      (supervisor ? "<p>Reports to " + escape(supervisor.name) + "</p>" : "") +
      (a.active ? '<div class="card">' + paragraph(a.info) + "</div>" : "") +
      desk.launch(a) +
      visit(a) +
      (slug === "sales" && drafts.length
        ? '<button data-switch="drafts" class="card">' +
          icon("mail") +
          " &nbsp; Inspect " +
          drafts.length +
          " CRM drafts</button>"
        : "") +
      (slug === "growth" && snapshot.review
        ? '<button data-review="1" class="card">Open founder review &nbsp; ›</button>'
        : "") +
      rule +
      eyebrow("Tasks · " + list.length) +
      '<div class="stack">' +
      (cards("seat", list, (t) => taskCard(t, false)) || empty("No tasks reported at this time.")) +
      "</div>" +
      (calls.length
        ? rule +
          eyebrow("Model calls · " + calls.length) +
          calls
            .map(
              (c) =>
                "<p>" +
                time(c.started) +
                " · " +
                escape(c.kind) +
                (c.inferred ? " (CLI analyst)" : "") +
                "</p>",
            )
            .join("")
        : "")
    );
  }
  function taskView() {
    const t = taskIds.get(detail.id);
    const head = back(detail.from || "log", detail.from ? "Desk" : "All tasks");
    if (!t) return head + empty("This task is outside the current time or board window.");
    const a = bySlug(t.slug);
    const comments = t.comments.slice().sort(recent);
    const name = a
      ? '<button data-seat="' +
        escape(a.slug) +
        '" class="entry">' +
        avatar(a) +
        '<span class="copy"><strong>' +
        escape(a.name) +
        "</strong><small>Open desk</small></span>" +
        icon("next") +
        "</button>"
      : "<p>Unassigned</p>";
    const replay =
      saved && t.started && t.finished
        ? '<button class="go" data-seek="' + escape(t.id) + '">' + icon("play") + "Replay this task</button>"
        : "";
    return (
      head +
      '<div class="line"><b class="dim">' +
      escape(t.code) +
      "</b>" +
      status(t.status) +
      '</div><h2 style="margin:10px 0">' +
      escape(t.title) +
      "</h2>" +
      name +
      "<p>Created " +
      at(t.created) +
      (t.started ? "<br>Started " + at(t.started) : "") +
      (t.finished ? "<br>Finished " + at(t.finished) : "") +
      "</p>" +
      replay +
      '<div class="stack">' +
      (t.note ? note("Coordinator check", t.note) : "") +
      "</div>" +
      eyebrow("Work log") +
      "<p>Agent comments can contain errors. Only the founder can authorize an action.</p>" +
      (comments.length
        ? comments
            .map(
              (c) =>
                '<div class="stack"><span class="dim">' + at(c.at) + "</span>" + paragraph(c.body) + "</div>",
            )
            .join("")
        : empty("No comments reported yet.")) +
      rule +
      desk.review(t) +
      eyebrow("Assignment") +
      paragraph(
        desk.ledger()?.jobs?.find((j) => j.taskId === t.id)?.text || t.description || "No description.",
      )
    );
  }
  function draftCard(d) {
    return (
      '<button class="card" data-draft="' +
      escape(d.id) +
      '"><span class="line"><strong>' +
      escape(d.company) +
      "</strong>" +
      status(d.status) +
      "</span><p>" +
      escape(d.subject) +
      "</p></button>"
    );
  }
  function draftView() {
    const d = drafts.find((d) => d.id === detail.id);
    const head = back("drafts", "All drafts");
    if (!d) return head + empty("No open draft at this point.");
    return (
      head +
      '<div class="line"><h2>' +
      escape(d.company) +
      "</h2>" +
      status(d.status) +
      '</div><div class="stack"><p>To ' +
      escape(d.to) +
      "<br>" +
      at(d.at) +
      "</p>" +
      (d.note ? note(d.routeStatus || "Check before contact", d.note) : "") +
      "<strong>" +
      escape(d.subject) +
      "</strong>" +
      paragraph(d.body) +
      "</div>" +
      (d.basis ? rule + eyebrow("Why this prospect") + paragraph(d.basis) : "")
    );
  }
  function reviewView() {
    const r = snapshot.review,
      stats = data.stats;
    const head = back("team", "Team");
    if (!r) return head + empty("The review is unavailable at this time.");
    return (
      head +
      "<h2>Founder review</h2><p>" +
      at(r.at) +
      "</p>" +
      rule +
      (data.idea ? eyebrow("Offer") + paragraph(data.idea) + rule : "") +
      eyebrow(r.source === "coordinator" ? "Coordinator findings" : "CRM review") +
      paragraph(r.summary) +
      (stats
        ? '<div class="metrics">' +
          metric(stats.signals, "Prospects") +
          metric(stats.sent, "Sent") +
          metric(stats.paid, "Paid") +
          "</div>"
        : "") +
      '<div class="stack">' +
      r.decisions
        .map((s, i) => '<div class="card">' + eyebrow("Decision " + (i + 1)) + paragraph(s) + "</div>")
        .join("") +
      "</div>"
    );
  }
  function directory() {
    const extra = desk.view(activeTab, detail, taskCard);
    if (extra) return extra;
    if (detail?.type === "seat") return seat(detail.slug);
    if (detail?.type === "task") return taskView();
    if (detail?.type === "draft") return draftView();
    if (detail?.type === "review") return reviewView();
    if (activeTab === "team") return team();
    const mail = activeTab === "drafts";
    return (
      "<h2>" +
      (mail ? "Outreach drafts" : "Task history") +
      '</h2><p style="margin-top:6px">' +
      (mail
        ? data.meta
          ? "Coordinator-reviewed CRM drafts. Sending is disabled."
          : "Open CRM records. This view cannot send mail."
        : "Open a task to inspect the assignment and the reported work.") +
      "</p>" +
      search(mail ? "Search companies or email" : "Search tasks, reports or agents", results)
    );
  }
  function results(value) {
    const mail = activeTab === "drafts";
    const list = mail ? drafts : tasks;
    const matches = value
      ? list.filter((t) =>
          [
            t.title,
            t.code,
            t.description,
            t.company,
            t.body,
            t.subject,
            t.to,
            bySlug(t.slug)?.name,
            ...(t.comments || []).map((c) => c.body),
          ]
            .join(" ")
            .toLowerCase()
            .includes(value),
        )
      : list;
    return (
      cards("results", matches, (t) => (mail ? draftCard(t) : taskCard(t))) ||
      empty(value ? "No matching records." : "No records to show at this point.")
    );
  }
  function paint() {
    if (!snapshot) return;
    const current = people.slice(page * 5, page * 5 + 5);
    const projects = desk.visibleProjects();
    studio.update(current, selected, projects);
    if (!flat) {
      const now = saved ? cursor : Infinity;
      studio.events(handoffs, now);
      watchable = handoffs.filter(
        (e) =>
          projects.some((p) => p.id === e.projectId) &&
          [e.from, e.to].every((slug) => current.some((a) => a.slug === slug)),
      );
      $("follow").hidden = !watchable.some((e) => e.phase === "report");
    }
    $("activity").hidden = !desk.ledger();
    $("rooms").setAttribute(
      "aria-pressed",
      String(activeTab === "rooms" && panel.classList.contains("open")),
    );
    document.body.classList.toggle("owner", !!desk.ledger());
    document.body.classList.toggle("replay", saved);
    $("roomlabel").hidden = !walk;
    $("number").textContent = String(page + 1).padStart(2, "0");
    $("jobs").textContent = tasks.length;
    $("mailcount").textContent = drafts.length;
    document
      .querySelectorAll("[data-tab]")
      .forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tab === activeTab)));
    const warning = [
      ...(stale && data.board ? ["Connection lost. Showing the last response."] : []),
      ...data.warnings,
    ];
    renderResults = null;
    const html =
      (warning.length ? '<div class="stack">' + note("Source status", warning.join(" ")) + "</div>" : "") +
      directory();
    if (lastContent !== html) {
      const y = inspector.scrollTop,
        field = $("find"),
        searchRange = field && [field.selectionStart, field.selectionEnd],
        typing = document.activeElement === field;
      const composing = document.activeElement?.id === "message";
      const input = $("message"),
        selection = composing ? [input.selectionStart, input.selectionEnd] : [];
      const autoScroll =
        !!$("messages") && inspector.scrollHeight - inspector.scrollTop - inspector.clientHeight < 95;
      const first = !lastContent;
      lastContent = html;
      inspector.innerHTML = html;
      if (typing && $("find")) {
        $("find").focus({ preventScroll: true });
        $("find").setSelectionRange(...searchRange);
      }
      if (composing && $("message")) {
        $("message").focus({ preventScroll: true });
        $("message").setSelectionRange(...selection);
      }
      inspector.scrollTop = detail?.kind === "chat" && (first || autoScroll) ? inspector.scrollHeight : y;
    }
  }

  // Only rebuild the board when a replay crosses an event. Animation still advances
  // between events. Binary search also handles scrubbing backward and seeking.
  let boundaries = [];
  function eventAt(ms) {
    let lo = 0,
      hi = boundaries.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (boundaries[mid] <= ms) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  function indexReplay() {
    const times = new Set([end]);
    function add(iso) {
      if (iso) times.add(stamp(iso));
    }
    for (const t of data.tasks) {
      add(t.created);
      add(t.started);
      add(t.updated);
      add(t.finished);
      for (const c of t.comments) add(c.at);
    }
    for (const c of data.calls || []) {
      add(c.started);
      add(c.finished);
    }
    for (const d of data.drafts) add(d.at);
    for (const j of desk.ledger()?.jobs || []) add(j.at);
    for (const d of desk.ledger()?.approvals || []) add(d.at);
    add(data.review?.at);
    boundaries = Array.from(times)
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
  }
  // A replay reconstructs what had become visible at a given timestamp.
  // Tasks only animate while checked out. CLI intervals are identified separately.
  function frame(t) {
    if (saved) {
      const label = time(cursor);
      const timeLabel = label + " / " + time(end);
      if ($("when").textContent !== timeLabel) {
        $("when").textContent = timeLabel;
        $("scrub").setAttribute("aria-valuetext", label);
      }
      const ratio = Math.max(0, Math.min(1, (cursor - start) / Math.max(1, end - start)));
      $("scrub").value = String(Math.round(ratio * 1000));
      $("scrub").style.setProperty("--progress", ratio * 100 + "%");
      const event = eventAt(cursor);
      if (event === lastEvent) {
        studio.events?.(handoffs, cursor);
        return;
      }
      lastEvent = event;
    }
    const final = !saved || t >= end;
    const visible = (iso) => final || stamp(iso) <= t;
    const calls = (data.calls || []).filter((c) => visible(c.started));
    const ongoing = calls.filter((c) => stamp(c.finished) > t);
    const review = data.review && visible(data.review.at) ? data.review : null;
    drafts = data.drafts.filter((d) => visible(d.at));
    tasks = data.tasks
      .filter((job) => visible(job.created))
      .map((job) => {
        if (final) return job;
        const started = job.started && visible(job.started) ? job.started : null;
        const finished = job.finished && visible(job.finished) ? job.finished : null;
        const resolved = !!finished || visible(job.updated);
        return {
          ...job,
          started,
          finished,
          note: resolved ? job.note : null,
          status: resolved ? job.status : started ? "in_progress" : "queued",
          comments: job.comments.filter((c) => visible(c.at)),
        };
      })
      .sort(
        (a, b) =>
          Number(activeTask(b)) - Number(activeTask(a)) ||
          stamp(b.finished || b.started || b.created) - stamp(a.finished || a.started || a.created),
      );
    snapshot = { review, calls };
    const underway = tasks.find(activeTask),
      extra = ongoing.find((c) => c.inferred);
    if (saved) {
      $("moment").textContent = final
        ? runStart
          ? "Replay team delegation"
          : "Replay run  ·  " + data.tasks.length + " tasks"
        : underway
          ? underway.code + " · " + underway.title
          : extra
            ? "CLI analyst · " + extra.kind
            : tasks.some((v) => v.finished)
              ? "Last completed · " + tasks.find((v) => v.finished).code
              : "Waiting for checkout";
    }
    taskIds = new Map(tasks.map((t) => [t.id, t]));
    byAgent = groupTasks("slug");
    byProject = groupTasks("projectId");
    const pipelines = new Map();
    for (const c of ongoing) if (c.inferred && !pipelines.has(c.slug)) pipelines.set(c.slug, c);
    people = data.agents
      .slice()
      .sort((a, b) => order(a) - order(b))
      .map((a, i) => {
        const matches = byAgent.get(a.slug) || [];
        const doing = matches.find(activeTask),
          pipeline = pipelines.get(a.slug);
        const raw = stale ? "offline" : final ? a.status : "idle";
        const halted = [
          "offline",
          "paused",
          "terminated",
          "error",
          "failed",
          "disabled",
          "suspended",
        ].includes(raw);
        const active =
          !halted && data.board && !!(doing || pipeline || raw === "running" || raw === "working");
        const state = halted ? explain(raw) : doing ? "Working" : pipeline ? "CLI analyst" : explain(raw);
        const activity = doing || matches[0];
        const info = stale
          ? "Last known state"
          : pipeline && !doing
            ? pipeline.kind
            : activity
              ? activity.code + " · " + activity.title
              : "";
        return {
          ...a,
          floor: Math.floor(i / 5),
          raw,
          state,
          active,
          info,
          color: colors[i % 5],
          short: titles[order(a)] || a.name.slice(0, 19),
        };
      });
    agents = new Map(people.map((a) => [a.slug, a]));
    desk.index();
    if (!flat)
      handoffs = window.officeHandoffs(desk.ledger()?.jobs, tasks, people, saved ? cursor : Infinity);
    page = Math.min(page, Math.max(0, Math.ceil(people.length / 5) - 1));
    paint();
  }
  function show(report) {
    data = report;
    const latest = stamp(data.at);
    if (saved) {
      const times = [
        ...data.tasks.map((t) => stamp(t.created)),
        ...data.drafts.map((d) => stamp(d.at)),
        ...(data.calls || []).map((c) => stamp(c.started)),
      ].filter(Number.isFinite);
      start = Math.min(latest, ...times);
      const controlStart = stamp(data.replayStart);
      if (controlStart > start && controlStart < latest) {
        start = runStart = controlStart;
        speed = 5;
        $("speed").textContent = "5×";
      }
      end = latest;
      cursor = end;
      indexReplay();
      $("transport").hidden = end - start < 1000;
    }
    $("project").textContent = data.project || data.company + " studio";
    const linked = data.board || data.crm;
    $("connection").className = saved ? "" : stale || !linked ? "stale" : "fresh";
    $("connection").innerHTML =
      (saved ? icon("history") : "") +
      (saved
        ? "Saved run"
        : stale
          ? "Disconnected"
          : !linked
            ? "Offline"
            : (data.board ? "Live board" : "CRM only") + (data.mode === "test" ? " · Test" : ""));
    if (desk.enabled())
      $("connection").innerHTML =
        '<span class="dot"></span>Founder' + (data.mode === "test" ? " · Test" : "");
    $("connection").title = "Sources · " + at(latest);
    frame(latest);
  }
  let generation = 0,
    timer,
    validator;
  async function refresh(poll = false) {
    if (saved) return;
    const id = ++generation;
    clearTimeout(timer);
    if (poll && document.hidden) return;
    let unauthorized = false;
    try {
      const res = await fetch("/api/office", {
        cache: "no-store",
        headers: {
          ...desk.headers(),
          ...(poll && validator ? { "If-None-Match": validator } : {}),
        },
        signal: AbortSignal.timeout(13500),
        redirect: "error",
      });
      if (id !== generation) return;
      if (res.status === 304 && poll && validator && data) {
        const atHeader = res.headers.get("X-Office-At");
        if (atHeader) {
          data.at = atHeader;
          $("connection").title = "Sources · " + at(atHeader);
        }
        return;
      }
      if (!res.ok) {
        unauthorized = res.status === 401;
        throw Error("Offline");
      }
      const report = await res.json();
      if (id !== generation) return;
      validator = res.headers.get("ETag");
      stale = false;
      show(report);
    } catch {
      if (id !== generation) return;
      validator = null;
      stale = true;
      show(
        (!unauthorized && data) || {
          agents: [],
          drafts: [],
          tasks: [],
          company: "Venture",
          at: new Date().toISOString(),
          warnings: [
            unauthorized
              ? "Open the private founder URL printed by the current office command."
              : "Start the office server in the workspace and reopen the printed URL.",
          ],
        },
      );
    } finally {
      if (id === generation && !document.hidden) timer = setTimeout(() => refresh(true), 3000);
    }
  }
  // Drive replay at display cadence. Stop all playback callbacks in the background
  // and while paused, then rebase the clock without skipping hidden time.
  let playback;
  function playFrame(now) {
    playback = undefined;
    if (!playing || document.hidden) return;
    cursor = Math.min(stopAt || end, cursor + speed * Math.max(0, now - last));
    last = now;
    frame(cursor);
    if (cursor >= (stopAt || end)) toggle(false);
    else playback = requestAnimationFrame(playFrame);
  }
  function syncClock() {
    if (playback !== undefined) cancelAnimationFrame(playback);
    playback = undefined;
    if (playing && !document.hidden) {
      last = performance.now();
      playback = requestAnimationFrame(playFrame);
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (saved) syncClock();
    else if (document.hidden) clearTimeout(timer);
    else refresh(true);
  });
  function toggle(on) {
    playing = on;
    document.body.classList.toggle("playing", playing);
    if (!on) stopAt = undefined;
    $("replay").innerHTML = icon(on ? "pause" : "play");
    $("replay").setAttribute("aria-label", on ? "Pause replay" : "Play replay");
    $("replay").title = on ? "Pause saved activity" : "Play saved activity";
    if (on) {
      if (cursor >= end) {
        if (runStart) start = runStart;
        cursor = start;
        frame(cursor);
      }
    }
    syncClock();
  }
  $("replay").onclick = () => toggle(!playing);
  $("scrub").oninput = () => {
    toggle(false);
    cursor = start + (Number($("scrub").value) / 1000) * (end - start);
    frame(cursor);
  };
  $("speed").onclick = () => {
    speed = { 1: 5, 5: 10, 10: 20, 20: 40, 40: 1 }[speed];
    $("speed").textContent = speed + "×";
  };
  $("end").onclick = () => {
    toggle(false);
    cursor = end;
    frame(cursor);
  };
  function dialog(title, text) {
    studio.stop();
    $("caption").textContent = title;
    $("explain").innerHTML = text;
    modal.showModal();
  }
  $("helpbtn").onclick = () =>
    dialog(
      "Explore the studio",
      (flat
        ? ""
        : '<label class="project-select"><span>Render quality</span><select id="render-quality">' +
          '<option value="auto">Auto</option><option value="native">Native</option><option value="eco">Eco</option></select></label>' +
          '<label class="project-select"><input type="checkbox" id="render-meter">Show frame meter</label>') +
        "<p><strong>Overview</strong> &nbsp; Drag the scene to rotate. Scroll or use + and − to zoom. Select a desk or its name to inspect work.</p>" +
        "<p><strong>Walk</strong> &nbsp; Move with WASD or the arrow keys. Hold Shift to go faster. Drag to look around. On touchscreens use the movement pad.</p>" +
        "<p><strong>Inspect</strong> &nbsp; Aim at an agent, a desk or a project board and press E. In Walk mode, Watch team replays the most recent completed handoff on this floor. These movements illustrate recorded tasks. They never reissue instructions. Select a task to read its report. Press Escape to leave a desk or return to the overview.</p>" +
        "<p><strong>Team</strong> &nbsp; Use T to toggle the directory on small screens. Select an agent and choose Visit desk to jump there.</p>" +
        (saved
          ? "<p><strong>Replay</strong> &nbsp; Play or scrub through saved activity. The rightmost control jumps to the final reports. Select Saved run for timing details.</p>"
          : "") +
        "<p><strong>Rooms</strong> &nbsp; Walk down the main corridor or choose a department or project from Rooms. Press R to reopen the directory.</p>" +
        (desk.enabled()
          ? "<p><strong>Founder</strong> &nbsp; Press E at a desk for Talk, Assign and manager goals. Use Activity to follow a job. Review the version shown before approving a report or requesting changes. No email or payments are authorized.</p>"
          : "<p>This view is read-only. Start the live office with the --control option to contact your agents.</p>"),
    );
  $("connection").onclick = () => {
    if (!data) return;
    const info = saved
      ? "Saved run, opened offline. The timeline uses recorded task and comment times. Earlier task states are reconstructed, and missing intervals are left idle."
      : "Checking for changes every three seconds while this tab is visible.";
    dialog(
      "Data sources",
      "<p>" +
        info +
        "</p><p><strong>" +
        at(data.at) +
        "</strong> · " +
        escape(Intl.DateTimeFormat().resolvedOptions().timeZone) +
        "</p>" +
        "<p>Paperclip board " +
        (data.board ? "available" : "unavailable") +
        " · " +
        data.tasks.length +
        " tasks<br>" +
        escape(explain(data.mode || "unknown")) +
        " CRM " +
        (data.crm ? "available" : "unavailable") +
        " · " +
        data.drafts.length +
        " open drafts</p>" +
        (data.meta
          ? "<p><strong>" +
            escape(data.meta.engine) +
            " · " +
            escape(data.meta.model) +
            "</strong><br>" +
            escape(data.meta.attribution) +
            "</p><p>" +
            escape(data.meta.timing) +
            "</p>"
          : "") +
        "<p>Each screen shows a task title and status. The animation represents reported work. It is not a screen recording. All times use this browser’s time zone.</p>" +
        (data.warnings.length ? "<p>" + escape(data.warnings.join(" ")) + "</p>" : ""),
    );
  };
  $("exit").onclick = () => modal.close();
  $("full").hidden = !document.fullscreenEnabled;
  $("full").onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      dialog(
        "Full screen unavailable",
        "<p>Open the office in its own browser window to use full screen.</p>",
      );
    }
  };
  $("interact").onclick = () => {
    if (focused) {
      studio.point?.();
      desk.meet(focused);
    }
  };
  $("overview").onclick = $("reset").onclick = () => {
    studio.setWalk(false);
    if (!mobile() && !panel.classList.contains("open")) open("team");
  };
  $("rooms").onclick = $("roomlabel").onclick = () => open("rooms");
  $("visit").onclick = () => {
    jump("hall");
  };
  $("follow").onclick = () => {
    if (flat) return;
    if (saved) toggle(false);
    panel.classList.remove("open");
    studio.tour(watchable);
  };
  $("openteam").onclick = () => open("team");
  $("dismiss").onclick = () => {
    panel.classList.remove("open");
    desk.cancelAudio();
    selected = null;
    paint();
  };
  document
    .querySelectorAll("[data-zoom]")
    .forEach((b) => (b.onclick = () => studio.magnify(+b.dataset.zoom)));
  document.querySelectorAll("[data-key]").forEach((b) => {
    b.onpointerdown = (e) => {
      e.preventDefault();
      b.setPointerCapture(e.pointerId);
      studio.press(b.dataset.key, true);
    };
    b.onlostpointercapture = b.onpointercancel = b.onpointerup = () => studio.press(b.dataset.key, false);
  });
  inspector.oninput = (e) => {
    if (e.target.id === "find" && renderResults) {
      query = e.target.value;
      limits.delete("results");
      limits.delete("colleagues");
      $("results").innerHTML = renderResults(query.trim().toLowerCase());
    }
  };
  panel.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || !data) return;
    const d = b.dataset;
    if (d.more) {
      limits.set(d.more, (limits.get(d.more) || batchSize) + batchSize);
      paint();
    } else if (d.tab || d.switch) open(d.tab || d.switch);
    else if (d.seat) inspect(d.seat);
    else if (d.visit) {
      jump(d.visit);
    } else if (d.seek) {
      const job = taskIds.get(d.seek);
      // A worker can publish its final comment just after closing the issue.
      const finish = stamp(job.finished);
      stopAt = Math.min(
        end,
        Math.max(finish, ...job.comments.map((c) => stamp(c.at)).filter((t) => t <= finish + 5000)),
      );
      speed = 5;
      $("speed").textContent = "5×";
      cursor = stamp(job.started);
      start = Math.min(start, cursor);
      frame(cursor);
      toggle(true);
      if (mobile()) panel.classList.remove("open");
    } else if (d.task) {
      const owner = taskIds.get(d.task)?.slug;
      const from = detail?.type === "seat" ? detail.slug : null;
      selected = owner;
      open("log", { type: "task", id: d.task, from });
    } else if (d.draft) open("drafts", { type: "draft", id: d.draft });
    else if (d.review) open("team", { type: "review" });
    else if (d.back) {
      if (detail?.from) inspect(detail.from);
      else open(d.back);
    } else if (d.page) {
      page += Number(d.page);
      studio.setWalk(false);
      open("team");
    }
  });
  document.addEventListener("keydown", (e) => {
    if (modal.open) return;
    if (e.key === "Escape" && document.body.classList.contains("following")) {
      studio.finishTour();
      return;
    }
    if (e.key === "Escape" && e.target.matches("input,textarea,select")) {
      e.target.blur();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.matches("input,textarea,select")) return;
    if (e.key === "Escape") {
      if ((walk || mobile()) && panel.classList.contains("open")) $("dismiss").click();
      else if (walk) studio.setWalk(false);
      else if (detail) open(activeTab);
    }
    if (e.code === "KeyR" && !e.repeat) $("rooms").click();
    if (e.key === "?" && !e.repeat) $("helpbtn").click();
    if (e.code === "KeyT" && !e.repeat) {
      if ((walk || mobile()) && panel.classList.contains("open")) $("dismiss").click();
      else open("team");
    }
  });
  startRoom();
  if (saved) show(window.OFFICE_RUN);
  else refresh();
})();
