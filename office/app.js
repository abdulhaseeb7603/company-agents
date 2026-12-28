(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const file = !!window.OFFICE_RUN;
  let practice,
    localWorkspace,
    saved = file,
    preferred,
    dockKey = "";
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
  const mobile = () => !!window.matchMedia?.("(max-width:900px)").matches;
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
    const face = roles.includes(a.slug) ? " face-" + a.slug : "";
    return (
      '<span aria-hidden="true" class="avatar' +
      face +
      (a.active ? " on" : "") +
      '" style="--agent:' +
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
  let roomHint;
  async function switchRoom(id, enter = false) {
    if (!data?.studio) return;
    if (modal.open) modal.close();
    const before = data.defaultProjectId;
    if (before !== id) {
      roomHint = id;
      await refresh();
      if (data.defaultProjectId !== id) {
        roomHint = before;
        desk.showNotice("Could not open the folder. Try again.");
        return;
      }
    }
    desk.setProject(id);
    preferred = selected = null;
    page = 0;
    if (enter && !flat) {
      open("team");
      jump("project:" + id);
    } else {
      studio.setWalk(false);
      open("team");
    }
  }
  const desk = window.makeDesk({
    switchRoom,
    $,
    saved: file,
    offline: () => practice,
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
  const tools = window.folderStudio?.({
    $,
    esc: escape,
    icon,
    desk,
    dialog,
    open,
    switchRoom,
    read: () => data,
  });
  function jump(id) {
    if (flat) return;
    if (id !== "hall" && !id.startsWith("project:")) {
      page = floorOf(id);
      preferred = id;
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
    if (snapshot) updateDock();
    $("interact").hidden = !slug;
    $("guide").hidden = !!slug;
    $("interact").textContent = slug
      ? "E  ·  " +
        (slug.startsWith("project:") ? "View " : desk.enabled() ? "Talk to " : "View ") +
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
      ? window.matchMedia?.("(pointer:coarse)").matches
        ? "Drag to look · Tap an agent"
        : "WASD to move  ·  Drag to look  ·  E to talk"
      : "";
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
    $("guide").textContent = "3D unavailable · Select an agent";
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
          if (still) b.textContent = a.short;
          else b.innerHTML = avatar(a) + escape(a.name) + icon("say");
          b.dataset.agent = a.slug;
          b.onclick = () => desk.meet(a.slug);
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
    if (view?.slug) preferred = view.slug;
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
    const { done, running } = desk.counts();
    const runningByDesk = new Map(running.map((j) => [j.slug, j]));
    const list = people.slice(page * 5, page * 5 + 5).sort((a, b) => rowRank(a) - rowRank(b));
    const count = Math.ceil(people.length / 5);
    const heading =
      '<div class="line heading"><h2>Your team</h2><span class="count">' + people.length + "</span></div>";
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
        const active = runningByDesk.get(a.slug);
        const text = active
          ? active.status === "queued"
            ? "Queued"
            : "Working"
          : a.active
            ? a.state
            : a.state === "Idle"
              ? "Available"
              : a.state;
        return (
          '<div class="roster-row"><button class="entry" data-seat="' +
          escape(a.slug) +
          '">' +
          avatar(a) +
          '<span class="copy"><strong>' +
          escape(a.name) +
          '</strong><small class="' +
          (a.active ? "ok" : "") +
          '">' +
          escape(data.studio && !active ? tools.engine(a.engine) : text) +
          "</small></span></button>" +
          (active
            ? desk.stopButton(active)
            : '<button class="quick-chat icon" data-talkto="' +
              escape(a.slug) +
              '" aria-label="Talk to ' +
              escape(a.name) +
              '" title="Talk to ' +
              escape(a.name) +
              '">' +
              icon("say") +
              "</button>") +
          "</div>"
        );
      })
      .join("");
    const blocked = tasks.filter((t) => ["blocked", "error"].includes(t.status)).length;
    function link(key, svg, label, n) {
      return (
        '<button class="indexline" data-' +
        key +
        '="1">' +
        icon(svg) +
        "<span>" +
        label +
        "</span>" +
        (n ? "<b>" + n + "</b>" : "") +
        icon("next") +
        "</button>"
      );
    }
    return (
      heading +
      (data.studio ? tools.summary() : "") +
      colleagues() +
      floors +
      '<div class="roster">' +
      (roster || empty("No connected agents.")) +
      "</div>" +
      (running.length || done.length || blocked || snapshot.review || data.idea
        ? '<section class="attention">' +
          (running.length ? link("running", "history", "In progress", running.length) : "") +
          (done.length ? link("inbox", "assign", "Needs review", done.length) : "") +
          (blocked ? link("blocked", "alert", "Blocked", blocked) : "") +
          (snapshot.review
            ? link("review", "report", "Founder review")
            : data.idea
              ? "<details><summary>Current offer</summary>" + paragraph(data.idea) + "</details>"
              : "") +
          "</section>"
        : "")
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
      (data.studio ? tools.configure(a) : "") +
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
    const head = back(detail.from || "log", detail.from ? "Desk" : "Tasks");
    if (!t) return head + empty("Outside this board or time range.");
    const a = bySlug(t.slug),
      comments = t.comments.slice().sort(recent),
      j = desk.jobFor(t);
    const blocked = ["blocked", "error", "cancelled", "canceled"].includes(t.status);
    const original = j?.text || t.description || "";
    const related =
      t.note &&
      tasks.find(
        (q) =>
          q.id !== t.id &&
          q.projectId === t.projectId &&
          q.code &&
          t.note.split(/[^A-Za-z0-9_-]+/).includes(q.code),
      );
    const source = related
      ? '<button class="soft" data-task="' +
        escape(related.id) +
        '">' +
        icon("report") +
        "Open " +
        escape(related.code) +
        "</button>"
      : "";
    const talk = a
      ? '<button class="talk-link" data-talkto="' +
        escape(a.slug) +
        '" data-project="' +
        escape(t.projectId) +
        '">' +
        avatar(a) +
        "<strong>" +
        escape(a.name) +
        "</strong>" +
        icon("say") +
        "Talk</button>"
      : "";
    const retry =
      a && blocked && desk.enabled() && !related && !(j?.stopRequested && j.status === "blocked")
        ? '<button class="soft" data-retask="' + escape(t.id) + '">' + icon("retry") + "Edit & retry</button>"
        : "";
    const replay =
      saved && t.started && t.finished
        ? '<button class="quiet" data-seek="' + escape(t.id) + '">' + icon("play") + "Replay task</button>"
        : "";
    const body = comments[0]?.body;
    const summary = blocked && t.note ? t.note : body;
    const past = comments.slice(summary === body ? 1 : 0);
    return (
      head +
      '<div class="line"><small>' +
      escape(t.code) +
      "</small>" +
      status(t.status) +
      '</div><h2 class="tasktitle">' +
      escape(t.title) +
      "</h2>" +
      talk +
      '<div class="rowactions">' +
      desk.stopButton(j) +
      source +
      retry +
      "</div>" +
      (summary
        ? '<section class="result ' +
          (blocked ? "issue" : "") +
          '"><div class="line"><h3>' +
          (blocked ? "What happened" : "Latest report") +
          "</h3>" +
          (summary === body
            ? '<button type="button" data-copyreport="' +
              escape(t.id) +
              '" class="icon" aria-label="Copy report" title="Copy report">' +
              icon("copy") +
              "</button>"
            : "") +
          "</div>" +
          paragraph(summary) +
          "</section>"
        : empty("No comments yet.")) +
      desk.review(t) +
      (original ? "<details><summary>Assignment</summary>" + paragraph(original) + "</details>" : "") +
      (t.note && summary !== t.note
        ? "<details><summary>Review notes</summary>" + paragraph(t.note) + "</details>"
        : "") +
      "<details><summary>Work log</summary><p>Created " +
      at(t.created) +
      (t.started ? "<br>Started " + at(t.started) : "") +
      (t.finished ? "<br>Finished " + at(t.finished) : "") +
      "</p>" +
      past.map((c) => "<small>" + at(c.at) + "</small>" + paragraph(c.body)).join("") +
      replay +
      "</details>"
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
    if (data.studio && activeTab === "studio") return tools.settings();
    const extra = desk.view(activeTab, detail, taskCard);
    if (extra) return extra;
    if (detail?.type === "blocked")
      return (
        back("team", "Team") +
        '<h2>Blocked tasks</h2><div class="stack">' +
        (cards(
          "blocked",
          tasks.filter((t) => ["blocked", "error"].includes(t.status)),
          (t) => taskCard(t),
        ) || empty("No blockers.")) +
        "</div>"
      );
    if (detail?.type === "seat") return seat(detail.slug);
    if (detail?.type === "task") return taskView();
    if (detail?.type === "draft") return draftView();
    if (detail?.type === "review") return reviewView();
    if (activeTab === "team") return team();
    const mail = activeTab === "drafts";
    return (
      "<h2>" +
      (mail ? "Drafts" : "Tasks") +
      "</h2>" +
      (mail ? "<p>Unsent · Review only</p>" : "") +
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
    if (tools) tools.paint(data.studio);
    $("rooms").setAttribute(
      "aria-pressed",
      String(activeTab === "rooms" && panel.classList.contains("open")),
    );
    document.body.classList.toggle("owner", !!desk.ledger());
    document.body.classList.toggle("replay", saved);
    document.body.classList.toggle("practice", !!practice);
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
    const active = desk.counts().running.length;
    $("busy").hidden = !active;
    $("busy-count").textContent = active + " active";
    $("project").textContent = desk.project()?.name || data.project || data.company + " studio";
    $("workspace").hidden = desk.enabled() && !practice;
    $("new-task").hidden = !people.length || saved || !desk.enabled();
    $("panel-tools").hidden = !!detail || activeTab !== "team";
    const switchLabel = saved && file && people.length && window.officePractice;
    $("workspace").innerHTML =
      icon(switchLabel ? "cube" : "bolt") + (switchLabel ? "Open workspace" : "Connect live AI");
    inspector.classList.toggle(
      "chatting",
      detail?.type === "conversation" && desk.enabled() && !!desk.project(),
    );
    document.body.classList.toggle("in-chat", detail?.type === "conversation");
    updateDock();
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
      const stream = $("messages"),
        offset = stream?.scrollTop || 0;
      const autoScroll = stream && stream.scrollHeight - offset - stream.clientHeight < 60;
      const expanded = Array.from(
        inspector.querySelectorAll?.("details[open]") || [],
        (el) => el.querySelector("summary")?.textContent,
      );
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
      inspector.scrollTop = first ? 0 : y;
      if ($("message")?.style && $("message")?.value) desk.sizeMessage($("message"));
      const next = $("messages");
      if (next)
        next.scrollTop =
          detail?.kind === "chat" && (first || autoScroll) ? next.scrollHeight : first ? 0 : offset;
      if (!first)
        for (const el of inspector.querySelectorAll?.("details") || [])
          if (expanded.includes(el.querySelector("summary")?.textContent)) el.open = true;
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
          short: (data.studio ? a.name.slice(0, 16) : titles[order(a)]) || a.name.slice(0, 19),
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
    if (data.studio && !file) {
      roomHint = data.defaultProjectId;
      desk.setProject(roomHint);
    }
    const latest = stamp(data.at);
    if (!saved) $("transport").hidden = true;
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
    const live = !file && desk.enabled();
    $("connection").className = live ? "fresh" : stale || !linked ? "stale" : "";
    $("connection").innerHTML =
      (saved ? icon("history") : dot) +
      (practice
        ? "Local demo"
        : saved
          ? "Replay"
          : stale
            ? "Disconnected"
            : live
              ? (data.studio ? "Studio" : "Live") + (data.mode === "test" ? " · Test" : "")
              : linked
                ? "Read only"
                : "Offline") +
      icon("down");
    $("connection").title = practice
      ? "Local workspace · No AI calls"
      : saved
        ? "View saved run or switch to local workspace"
        : "Connection · " + at(latest);
    frame(latest);
  }
  let generation = 0,
    timer,
    validator;
  async function refresh(poll = false) {
    if (file) {
      if (practice) show(practice.snapshot());
      return;
    }
    const id = ++generation;
    clearTimeout(timer);
    if (poll && document.hidden) return;
    let unauthorized = false;
    try {
      const res = await fetch("/api/office", {
        cache: "no-store",
        headers: {
          ...desk.headers(),
          ...(roomHint ? { "X-Office-Room": roomHint } : {}),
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
      if (id === generation && !document.hidden)
        timer = setTimeout(() => refresh(true), data?.studio && desk.counts().running.length ? 850 : 3000);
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
    if (practice) {
      if (!document.hidden) show(practice.snapshot());
    } else if (saved) syncClock();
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
        '<div class="keys"><span>Walk</span><kbd>W A S D</kbd><span>Look around</span><kbd>Drag</kbd><span>Talk to agent</span><kbd>E</kbd><span>Quick message</span><kbd>/</kbd><span>Team</span><kbd>T</kbd><span>Rooms</span><kbd>R</kbd><span>Close</span><kbd>Esc</kbd></div>' +
        "<details><summary>Working with agents</summary><p>Talk to ask a question. Assign gives one agent a task. Delegate lets a manager split a goal. Open Activity to stop or review work.</p><p>Approvals accept a report only. Sending email and spending money are separate decisions.</p></details>",
    );
  function switchMode(toLocal) {
    if (!file) return;
    if ($("modal").open) $("modal").close();
    toggle(false);
    studio.finishTour?.();
    practice = null;
    desk.reset();
    saved = !toLocal;
    if (toLocal) {
      localWorkspace ??= window.officePractice(window.OFFICE_RUN, () => {
        if (practice) show(practice.snapshot());
      });
      practice = localWorkspace;
    }
    lastEvent = -1;
    lastContent = "";
    query = "";
    limits.clear();
    activeTab = "team";
    detail = selected = null;
    show(practice ? practice.snapshot() : window.OFFICE_RUN);
  }
  $("connection").onclick = () => {
    if (!data) return;
    if (data.studio) return open("studio");
    const canSwitch = file && window.officePractice && people.length;
    dialog(
      practice ? "Local demo" : saved ? "Saved replay" : desk.enabled() ? "Live office" : "Connection",
      (practice
        ? "<p>Chat searches saved reports. Assign and Delegate build local checklists. No AI calls or emails.</p><p>" +
          (practice.persistent ? "Saved in this browser." : "Changes last until you close this tab.") +
          "</p>"
        : saved
          ? "<p>This is read-only history. Open the local workspace to try the controls.</p>"
          : "<p>" +
            (desk.enabled()
              ? "Your commands go to the connected Paperclip board."
              : "Open the private founder URL to manage work.") +
            "</p>") +
        (!desk.enabled() || practice
          ? '<button class="go" id="launch-live">' + icon("bolt") + "Connect live AI</button>"
          : "") +
        (canSwitch
          ? '<button class="quiet" id="change-mode">' +
            icon(saved ? "cube" : "history") +
            (saved ? "Open local workspace" : "Replay original run") +
            "</button>"
          : "") +
        (practice ? '<button id="erase" class="quiet">Reset local changes</button>' : "") +
        "<details><summary>Data sources</summary><p>" +
        at(data.at) +
        " · " +
        data.tasks.length +
        " tasks · " +
        drafts.length +
        " drafts</p>" +
        (data.meta
          ? "<p>" +
            escape(data.meta.engine) +
            " · " +
            escape(data.meta.model) +
            "</p><p>" +
            escape(data.meta.attribution) +
            "</p><p>" +
            escape(data.meta.timing) +
            "</p>"
          : "") +
        (data.warnings.length ? "<p>" + escape(data.warnings.join(" ")) + "</p>" : "") +
        "</details>",
    );
    if ($("change-mode")) $("change-mode").onclick = () => switchMode(saved);
    if ($("launch-live"))
      $("launch-live").onclick = () => {
        modal.close();
        desk.setup(true);
      };
    if ($("erase"))
      $("erase").onclick = () => {
        dialog(
          "Reset local changes?",
          '<p>This removes your local tasks, messages and decisions. The saved run stays intact.</p><button class="danger" id="reset-confirm">Reset local changes</button>',
        );
        $("reset-confirm").onclick = () => {
          practice.reset();
          switchMode(true);
        };
      };
  };
  const target = () => {
    const chosen = bySlug(walk && focused) || bySlug(preferred) || bySlug(selected);
    if (chosen && chosen.floor === page) return chosen;
    const here = people.slice(page * 5, page * 5 + 5);
    return here.find((a) => desk.manager(a.slug)) || here[0];
  };
  function updateDock() {
    const a = target();
    if (!a) {
      $("dock").hidden = true;
      return;
    }
    $("dock").hidden = !!(walk && focused?.startsWith("project:")) || saved;
    const k = [a.slug, a.name, a.active, desk.manager(a.slug), desk.enabled()].join(":");
    if (k === dockKey) return;
    dockKey = k;
    $("recipient").innerHTML = avatar(a) + "<strong>" + escape(a.name) + "</strong>" + icon("down");
    $("delegate").hidden = !desk.manager(a.slug);
    $("assign-task").classList.toggle("primary", !desk.manager(a.slug));
  }
  function picker(action) {
    dialog(
      action ? "Assign to" : "Choose an agent",
      '<input id="choose-query" type="search" placeholder="Search team…" aria-label="Search team"><div id="choose-results"></div>',
    );
    const render = () => {
      const q = $("choose-query").value.trim().toLowerCase();
      const rows = people
        .filter((a) => [a.name, a.slug, a.role].join(" ").toLowerCase().includes(q))
        .sort((a, b) => rowRank(a) - rowRank(b));
      $("choose-results").innerHTML =
        rows
          .slice(0, 30)
          .map(
            (a) =>
              '<button class="entry" data-pick="' +
              escape(a.slug) +
              '">' +
              avatar(a) +
              '<span class="copy"><strong>' +
              escape(a.name) +
              "</strong><small>Floor " +
              (a.floor + 1) +
              "</small></span>" +
              icon("next") +
              "</button>",
          )
          .join("") +
        (rows.length > 30 ? "<p>Search to narrow results.</p>" : rows.length ? "" : empty("No matches."));
    };
    $("choose-results").onclick = (e) => {
      const id = e.target.closest("button")?.dataset.pick;
      if (!bySlug(id)) return;
      modal.close();
      preferred = selected = id;
      page = floorOf(id);
      if (action) desk.compose(id, action);
      else {
        if (walk) jump(id);
        paint();
      }
    };
    $("choose-query").oninput = render;
    render();
    $("choose-query").focus();
  }
  $("recipient").onclick = () => picker();
  $("new-task").onclick = () => picker("assign");
  $("talk").onclick = () => {
    if (target()) desk.compose(target().slug);
  };
  $("assign-task").onclick = () => {
    if (target()) desk.compose(target().slug, "assign");
  };
  $("delegate").onclick = () => {
    if (target()) desk.compose(target().slug, "goal");
  };
  $("workspace").onclick = () =>
    saved && file && people.length && window.officePractice ? switchMode(true) : desk.setup(true);
  $("busy").onclick = () => open("activity", { type: "running" });
  $("project-menu").onclick = () => {
    if (!data) return;
    dialog(
      "Projects",
      '<div class="stack">' +
        (data.projects || [])
          .map(
            (p) =>
              '<button class="indexline" data-pid="' +
              escape(p.id) +
              '">' +
              icon("roomsicon") +
              "<span>" +
              escape(p.name) +
              "</span>" +
              (desk.project()?.id === p.id ? icon("tick") : icon("next")) +
              "</button>",
          )
          .join("") +
        (desk.enabled()
          ? '<button id="make-project" class="quiet">' +
            (data.studio ? "+ Open folder" : "+ New project") +
            "</button>"
          : "") +
        "</div>",
    );
    $("explain")
      .querySelectorAll("[data-pid]")
      .forEach(
        (b) =>
          (b.onclick = () => {
            modal.close();
            if (data.studio) return switchRoom(b.dataset.pid);
            desk.setProject(b.dataset.pid);
            open("rooms", { type: "project", id: b.dataset.pid });
          }),
      );
    if ($("make-project"))
      $("make-project").onclick = () => {
        modal.close();
        if (data.studio) return tools.folder();
        desk.newProject();
      };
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
  async function copy(text, element) {
    try {
      await navigator.clipboard.writeText(text);
      desk.showNotice("Copied");
    } catch {
      if (!element || element.hidden) {
        dialog(
          "Copy text",
          '<textarea id="copy-this" readonly rows="5">' +
            escape(text) +
            "</textarea><p>Select and copy the text.</p>",
        );
        $("copy-this").select();
        return;
      }
      const range = document.createRange();
      range.selectNodeContents(element);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      desk.showNotice("Press Ctrl+C to copy");
    }
  }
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
    if (d.blocked) return open("log", { type: "blocked" });
    if (d.running) return open("activity", { type: "running" });
    if (d.copybrief) {
      const j = desk.ledger()?.jobs?.find((v) => v.id === d.copybrief);
      if (j) copy(j.text);
      return;
    }
    if (d.copyreport) {
      const t = taskIds.get(d.copyreport);
      const content = t?.comments.slice().sort(recent)[0]?.body;
      if (content) copy(content, b.closest(".result").querySelector(".prose"));
      return;
    }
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
      if (owner) preferred = owner;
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
    if (e.key === "/" && !e.repeat) {
      e.preventDefault();
      $("talk").click();
    }
    if (e.code === "KeyR" && !e.repeat) $("rooms").click();
    if (e.key === "?" && !e.repeat) $("helpbtn").click();
    if (e.code === "KeyT" && !e.repeat) {
      if ((walk || mobile()) && panel.classList.contains("open")) $("dismiss").click();
      else open("team");
    }
  });
  startRoom();
  if (file && window.officePractice && window.OFFICE_RUN.agents?.length && window.OFFICE_RUN.projects?.length)
    switchMode(true);
  else if (saved) show(window.OFFICE_RUN);
  else refresh();
})();
