// Owner commands travel only to the loopback office that issued this tab's capability.
// Exported pages never read a capability, even when opened with a fragment.
window.makeDesk = function ({
  $,
  switchRoom,
  saved,
  offline,
  escape: esc,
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
  state,
}) {
  let key = "",
    project = "",
    wing = 0,
    room = "hall",
    submitting = false,
    recognition,
    reading;
  const drafts = new Map(),
    retries = new Map(),
    threads = new Map();
  if (!saved) {
    const fragment = new URLSearchParams(location.hash.slice(1)).get("control");
    if (fragment) {
      key = fragment;
      history.replaceState(null, "", location.pathname);
    }
    try {
      if (key) sessionStorage.setItem("office.control", key);
      else key = sessionStorage.getItem("office.control") || "";
    } catch {
      /* This tab still works without browser storage. */
    }
  }
  const headers = () => (key ? { Authorization: "Bearer " + key } : {});
  const report = () => state().data || {};
  const ledger = () => report().control || report().history;
  const local = () => !!(saved && offline() && report().local);
  const replay = () => saved && !local();
  const enabled = () =>
    local() ||
    (!saved &&
      !!key &&
      !!report().control &&
      report().board &&
      report().projectsAvailable !== false &&
      !state().stale);
  // Snapshot-local indexes. Never carry an approval over to a new report version.
  const projects = () => report().projects || [];
  let jobs = [],
    projectIds = new Map(),
    managers = new Set();
  const decisions = new Map(),
    activeGoals = new Set(),
    failedStops = new Set(),
    cancelledGoals = new Set(),
    jobByTask = new Map();
  function index() {
    const { people, now, taskIds } = state();
    managers = new Set(people.map((a) => a.manager).filter(Boolean));
    projectIds = new Map(projects().map((p) => [p.id, p]));
    const log = ledger();
    jobs = (log?.jobs || []).filter((j) => Date.parse(j.at) <= now);
    decisions.clear();
    jobByTask.clear();
    activeGoals.clear();
    failedStops.clear();
    cancelledGoals.clear();
    for (const j of jobs) {
      if (j.taskId) jobByTask.set(j.taskId, j);
      if (j.parent && ["delegate", "summary"].includes(j.action)) {
        if (["queued", "running", "dispatching", "cancelling"].includes(j.status)) activeGoals.add(j.parent);
        if (j.stopRequested && j.status === "blocked") failedStops.add(j.parent);
        if (["cancelled", "canceled"].includes(j.status)) cancelledGoals.add(j.parent);
      }
    }
    for (const d of log?.approvals || []) {
      if (!decisions.has(d.taskId) && taskIds.get(d.taskId)?.version === d.version && Date.parse(d.at) <= now)
        decisions.set(d.taskId, d);
    }
  }
  const actions = () => jobs;
  const task = (id) => state().taskIds.get(id);
  const decision = (t) => decisions.get(t.id);
  const projectName = (id) => projectIds.get(id)?.name || "Project";
  const name = (slug) => bySlug(slug)?.name || slug;
  const manager = (slug) => managers.has(slug);
  const tags = {
    chat: "Conversation",
    assign: "Assignment",
    goal: "Manager plan",
    delegate: "Delegated task",
    summary: "Manager report",
    revise: "Revision",
  };
  const short = (s) => String(s || "").slice(0, 110);
  const pill = (text, cls = "") => '<span class="pill ' + esc(cls) + '">' + esc(text) + "</span>";
  const hint = (s) => '<p class="hint">' + esc(s) + "</p>";
  const title = (s) => '<div class="eyebrow">' + esc(s) + "</div>";
  const empty = (s) => '<div class="card">' + hint(s) + "</div>";
  const button = (prop, value, label, cls = "soft") =>
    '<button type="button" data-' +
    prop +
    '="' +
    esc(value) +
    '" class="' +
    cls +
    '">' +
    esc(label) +
    "</button>";
  const roleColor = (a) => '<i class="dot" style="--agent:' + a.color + '"></i>';
  const workspaceLink = () =>
    button("setup", "1", replay() ? "Open local workspace" : "Connect live AI", "setup");
  function setup(force = false) {
    if (replay() && !force) return $("connection").click();
    dialog(
      "Connect live AI",
      "<p>In your initialized company folder, run this command.</p><pre>company-agents office --control</pre>" +
        '<button type="button" id="copy-launch" class="soft">' +
        icon("copy") +
        "Copy command</button>" +
        "<p>Open the private URL printed in the terminal. Look for <b>Live</b> in the header.</p>" +
        "<details><summary>First time here?</summary><p>Install the CLI and start Docker. In an empty folder, run <b>company-agents init</b>. Choose Venture and DeepSeek, then enter your key at the masked prompt.</p><p>For an existing company, update the worker and use <b>company-agents model</b> with Paperclip stopped.</p></details>" +
        (saved ? "<p>Local plans stay in this browser. The live office uses its own board.</p>" : ""),
    );
    $("copy-launch").onclick = async (e) => {
      const b = e.currentTarget;
      try {
        await navigator.clipboard.writeText("company-agents office --control");
        b.textContent = "Copied";
      } catch {
        const range = document.createRange();
        range.selectNodeContents($("explain").querySelector("pre"));
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
        b.textContent = "Press Ctrl+C to copy";
      }
    };
  }
  function chooseProject() {
    if (report().studio) project = report().defaultProjectId;
    if (!projectIds.has(project)) {
      project = projectIds.get(report().defaultProjectId)?.id || projects()[0]?.id || "";
    }
    return project;
  }
  function visibleProjects() {
    chooseProject();
    wing = Math.min(wing, Math.max(0, Math.ceil(projects().length / 3) - 1));
    return projects()
      .slice(wing * 3, wing * 3 + 3)
      .map((p) => ({ ...p, tasks: state().byProject.get(p.id) || [] }));
  }
  function roomName(id) {
    return id === "hall" ? "Main corridor" : id?.startsWith("project:") ? projectName(id.slice(8)) : name(id);
  }
  function locate(id) {
    room = id || "hall";
    $("roomname").textContent = roomName(room);
    const n = state().rooms.find((r) => r.id === id)?.number;
    $("roomnumber").textContent = n
      ? String(n).padStart(2, "0")
      : "F" + String(state().page + 1).padStart(2, "0");
  }
  function rooms() {
    const { people, page, flat } = state();
    const visible = people.slice(page * 5, page * 5 + 5);
    const all = projects();
    const jumpButton = (id, text) => (flat ? "" : button("room", id, text, "smallbtn"));
    return (
      '<div class="line"><h2>Room directory</h2>' +
      jumpButton("hall", "Main hall") +
      "</div>" +
      '<div class="room-list">' +
      colleagues() +
      title("Departments") +
      visible
        .map(
          (a) =>
            '<div class="roomrow"><button data-seat="' +
            esc(a.slug) +
            '">' +
            roleColor(a) +
            esc(a.name) +
            "</button>" +
            jumpButton(a.slug, "Desk") +
            "</div>",
        )
        .join("") +
      '</div><div class="line">' +
      title("Project rooms") +
      (enabled()
        ? report().studio
          ? button("folder", "1", "+ Open folder", "smallbtn")
          : button("newproject", "1", "+ Project", "smallbtn")
        : "") +
      "</div>" +
      '<div class="stack">' +
      cards("projects", all, (p) => {
        const n = p.count ?? (state().byProject.get(p.id) || []).length;
        return (
          '<div class="roomrow"><button class="roomproject" data-showproject="' +
          esc(p.id) +
          '"><strong>' +
          esc(p.name) +
          "</strong><small>" +
          n +
          " tasks" +
          (p.busy ? " · " + Number(p.busy) + " active" : "") +
          "</small></button>" +
          jumpButton("project:" + p.id, "Enter") +
          "</div>"
        );
      }) +
      (all.length ? "" : empty("No project has been loaded from the board.")) +
      "</div>" +
      (all.length > 3 ? hint("Enter a project to visit its three-room wing.") : "") +
      (enabled() ? "" : workspaceLink())
    );
  }
  function projectView(id, taskCard) {
    const list = state().byProject.get(id) || [];
    const gm = state().people.find((p) => manager(p.slug));
    return (
      button("tab", "rooms", "‹  All rooms", "back") +
      title("Project room") +
      "<h2>" +
      esc(projectName(id)) +
      "</h2>" +
      '<div class="stack">' +
      (gm && enabled() ? button("goalfor", id, "Give " + name(gm.slug) + " a goal", "go") : "") +
      (cards("project", list, (t) => taskCard(t)) || empty("No work on this project yet.")) +
      "</div>"
    );
  }
  function launch(a) {
    const recorded = actions().some((j) => j.slug === a.slug);
    if (!enabled() && !recorded) return workspaceLink();
    return (
      '<div class="desk-actions">' +
      button("compose", "chat", enabled() ? "Talk" : "History") +
      (enabled()
        ? button("compose", "assign", "Assign") +
          (manager(a.slug) ? button("compose", "goal", "Delegate", "primary") : "")
        : "") +
      "</div>"
    );
  }
  function counts() {
    const jobs = actions(),
      done = state().tasks.filter(
        (t) => t.status === "done" && t.comments.length && t.version && !decision(t),
      );
    return {
      jobs,
      done: done.filter((t) => (!local() || t.local) && jobByTask.get(t.id)?.action !== "chat"),
      running: jobs.filter(liveJob),
    };
  }
  function chain(job) {
    const rows = actions();
    const goal = job.action === "goal" ? job.id : job.parent;
    const parent = rows.find((j) => j.id === goal && j.action === "goal");
    return parent ? [parent, ...rows.filter((j) => j.parent === goal)] : [job];
  }
  function liveJob(j) {
    return (
      enabled() &&
      (!local() || j.local) &&
      ["queued", "dispatching", "running", "cancelling"].includes(j.status)
    );
  }
  function hasTeam(j) {
    return j.action === "goal" && activeGoals.has(j.id);
  }
  function canStop(j) {
    return !!j && (liveJob(j) || (enabled() && (!local() || j.local) && j.status === "done" && hasTeam(j)));
  }
  const stopped = (j) =>
    j.status === "cancelled" ||
    j.status === "canceled" ||
    (j.action === "goal" &&
      j.status === "done" &&
      j.stopRequested &&
      !j.error &&
      !hasTeam(j) &&
      cancelledGoals.has(j.id) &&
      !failedStops.has(j.id));
  function jobLabel(j) {
    const t = task(j.taskId);
    if (t && decision(t)) return decision(t).decision === "approved" ? "Approved" : "Changes requested";
    if (replay() && t) return t.status.replaceAll("_", " ");
    if (replay() && state().now < Date.parse(report().at)) return "Queued";
    if (stopped(j)) return "Stopped";
    if (j.status === "cancelling" || (j.stopRequested && hasTeam(j))) return "Stopping";
    if (j.stopRequested && failedStops.has(j.id)) return "Check status";
    return hasTeam(j)
      ? "Delegated"
      : { running: "Working", queued: "Queued", dispatching: "Starting", done: "Done", blocked: "Blocked" }[
          j.status
        ] || j.status;
  }
  function stopButton(j) {
    if (!canStop(j)) return "";
    if (j.status === "cancelling" && !j.error) return '<span class="stop">Stopping…</span>';
    const group = j.action === "goal";
    return (
      '<button class="stop" type="button" data-cancel="' +
      esc(j.id) +
      '">' +
      icon("stop") +
      (j.status === "cancelling" ? (j.error ? "Retry stop" : "Stopping…") : group ? "Stop team" : "Stop") +
      "</button>"
    );
  }
  function jobFor(t) {
    return jobByTask.get(t.id);
  }
  function jobCard(j, expand = false) {
    const t = task(j.taskId),
      label = jobLabel(j);
    const result = replay() ? t?.comments?.[0]?.body : j.result || t?.comments?.[0]?.body;
    const reply =
      j.progress || (replay() && state().now < Date.parse(report().at) ? null : j.error) || result;
    const action = expand && t ? "task" : "job";
    return (
      '<div class="jobrow"><button type="button" class="card job" data-' +
      action +
      '="' +
      esc(action === "task" ? t.id : j.id) +
      '">' +
      '<span class="line"><span class="kind">' +
      esc((tags[j.action] || "Job") + (j.engine ? " · " + j.engine : "")) +
      "</span>" +
      pill(label, label.toLowerCase()) +
      "</span>" +
      "<strong>" +
      esc(name(j.slug)) +
      "</strong>" +
      (expand && reply
        ? '<span class="answer">' + esc(reply) + "</span>"
        : '<span class="preview">' + esc(short(j.text)) + "</span>") +
      '<span class="foot">' +
      esc(t?.code || time(j.at)) +
      " · " +
      esc(projectName(j.projectId)) +
      "</span></button>" +
      (canStop(j) ? stopButton(j) : "") +
      (report().studio && j.patch === "pending" && j.parent
        ? button("diff", j.id, "Review files", "smallbtn")
        : "") +
      "</div>"
    );
  }
  function activity(onlyActive = false) {
    const { jobs, done, running } = counts();
    const goals = new Set(jobs.filter((j) => j.action === "goal").map((j) => j.id));
    const rows = (onlyActive ? running : jobs.filter((j) => !goals.has(j.parent))).sort(
      (a, b) => Number(canStop(b)) - Number(canStop(a)) || Date.parse(b.at) - Date.parse(a.at),
    );
    return (
      (onlyActive ? button("tab", "activity", "‹  All activity", "back") : "") +
      "<h2>" +
      (onlyActive ? "In progress" : "Activity") +
      '</h2><div class="stack">' +
      (!onlyActive && done.length ? button("inbox", "1", "Review work (" + done.length + ")", "soft") : "") +
      (cards("activity", rows, (j) => jobCard(j)) ||
        empty(onlyActive ? "No active jobs." : "Your assignments will appear here.")) +
      (!enabled() ? workspaceLink() : "") +
      "</div>"
    );
  }
  function flow(id) {
    const job = actions().find((j) => j.id === id);
    if (!job) return button("tab", "activity", "‹  Activity", "back") + empty("Waiting for an update…");
    const list = chain(job),
      plan = list[0],
      goal = plan.action === "goal";
    const reportTask = task((goal ? list.find((j) => j.action === "summary") : job)?.taskId);
    return (
      button("tab", "activity", "‹  Activity", "back") +
      "<h2>" +
      (goal ? "Team goal" : esc(tags[job.action] || "Task")) +
      "</h2>" +
      (goal ? '<p class="goal-summary">' + esc(plan.text) + "</p>" : "") +
      (!plan.local && plan.routing ? hint(plan.routing) : "") +
      (local() && job.local
        ? '<div class="line">' +
          hint("Local plan · No AI calls") +
          '<button type="button" class="inline" data-copybrief="' +
          esc(job.id) +
          '">' +
          icon("copy") +
          "Copy brief</button></div>"
        : "") +
      '<div class="stack chain">' +
      list.map((j) => jobCard(j, true)).join("") +
      "</div>" +
      (reportTask && reportTask.status === "done" && job.action !== "chat" ? review(reportTask, false) : "") +
      (enabled() && (stopped(job) || (job.status === "blocked" && !job.stopRequested))
        ? button("retryjob", job.id, "Edit & retry", "go")
        : "") +
      (enabled() && job.action === "chat" ? button("resume", job.id, "Continue chat", "soft") : "") +
      (enabled() && job.action !== "chat"
        ? '<button class="quiet" data-talkto="' +
          esc(job.slug) +
          '" data-project="' +
          esc(job.projectId) +
          '">Talk to ' +
          esc(name(job.slug)) +
          "</button>"
        : "")
    );
  }
  function currentThread(slug) {
    const scope = slug + "|" + project;
    const latest = actions()
      .filter((j) => j.action === "chat" && j.slug === slug && j.projectId === project)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    return threads.has(scope) ? threads.get(scope) : latest?.thread || latest?.id;
  }
  function pendingMessage(j) {
    if (replay() && state().now < Date.parse(report().at))
      return task(j.taskId)?.comments[0]?.body || "Waiting for the report…";
    return (
      (j.status === "cancelled" ? "Stopped" : j.error) ||
      (!replay() ? j.result : "") ||
      task(j.taskId)?.comments[0]?.body ||
      {
        cancelled: "Stopped",
        cancelling: "Stopping…",
        queued: "Queued…",
        dispatching: "Assigning…",
        running: "Working on your request…",
        blocked: "The worker could not finish. Check the task.",
      }[j.status] ||
      "Waiting for the report…"
    );
  }
  function projectSelect() {
    return (
      '<label class="project-select"><span>Project</span><select id="work-project">' +
      projects()
        .map(
          (p) =>
            '<option value="' +
            esc(p.id) +
            '"' +
            (project === p.id ? " selected" : "") +
            ">" +
            esc(p.name) +
            "</option>",
        )
        .join("") +
      "</select></label>"
    );
  }
  function conversation(d) {
    const a = bySlug(d.slug);
    if (!a) return empty("This desk is unavailable.");
    chooseProject();
    const kind = d.kind,
      thread = currentThread(a.slug);
    const jobs = actions().filter((j) => j.slug === a.slug && j.projectId === project);
    const messages = jobs
      .filter((j) => j.action === "chat" && (j.thread || j.id) === thread)
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const explanations = {
      chat: "Ask about this project",
      assign: "Give " + a.name + " a task",
      goal: "What should your team achieve?",
    };
    const labels = { chat: "Send", assign: "Assign task", goal: "Delegate goal" };
    const placeholders = {
      chat: local() ? "Ask about tasks or blockers…" : "Message " + a.name + "…",
      assign: "Describe the task and expected result…",
      goal: "What should the team accomplish?",
    };
    const available = enabled();
    const history =
      kind === "chat"
        ? messages
            .map(
              (j) =>
                '<div class="bubble mine">' +
                esc(j.text) +
                '</div><div class="bubble"><strong>' +
                esc(a.name) +
                "</strong>" +
                esc(pendingMessage(j)) +
                stopButton(j) +
                '<div class="line"><small>' +
                esc(time(j.at)) +
                "</small>" +
                (j.taskId && task(j.taskId) ? button("task", j.taskId, "Task", "inline") : "") +
                (j.status === "done" && window.speechSynthesis
                  ? button("speak", j.id, reading === j.id ? "Stop" : "Listen", "inline")
                  : "") +
                "</div></div>",
            )
            .join("")
        : jobs
            .filter((j) => j.action === kind)
            .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
            .map((j) => jobCard(j))
            .join("");
    const current = jobs.filter(liveJob);
    const head =
      '<section class="chat-head"><div class="line">' +
      '<button class="entry human" data-seat="' +
      esc(a.slug) +
      '">' +
      avatar(a) +
      '<span class="copy"><strong>' +
      esc(a.name) +
      "</strong><small>" +
      esc(a.active ? "Working" : a.state === "Idle" ? "Available" : a.state) +
      "</small></span>" +
      icon("next") +
      "</button>" +
      (kind === "chat" && available && messages.length
        ? button("thread", a.slug, "New chat", "inline")
        : "") +
      "</div>" +
      '<div class="chat-tools">' +
      (report().studio
        ? button(
            "configure",
            a.slug,
            a.engine === "claude" ? "Claude Code" : a.engine === "codex" ? "Codex" : "DeepSeek",
            "engine-btn",
          )
        : projects().length
          ? projectSelect()
          : "") +
      (!state().flat ? button("visit", a.slug, "Visit desk", "smallbtn") : "") +
      "</div>" +
      '<nav class="choices" aria-label="Interaction">' +
      ["chat", "assign", ...(manager(a.slug) ? ["goal"] : [])]
        .map(
          (k) =>
            '<button type="button" aria-pressed="' +
            (kind === k) +
            '" data-compose="' +
            k +
            '">' +
            icon(k === "chat" ? "say" : k) +
            { chat: "Talk", assign: "Assign", goal: "Delegate" }[k] +
            "</button>",
        )
        .join("") +
      "</nav>" +
      (current.length && kind === "chat" && current.some((j) => j.action !== "chat")
        ? current
            .filter((j) => j.action !== "chat")
            .slice(0, 1)
            .map(
              (j) =>
                '<div class="working">' +
                button("job", j.id, short(j.text), "inline") +
                stopButton(j) +
                "</div>",
            )
            .join("")
        : "") +
      "</section>";
    if (!available)
      return (
        head +
        '<div class="stack">' +
        (history || empty(replay() ? "No recorded messages." : "This view is read-only.")) +
        "</div>" +
        workspaceLink()
      );
    if (!project)
      return head + empty("Create a project first.") + button("newproject", "1", "New project", "go");
    const code = a.slug + "|" + project + "|" + kind + "|" + (kind === "chat" ? thread || "" : "");
    const form =
      '<form id="command" data-code="' +
      esc(code) +
      '"><textarea required autocomplete="off" id="message" aria-label="Message" maxlength="1800" rows="2" placeholder="' +
      esc(placeholders[kind]) +
      '">' +
      esc(drafts.get(code) || "") +
      "</textarea>" +
      '<div class="line"><button type="button" id="mic" data-dictate title="Dictate on device" aria-label="Dictate a message">' +
      icon("microphone") +
      "</button>" +
      "<small>" +
      (report().studio && a.tools?.length
        ? a.tools.length + " MCP enabled"
        : local()
          ? kind === "chat"
            ? "Local · Saved reports"
            : "Local · Checklist only"
          : kind === "goal"
            ? "Uses multiple AI calls"
            : "Shift + Enter for a new line") +
      "</small>" +
      '<button class="primary" type="submit" ' +
      (submitting ? "disabled" : "") +
      ">" +
      labels[kind] +
      icon("up") +
      "</button></div></form>";
    const hints = report().studio
      ? kind === "goal"
        ? ["Audit this project", "Plan a launch"]
        : kind === "assign"
          ? ["Document this project", "Review for bugs"]
          : ["What is in this folder?", "What changed?"]
      : kind === "chat"
        ? [
            (manager(a.slug) || a.slug === "sales") && local() && project === report().defaultProjectId
              ? "Any sales?"
              : "What's blocked?",
            "Latest report",
            "What's next?",
          ]
        : kind === "assign"
          ? ["Review blockers", "Draft a follow-up"]
          : ["Validate an idea", "Plan outreach"];
    const suggestions =
      '<div class="suggestions">' + hints.map((h) => button("suggest", h, h, "suggest")).join("") + "</div>";
    const emptyThread =
      '<section class="blank">' +
      avatar(a) +
      "<h3>" +
      esc(explanations[kind]) +
      "</h3><p>" +
      (local()
        ? kind === "chat"
          ? "Search this desk’s saved reports."
          : "Create a local checklist without using AI."
        : kind === "goal"
          ? "I’ll delegate the work and summarize the results."
          : kind === "chat"
            ? "Ask for progress, blockers or next steps."
            : report().studio
              ? "Review file edits before applying them."
              : "You’ll get a report to review.") +
      "</p>" +
      suggestions +
      "</section>";
    return (
      '<div class="conversation">' +
      head +
      '<div id="messages" aria-live="polite">' +
      (history || emptyThread) +
      "</div>" +
      form +
      "</div>"
    );
  }
  function review(t, includeLink = true) {
    const job = jobByTask.get(t.id);
    const link =
      includeLink && job
        ? button(
            "job",
            job.id,
            job.parent || job.action === "goal" ? "View delegation or history" : "View activity",
            "setup",
          )
        : "";
    if (report().studio && job?.patch === "pending")
      return (
        '<div class="decision">' +
        button("diff", job.id, "Review " + job.count + (job.count === 1 ? " file" : " files"), "primary") +
        button("revise", t.id, "Request changes", "quiet") +
        "</div>" +
        link
      );
    const d = decision(t);
    if (d)
      return (
        '<div class="decision">' +
        pill(
          d.decision === "approved"
            ? job?.patch === "applied"
              ? "Files applied"
              : "Approved"
            : "Changes requested",
          d.decision === "approved" ? "done" : "warm",
        ) +
        "<p>" +
        esc(at(d.at)) +
        "</p>" +
        (d.text ? "<p>" + esc(d.text) + "</p>" : "") +
        "</div>" +
        link
      );
    if (
      !enabled() ||
      job?.action === "chat" ||
      (local() && !t.local) ||
      t.status !== "done" ||
      !t.version ||
      !t.comments.length
    )
      return link;
    return (
      '<div class="decision">' +
      '<div class="desk-actions">' +
      button("approve", t.id, "Approve", "primary") +
      button("revise", t.id, "Request changes") +
      "</div></div>" +
      link
    );
  }
  function showNotice(text) {
    $("notice").textContent = text;
    $("notice").hidden = false;
    clearTimeout(showNotice.timer);
    showNotice.timer = setTimeout(() => ($("notice").hidden = true), 5500);
  }
  function confirmAction(kind, t) {
    const create = kind === "project",
      approve = kind === "approve",
      label = create ? "Create project" : approve ? "Approve report" : "Request changes";
    const intro = create
      ? "<p>Create a project and a room for its work on this board.</p>"
      : "<p>" +
        esc(t.code) +
        " · " +
        esc(t.title) +
        '</p><div class="quote">' +
        esc(t.comments[0]?.body) +
        "</div>";
    const field = approve
      ? "<p>Record acceptance of this version. This does not execute any proposed actions.</p>"
      : '<textarea required id="feedback" rows="3" maxlength="' +
        (create ? "80" : "1200") +
        '" placeholder="' +
        (create ? "Project name" : "What should change in the next report?") +
        '" aria-label="' +
        (create ? "Project name" : "Feedback") +
        '"></textarea>';
    dialog(
      label,
      intro +
        '<form id="confirm">' +
        field +
        '<button type="submit" class="go">' +
        label +
        "</button></form>",
    );
    $("confirm").onsubmit = async (e) => {
      e.preventDefault();
      const args = create
        ? { action: kind, text: $("feedback").value.trim() }
        : {
            action: kind,
            taskId: t.id,
            version: t.version,
            ...(approve ? {} : { text: $("feedback").value.trim() }),
          };
      if (!approve && !args.text) return;
      const result = await send(args, e.submitter);
      if (!result) return;
      $("modal").close();
      if (create) {
        project = result.id;
        wing = Math.max(0, Math.floor(projects().findIndex((p) => p.id === project) / 3));
        open("rooms", { type: "project", id: project });
      } else if (!approve) open("activity", { type: "job", id: result.id });
      showNotice(create ? "Project created" : approve ? "Report approved" : "Revision requested");
    };
  }
  async function send(body, button) {
    if (submitting || !enabled()) return;
    submitting = true;
    if (button) button.disabled = true;
    const retryKey = JSON.stringify(body);
    const requestId = retries.get(retryKey) || crypto.randomUUID();
    retries.set(retryKey, requestId);
    try {
      if (local()) {
        const reply = offline().submit({ ...body, requestId });
        if (!offline().persistent)
          showNotice("Browser storage unavailable. Changes last until this tab closes.");
        retries.delete(retryKey);
        await refresh();
        return reply;
      }
      const res = await fetch("/api/office", {
        method: "POST",
        headers: { ...headers(), "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, requestId }),
        signal: AbortSignal.timeout(35000),
        redirect: "error",
      });
      const reply = await res.json();
      if (!res.ok) {
        if (res.status < 500 && res.status !== 408) retries.delete(retryKey);
        throw Error(reply.error || "Request rejected. Refresh the board.");
      }
      retries.delete(retryKey);
      await refresh();
      return reply;
    } catch (err) {
      const msg =
        err.name === "TimeoutError"
          ? "No receipt yet. Check Activity or retry the same message."
          : err.message;
      if ($("modal").open) {
        let p = $("confirm-error");
        if (!p) {
          p = document.createElement("p");
          p.id = "confirm-error";
          $("explain").append(p);
        }
        p.textContent = msg;
      } else showNotice(msg);
    } finally {
      submitting = false;
      if (button) button.disabled = false;
      if ($("command")) $("command").querySelector("[type=submit]").disabled = false;
    }
  }
  function cancelAudio() {
    if (recognition) {
      recognition.abort();
      recognition = null;
    }
    if (reading) window.speechSynthesis?.cancel();
    reading = null;
    document.querySelectorAll("[data-speak]").forEach((b) => (b.textContent = "Listen"));
  }
  function speak(id) {
    const previous = reading;
    cancelAudio();
    if (previous === id) return;
    const job = actions().find((j) => j.id === id);
    if (!job) return;
    const voice = window.speechSynthesis?.getVoices().find((v) => v.localService && v.lang.startsWith("en"));
    if (!voice) return showNotice("No local English voice is available on this device.");
    const line = new SpeechSynthesisUtterance(pendingMessage(job));
    line.voice = voice;
    reading = id;
    const label = () =>
      document
        .querySelectorAll("[data-speak]")
        .forEach((b) => (b.textContent = reading === b.dataset.speak ? "Stop" : "Listen"));
    label();
    line.onend = line.onerror = () => {
      if (reading === id) {
        reading = null;
        label();
      }
    };
    window.speechSynthesis.speak(line);
  }
  function dictate() {
    if (recognition) {
      recognition.stop();
      return;
    }
    const Engine = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Engine || !("processLocally" in Engine.prototype))
      return showNotice("Local dictation unavailable. Use your keyboard microphone or type your message.");
    const code = $("command")?.dataset.code;
    const input = new Engine();
    input.lang = "en-US";
    input.processLocally = true;
    input.interimResults = false;
    if (input.processLocally !== true) return showNotice("Offline dictation is unavailable.");
    input.onresult = (e) => {
      if ($("command")?.dataset.code !== code) return;
      const field = $("message");
      field.value = (field.value + " " + e.results[0][0].transcript).trim().slice(0, field.maxLength);
      drafts.set(code, field.value);
      field.focus();
    };
    input.onerror = () =>
      showNotice("Check microphone permission and the browser’s offline English speech pack.");
    input.onend = () => {
      recognition = null;
      if ($("mic")) $("mic").innerHTML = icon("microphone");
    };
    try {
      recognition = input;
      input.start();
      $("mic").textContent = "Stop";
    } catch {
      recognition = null;
      showNotice("Local microphone unavailable. Type your message instead.");
    }
  }
  function sizeMessage(el) {
    el.style.height = "auto";
    el.style.height = el.scrollHeight + "px";
  }
  function compose(slug, kind = "chat", projectId, text) {
    if (!bySlug(slug)) return;
    if (projectIds.has(projectId)) project = projectId;
    if (!enabled() && kind !== "chat") return setup();
    open("team", { type: "conversation", slug, kind });
    const field = $("message");
    if (!field) return;
    if (text !== undefined) {
      field.value = text.slice(0, field.maxLength);
      drafts.set($("command").dataset.code, field.value);
    }
    sizeMessage(field);
    if (!window.matchMedia?.("(pointer:coarse)").matches) field.focus({ preventScroll: true });
  }
  async function interrupt(j, b) {
    if (!canStop(j)) return showNotice("This job already ended.");
    const group = j.action === "goal";
    const stop = async (btn) => {
      const r = await send({ action: "cancel", jobId: j.id }, btn);
      if (!r) return;
      if (group) $("modal").close();
      const latest = actions().find((q) => q.id === j.id);
      showNotice(
        latest && stopped(latest)
          ? "Stopped"
          : latest?.error ||
              (latest?.status === "done" && !hasTeam(latest) ? "Job already finished" : "Stop requested"),
      );
    };
    if (!group) return stop(b);
    dialog(
      "Stop this goal?",
      '<p>Stop all unfinished assignments for this goal. Completed reports stay available.</p><form id="confirm"><button type="submit" class="danger">Stop team</button></form>',
    );
    $("confirm").onsubmit = (e) => {
      e.preventDefault();
      stop(e.submitter);
    };
  }
  $("drawer").addEventListener("keydown", (e) => {
    if (e.target.id === "message" && e.key === "Enter" && !e.shiftKey && !e.isComposing && !e.repeat) {
      e.preventDefault();
      if (!submitting && e.target.value.trim()) $("command").requestSubmit();
    }
  });
  $("drawer").addEventListener("input", (e) => {
    if (e.target.id === "message") {
      drafts.set($("command").dataset.code, e.target.value);
      sizeMessage(e.target);
    }
  });
  $("drawer").addEventListener("change", (e) => {
    if (e.target.id === "work-project") {
      project = e.target.value;
      open("team", state().detail);
    }
  });
  $("drawer").addEventListener("submit", async (e) => {
    if (e.target.id !== "command") return;
    e.preventDefault();
    const text = $("message").value.trim();
    if (!text) return;
    const d = state().detail,
      code = e.target.dataset.code,
      projectId = project;
    const action = d.kind,
      slug = d.slug,
      thread = action === "chat" ? currentThread(slug) : undefined;
    const message = $("message");
    message.readOnly = true;
    const result = await send({ action, slug, projectId, text, ...(thread ? { thread } : {}) }, e.submitter);
    message.readOnly = false;
    if (!result) return;
    drafts.delete(code);
    if (action === "chat") threads.set(slug + "|" + projectId, thread || result.id);
    if (state().detail !== d || project !== projectId) return;
    if (action === "chat") {
      open("team", d);
      $("message")?.focus();
    } else open("activity", { type: "job", id: result.id });
  });
  $("drawer").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const d = b.dataset,
      view = state().detail;
    if (d.cancel)
      return interrupt(
        actions().find((j) => j.id === d.cancel),
        b,
      );
    if (d.suggest && $("message")) {
      const samples = {
        "Audit this project":
          "Have the team review this folder, identify issues and propose a prioritized plan.",
        "Plan a launch":
          "Ask the researcher, engineer and writer to prepare a launch plan and draft a short launch announcement.",
        "Document this project":
          "Inspect the project and write a concise QUICKSTART.md with its purpose, setup and usage.",
        "Review for bugs": "Inspect these files for correctness issues, explain each one and propose fixes.",
        "Review blockers": "Review the current blockers and propose a next step for each one.",
        "Draft a follow-up": "Draft one follow-up email based on the latest report. Leave it unsent.",
        "Validate an idea":
          "Test whether a small business would pay for this offer. Identify evidence, risks and a low-cost experiment.",
        "Plan outreach":
          "Identify the best three prospects and draft personalized emails for my review. Do not send.",
      };
      const m = $("message");
      m.value = samples[d.suggest] || d.suggest;
      drafts.set($("command").dataset.code, m.value);
      sizeMessage(m);
      m.focus();
      return;
    }
    if (d.retryjob) {
      const j = actions().find((j) => j.id === d.retryjob);
      if (j)
        compose(
          j.slug,
          j.action === "goal" ? "goal" : j.action === "chat" ? "chat" : "assign",
          j.projectId,
          j.text,
        );
      return;
    }
    if (d.talkto) return compose(d.talkto, "chat", d.project);
    if (d.retask) {
      const t = task(d.retask);
      if (t) compose(t.slug, "assign", t.projectId, jobFor(t)?.text || t.description || t.title);
      return;
    }
    if (d.room) {
      if (report().studio && d.room.startsWith("project:")) return switchRoom(d.room.slice(8), true);
      if (d.room.startsWith("project:")) {
        project = d.room.slice(8);
        wing = Math.max(0, Math.floor(projects().findIndex((p) => p.id === project) / 3));
      }
      jump(d.room);
    } else if (d.showproject) {
      if (report().studio && d.showproject !== project) return switchRoom(d.showproject);
      project = d.showproject;
      wing = Math.max(0, Math.floor(projects().findIndex((p) => p.id === project) / 3));
      open("rooms", { type: "project", id: d.showproject });
    } else if (d.goalfor) {
      project = d.goalfor;
      const a = state().people.find((p) => manager(p.slug));
      if (a) open("team", { type: "conversation", slug: a.slug, kind: "goal" });
    } else if (d.newproject) confirmAction("project");
    else if (d.compose && view?.slug) compose(view.slug, d.compose);
    else if (d.thread) {
      threads.set(d.thread + "|" + project, "");
      open("team", view);
    } else if (d.resume) {
      const j = actions().find((j) => j.id === d.resume);
      if (!j) return;
      project = j.projectId;
      threads.set(j.slug + "|" + project, j.thread || j.id);
      open("team", { type: "conversation", slug: j.slug, kind: "chat" });
    } else if (d.approve || d.revise)
      confirmAction(d.approve ? "approve" : "revise", task(d.approve || d.revise));
    else if (d.job) open("activity", { type: "job", id: d.job });
    else if (d.inbox) open("activity", { type: "inbox" });
    else if ("setup" in d) setup();
    else if ("dictate" in d) dictate();
    else if (d.speak) speak(d.speak);
  });
  function view(tab, d, taskCard) {
    if (d?.type === "project") return projectView(d.id, taskCard);
    if (d?.type === "conversation") return conversation(d);
    if (d?.type === "running") return activity(true);
    if (d?.type === "job") return flow(d.id);
    if (d?.type === "inbox")
      return (
        button("tab", "activity", "‹  Activity", "back") +
        '<h2>Pending review</h2><div class="stack">' +
        (cards("inbox", counts().done, (t) => taskCard(t)) || empty("All caught up.")) +
        "</div>"
      );
    if (tab === "rooms") return rooms();
    if (tab === "activity") return activity();
    return "";
  }
  function meet(id) {
    if (id.startsWith("project:")) {
      if (report().studio && project !== id.slice(8)) return switchRoom(id.slice(8));
      project = id.slice(8);
      return open("rooms", { type: "project", id: project });
    }
    if (enabled() || actions().some((j) => j.slug === id && j.action === "chat")) {
      const last = actions()
        .filter((j) => j.slug === id && j.action === "chat")
        .at(-1);
      if (!enabled() && last) project = last.projectId;
      return compose(id);
    }
    inspect(id);
  }
  return {
    send,
    sizeMessage,
    newProject: () => confirmAction("project"),
    index,
    compose,
    manager,
    stopButton,
    jobFor,
    canStop,
    showNotice,
    workspaceLink,
    reset: () => {
      cancelAudio();
      drafts.clear();
      retries.clear();
      threads.clear();
      project = "";
      wing = 0;
    },
    setProject: (id) => {
      project = id;
      wing = Math.max(0, Math.floor(projects().findIndex((p) => p.id === project) / 3));
    },
    project: () => projectIds.get(chooseProject()),
    headers,
    launch,
    enabled,
    review,
    view,
    meet,
    locate,
    roomName,
    visibleProjects,
    cancelAudio,
    ledger,
    decision,
    counts,
    setup,
  };
};
