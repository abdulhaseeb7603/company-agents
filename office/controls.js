// Owner commands travel only to the loopback office that issued this tab's capability.
// Exported pages never read a capability, even when opened with a fragment.
window.makeDesk = function ({
  $,
  saved,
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
  const enabled = () =>
    !saved &&
    !!key &&
    !!report().control &&
    report().board &&
    report().projectsAvailable !== false &&
    !state().stale;
  // Snapshot-local indexes. Never carry an approval over to a new report version.
  const projects = () => report().projects || [];
  let jobs = [],
    projectIds = new Map(),
    managers = new Set();
  const decisions = new Map();
  function index() {
    const { people, now, taskIds } = state();
    managers = new Set(people.map((a) => a.manager).filter(Boolean));
    projectIds = new Map(projects().map((p) => [p.id, p]));
    const log = ledger();
    jobs = (log?.jobs || []).filter((j) => Date.parse(j.at) <= now);
    decisions.clear();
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
    '<button type="button" class="setup" data-setup>How to enable live controls ' +
    icon("next") +
    "</button>";
  function setup() {
    dialog(
      "Open the live office",
      "<p>Install the updated Company Agents CLI, then open a terminal in your initialized company directory. Run</p><pre>company-agents office --control</pre>" +
        "<p>Open the private URL printed in that terminal. It gives this tab permission to create jobs and record decisions. Keep it private.</p>" +
        "<p>Saved runs show past work. They never contact an agent or change a board. The live team requires Paperclip and a configured model.</p>",
    );
  }
  function chooseProject() {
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
      (enabled() ? button("newproject", "1", "+ Project", "smallbtn") : "") +
      "</div>" +
      '<div class="stack">' +
      cards("projects", all, (p) => {
        const n = (state().byProject.get(p.id) || []).length;
        return (
          '<div class="roomrow"><button class="roomproject" data-showproject="' +
          esc(p.id) +
          '"><strong>' +
          esc(p.name) +
          "</strong><small>" +
          n +
          " tasks</small></button>" +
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
          (manager(a.slug) ? button("compose", "goal", "Set goal", "primary") : "")
        : "") +
      "</div>"
    );
  }
  function counts() {
    const jobs = actions(),
      done = state().tasks.filter(
        (t) => t.status === "done" && t.comments.length && t.version && !decision(t),
      );
    return { jobs, done };
  }
  function chain(job) {
    const rows = actions();
    const goal = job.action === "goal" ? job.id : job.parent;
    const parent = rows.find((j) => j.id === goal && j.action === "goal");
    return parent ? [parent, ...rows.filter((j) => j.parent === goal)] : [job];
  }
  function jobLabel(j) {
    const t = task(j.taskId);
    if (t && decision(t)) return decision(t).decision === "approved" ? "approved" : "changes requested";
    if (saved && t) return t.status.replaceAll("_", " ");
    if (saved && state().now < Date.parse(report().at)) return "queued";
    return j.status;
  }
  function jobCard(j, expand = false) {
    const t = task(j.taskId);
    const s = jobLabel(j);
    const result = saved ? t?.comments?.[0]?.body : j.result || t?.comments?.[0]?.body;
    const reply = (saved && state().now < Date.parse(report().at) ? null : j.error) || result;
    const action = expand && t ? "task" : "job";
    return (
      '<button type="button" class="card job" data-' +
      action +
      '="' +
      esc(action === "task" ? t.id : j.id) +
      '"><span class="line"><span class="kind">' +
      esc(tags[j.action] || "Job") +
      "</span>" +
      pill(s, ["done", "approved"].includes(s) ? "done" : s) +
      "</span><strong>" +
      esc(name(j.slug)) +
      "</strong>" +
      '<p class="preview">' +
      esc(short(j.text)) +
      "</p>" +
      (expand && reply ? '<span class="answer">' + esc(reply) + "</span>" : "") +
      '<span class="foot">' +
      esc(t?.code || time(j.at)) +
      " · " +
      esc(projectName(j.projectId)) +
      "</span></button>"
    );
  }
  function activity() {
    const { jobs, done } = counts();
    const goals = new Set(jobs.filter((j) => j.action === "goal").map((j) => j.id));
    const roots = jobs
      .filter((j) => !goals.has(j.parent))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return (
      '<h2>Activity</h2><div class="stack">' +
      (done.length ? button("inbox", "1", "Review completed work (" + done.length + ")", "soft") : "") +
      (cards("activity", roots, (j) => jobCard(j)) ||
        empty(
          "Talk to an agent, assign a task or give the manager a goal. Your requests will appear here.",
        )) +
      (!enabled() ? workspaceLink() : "") +
      "</div>"
    );
  }
  function flow(id) {
    const job = actions().find((j) => j.id === id);
    if (!job)
      return button("tab", "activity", "‹  Activity", "back") + empty("Waiting for the board to update.");
    const list = chain(job);
    const goal = list[0].action === "goal";
    const plan = list[0];
    return (
      button("tab", "activity", "‹  Activity", "back") +
      title(projectName(job.projectId)) +
      "<h2>" +
      (goal ? "Delegation" : esc(tags[job.action])) +
      "</h2>" +
      (goal ? '<div class="goal-summary">' + esc(plan.text) + "</div>" : "") +
      (goal && plan.routing ? hint("Routing · " + plan.routing) : "") +
      (goal
        ? hint("Open any step to inspect its report. The manager summarizes the completed assignments.")
        : "") +
      '<div class="stack chain">' +
      list.map((j) => jobCard(j, true)).join("") +
      "</div>" +
      (enabled() && job.action === "chat" ? button("resume", job.id, "Continue conversation", "soft") : "")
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
    if (saved && state().now < Date.parse(report().at))
      return task(j.taskId)?.comments[0]?.body || "Waiting for the report…";
    return (
      j.error ||
      (!saved ? j.result : "") ||
      task(j.taskId)?.comments[0]?.body ||
      {
        queued: "Queued for this desk…",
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
      chat: "Ask a question about this project. The agent can refer to earlier turns in this conversation.",
      assign:
        "Describe one deliverable and how you will judge it. The agent will return a report for review.",
      goal: "The manager will break down the goal, assign specialists and report back. This can start several model runs.",
    };
    const labels = { chat: "Send", assign: "Assign task", goal: "Delegate goal" };
    const placeholders = {
      chat: "What should I check first?",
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
    const head =
      '<div class="line">' +
      button("seat", a.slug, "‹  Desk", "back") +
      (kind === "chat" && available && messages.length
        ? button("thread", a.slug, "New chat", "inline")
        : "") +
      "</div>" +
      '<div class="entry brief">' +
      avatar(a) +
      '<span class="copy"><strong>' +
      esc(a.name) +
      "</strong><small>" +
      esc(a.state) +
      "</small></span></div>" +
      '<nav class="choices">' +
      ["chat", "assign", ...(manager(a.slug) ? ["goal"] : [])]
        .map((k) =>
          button(
            "compose",
            k,
            { chat: "Talk", assign: "Assign", goal: "Goal" }[k],
            k === kind ? "chosen" : "",
          ),
        )
        .join("") +
      "</nav>" +
      (projects().length ? projectSelect() : "");
    if (!available)
      return (
        head +
        '<div class="stack">' +
        (history || empty("No recorded messages in this view.")) +
        "</div>" +
        workspaceLink()
      );
    if (!project)
      return (
        head +
        empty("Choose or create a project before assigning work.") +
        button("newproject", "1", "New project", "go")
      );
    const code = a.slug + "|" + project + "|" + kind + "|" + (kind === "chat" ? thread || "" : "");
    const form =
      '<form id="command" data-code="' +
      esc(code) +
      '"><textarea required autocomplete="off" id="message" aria-label="Message" maxlength="1800" rows="3" placeholder="' +
      esc(placeholders[kind]) +
      '">' +
      esc(drafts.get(code) || "") +
      "</textarea>" +
      '<div class="line"><button type="button" id="mic" data-dictate aria-label="Dictate a message">' +
      icon("microphone") +
      'Dictate</button><button class="primary" type="submit" ' +
      (submitting ? "disabled" : "") +
      ">" +
      labels[kind] +
      icon("next") +
      "</button></div></form>";
    const stream = '<div id="messages" aria-live="polite">' + history + "</div>";
    return (
      head +
      (kind !== "chat" || !messages.length ? hint(explanations[kind]) : "") +
      (kind === "chat" ? stream + form : form + stream)
    );
  }
  function review(t) {
    const job = actions().find((j) => j.taskId === t.id);
    const link = job
      ? button(
          "job",
          job.id,
          job.parent || job.action === "goal" ? "View delegation or history" : "View activity",
          "setup",
        )
      : "";
    const d = decision(t);
    if (d)
      return (
        '<div class="decision">' +
        pill(
          d.decision === "approved" ? "Approved" : "Changes requested",
          d.decision === "approved" ? "done" : "warm",
        ) +
        "<p>" +
        esc(at(d.at)) +
        "</p>" +
        (d.text ? "<p>" + esc(d.text) + "</p>" : "") +
        "</div>" +
        link
      );
    if (!enabled() || t.status !== "done" || !t.version || !t.comments.length) return link;
    return (
      '<div class="decision">' +
      title("Founder decision") +
      hint("Approval accepts this report only. It cannot send mail, publish work or spend money.") +
      '<div class="desk-actions">' +
      button("approve", t.id, "Approve report", "primary") +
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
      if ($("mic")) $("mic").textContent = "Dictate";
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
  $("drawer").addEventListener("input", (e) => {
    if (e.target.id === "message") drafts.set($("command").dataset.code, e.target.value);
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
    if (d.room) {
      if (d.room.startsWith("project:")) {
        project = d.room.slice(8);
        wing = Math.max(0, Math.floor(projects().findIndex((p) => p.id === project) / 3));
      }
      jump(d.room);
    } else if (d.showproject) open("rooms", { type: "project", id: d.showproject });
    else if (d.goalfor) {
      project = d.goalfor;
      const a = state().people.find((p) => manager(p.slug));
      if (a) open("team", { type: "conversation", slug: a.slug, kind: "goal" });
    } else if (d.newproject) confirmAction("project");
    else if (d.compose && view?.slug)
      open("team", { type: "conversation", slug: view.slug, kind: d.compose });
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
      project = id.slice(8);
      return open("rooms", { type: "project", id: project });
    }
    if (enabled() || actions().some((j) => j.slug === id && j.action === "chat")) {
      const last = actions()
        .filter((j) => j.slug === id && j.action === "chat")
        .at(-1);
      if (!enabled() && last) project = last.projectId;
      return open("team", { type: "conversation", slug: id, kind: "chat" });
    }
    inspect(id);
  }
  return {
    index,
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
