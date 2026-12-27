// Offline planning for an exported run. Persist only new founder commands. The
// replay, its reports and its credentials never enter browser storage.
window.officePractice = function (original, onChange = () => {}) {
  const history = original.history || original.control || {};
  const people = new Map(original.agents.map((a) => [a.slug, a]));
  const base = original.projects || [];
  const scope = JSON.stringify([
    original.company,
    original.at,
    base.map((p) => p.id),
    original.agents.map((a) => a.id || a.slug),
    original.tasks.map((t) => [t.id, t.version]),
  ]);
  let hash = 2166136261;
  for (let i = 0; i < scope.length; i++) hash = Math.imul(hash ^ scope.charCodeAt(i), 16777619);
  const key = "office.practice.v1." + (hash >>> 0).toString(36);
  const iso = (n) => new Date(n).toISOString();
  const check = (ok, message) => {
    if (!ok) throw Error(message);
  };
  const clip = (s, n = 130) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
  const lead = {
    sales: "Draft a customer introduction",
    research: "Check buyer demand",
    operations: "Check the economics",
    product: "Define the smallest test",
  };
  const playbooks = {
    research:
      "1. Find three buyers who recently faced this problem.\n2. Ask what happened last time, how long it took and what they paid.\n3. Record exact quotes and look for a repeated cost.",
    sales:
      "1. Choose a buyer with a specific public signal.\n2. Draft a note using this opener.\n“Hi [name], I noticed [signal]. How do you handle [pain] today? Could I show you a short example?”\n3. Verify the details and review before sending.",
    product:
      "1. Choose one customer input and one measurable outcome.\n2. Make a sample with synthetic data.\n3. Compare time and errors with the current workflow.",
    operations:
      "1. Estimate minutes saved per order × hourly rate ÷ 60.\n2. Subtract variable cost per order.\n3. Divide setup cost by positive net savings and round up. If savings are zero or negative, stop.",
    general:
      "1. Name the customer and the outcome.\n2. Choose one small test and a deadline.\n3. Record the evidence needed for a go or stop decision.",
  };
  function specialists(manager, text) {
    const words = text.toLowerCase();
    const priority = {
      sales: /sales|lead|outreach|customer|pitch|email|prospect|buyer/,
      research: /research|verify|demand|customer|interview|validat|market/,
      product: /demo|product|test|build|design|prototyp|pilot|mvp/,
      operations: /operat|price|budget|cost|fee|margin|break.even|profit/,
    };
    const rank = (a) =>
      Number(
        (Object.hasOwn(priority, a.slug) && priority[a.slug].test(words)) ||
          words.includes(a.slug.toLowerCase()),
      );
    return original.agents
      .filter((a) => a.manager === manager && a.slug !== manager)
      .sort((a, b) => rank(b) - rank(a))
      .slice(0, 3);
  }
  const managers = new Set(original.agents.map((a) => a.manager).filter(Boolean));
  function answer(question, rows, decisions, slug, projectId) {
    const byDate = rows.slice().sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));
    const desc = (t) => t.code + " · " + clip(t.title, 95);
    const first = (t) =>
      clip(
        (t.note || t.comments?.[0]?.body || t.description || t.title)
          .replace(/^\[[^\]]+\]\s*/, "")
          .replace(/\s+/g, " ")
          .trim(),
        200,
      );
    const ids = new Set(question.toLowerCase().match(/[a-z0-9_-]+/g));
    const exact = byDate.find((t) => t.code && ids.has(t.code.toLowerCase()));
    if (exact) return desc(exact) + "\n" + first(exact);
    if (/^(hi|hello|hey|help|what can you do)\b/i.test(question.trim()) && question.trim().length < 20)
      return "Ask about recent reports, blockers or next steps. Assign a task to build a local checklist. Open the live office for AI responses.";
    // CRM figures describe the original company export, not a new project.
    if (projectId === original.defaultProjectId && (slug === "sales" || managers.has(slug))) {
      const { stats, idea, drafts = [] } = original;
      const source = original.mode === "test" ? "Saved test CRM" : "Saved CRM";
      if (idea && /\b(idea|offer|business model)\b/i.test(question)) return source + " · " + clip(idea, 220);
      if (
        stats &&
        /\b(drafts?|prospects?|leads?|sent|sold|sales|paid|customers?|emails?|revenue|outreach)\b/i.test(
          question,
        )
      ) {
        const count = drafts.filter((d) => d.status === "draft").length;
        return (
          source +
          " · " +
          stats.signals +
          " prospects · " +
          count +
          (count === 1 ? " draft · " : " drafts · ") +
          stats.sent +
          " sent · " +
          stats.paid +
          " paid"
        );
      }
    }
    const blocked = byDate.filter((t) => t.status === "blocked");
    const running = byDate.filter((t) => ["running", "in_progress", "todo", "queued"].includes(t.status));
    const recent = byDate.filter((t) => t.status === "done" && t.comments?.length);
    if (/block|stuck|issue|obstacle|delay/i.test(question))
      return blocked.length
        ? blocked
            .slice(0, 2)
            .map((t) => desc(t) + "\n" + first(t))
            .join("\n")
        : "No blockers recorded for this desk in this project.";
    if (/next|priorit|first|should|review/i.test(question)) {
      const t = recent.find((t) => !decisions.some((d) => d.taskId === t.id && d.version === t.version));
      if (running.length) return "In progress · " + desc(running[0]);
      if (blocked.length) return "Check the blocker on " + desc(blocked[0]) + "\n" + first(blocked[0]);
      return t
        ? "Review " + desc(t) + "\n" + first(t)
        : "No pending review. Assign a checklist for the next test.";
    }
    if (/status|progress|working|doing|overview|update/i.test(question))
      return (
        running.length +
        " active · " +
        blocked.length +
        " blocked · " +
        recent.length +
        " reports" +
        (running[0] || recent[0] ? "\n" + desc(running[0] || recent[0]) : "")
      );
    const keywords =
      question
        .toLowerCase()
        .match(/[\p{L}\p{N}]{4,}/gu)
        ?.filter(
          (w) => !["what", "when", "have", "with", "your", "about", "this", "that", "from"].includes(w),
        ) || [];
    const hit = recent.find((t) => {
      const context = (t.title + " " + first(t)).toLowerCase();
      return keywords.some((w) => context.includes(w));
    });
    const report =
      hit || (/recent|latest|summary|summari[sz]e|report|done|last/i.test(question) && recent[0]);
    if (report) return desc(report) + "\n" + first(report);
    return "Local search covers this project’s saved work. Ask about blockers, recent reports or next steps. Open the live office for an AI answer.";
  }
  // Replay commands and scheduled checklist releases in chronological order.
  // Reloading or hiding a tab cannot duplicate an assignment or change a reply.
  function build(log, now) {
    const projects = [...base],
      jobs = [],
      tasks = [],
      approvals = [],
      pending = new Map(),
      receipts = new Map();
    const queue = (job, at, delay) => {
      const stamp = iso(at);
      const task = {
        local: true,
        id: "local-" + job.id,
        version: job.id,
        code: "L-" + (tasks.length + 1),
        slug: job.slug,
        projectId: job.projectId,
        title: clip(job.text, 110),
        description: job.text,
        created: stamp,
        updated: stamp,
        started: stamp,
        status: "in_progress",
        comments: [],
      };
      tasks.push(task);
      Object.assign(job, {
        local: true,
        status: "running",
        taskId: task.id,
        at: stamp,
        readyAt: iso(at + delay),
      });
      jobs.push(job);
      pending.set(job.id, { job, task, due: at + delay });
      return job;
    };
    const done = (item, result, stopped = false) => {
      const { job, task, due } = item;
      pending.delete(job.id);
      delete job.readyAt;
      job.status = task.status = stopped ? "cancelled" : "done";
      task.finished = task.updated = iso(due);
      if (stopped) {
        job.stopRequested = true;
        return;
      }
      job.result = result;
      task.comments = [{ body: result, at: task.finished }];
    };
    function advance(time) {
      for (;;) {
        let next;
        for (const item of pending.values()) if (!next || item.due < next.due) next = item;
        if (!next || next.due > time) return next?.due;
        const { job: j, due } = next;
        const { id, slug, projectId, text } = j;
        if (j.action === "goal") {
          const team = specialists(slug, text);
          j.routing = "Local checklist";
          const lines = team.map((a, i) => {
            const step = Object.hasOwn(lead, a.slug) ? lead[a.slug] : "Prepare a test";
            queue(
              {
                id: id + "-" + i,
                action: "delegate",
                parent: id,
                slug: a.slug,
                projectId,
                text: step + " · " + text,
              },
              due,
              6000 + 1000 * i,
            );
            return a.name + " · " + step;
          });
          done(next, lines.join("\n"));
        } else if (j.action === "summary") {
          const steps = jobs.filter((x) => x.parent === j.parent && x.action === "delegate");
          done(
            next,
            "Local plan · " +
              clip(text) +
              "\n" +
              steps
                .map((x) => people.get(x.slug).name + " · " + tasks.find((t) => t.id === x.taskId).code)
                .join("\n") +
              "\nReview the checklists before executing the work.",
          );
        } else {
          done(
            next,
            "Local checklist · " +
              clip(text) +
              "\n" +
              (Object.hasOwn(playbooks, slug) ? playbooks[slug] : playbooks.general),
          );
          if (
            j.action === "delegate" &&
            jobs.filter((x) => x.parent === j.parent).every((x) => x.status === "done")
          ) {
            const plan = jobs.find((x) => x.id === j.parent);
            queue(
              {
                id: plan.id + "-summary",
                action: "summary",
                projectId,
                slug: plan.slug,
                parent: plan.id,
                text: plan.text,
              },
              due,
              1000,
            );
          }
        }
      }
    }
    for (const cmd of log) {
      const { action, slug, projectId, thread, at, requestId, text } = cmd;
      check(
        typeof requestId === "string" &&
          /^[a-zA-Z0-9_-]{1,100}$/.test(requestId) &&
          !receipts.has(requestId) &&
          Number.isFinite(at),
        "Invalid local command.",
      );
      advance(at);
      let id = requestId;
      if (action === "cancel") {
        const target = jobs.find((j) => j.id === cmd.jobId);
        const affected = [...pending.values()].filter(
          (x) => x.job === target || (target?.action === "goal" && x.job.parent === target.id),
        );
        check(affected.length, "This task has already ended.");
        target.stopRequested = true;
        for (const item of affected) done({ ...item, due: at }, "", true);
        id = target.id;
      } else if (action === "project") {
        check(
          text.length <= 100 && !projects.some((p) => p.name.toLowerCase() === text.toLowerCase()),
          "Choose a short, unique project name.",
        );
        projects.push({ id, name: text, local: true });
      } else if (action === "approve" || action === "revise") {
        const t = tasks.find((t) => t.id === cmd.taskId);
        check(
          t?.status === "done" && t.version === cmd.version && !approvals.some((a) => a.taskId === t.id),
          "Select an unreviewed local result.",
        );
        approvals.push({
          local: true,
          taskId: t.id,
          version: t.version,
          decision: action === "approve" ? "approved" : "changes_requested",
          at: iso(at),
          text,
        });
        if (action === "approve") id = t.id;
        else
          queue(
            {
              id,
              slug: t.slug,
              projectId: t.projectId,
              action,
              text: clip(t.title, 80) + " · " + text,
              parent: t.id,
              reviewedVersion: t.version,
            },
            at,
            8000,
          );
      } else {
        check(
          ["chat", "assign", "goal"].includes(action) &&
            people.has(slug) &&
            projects.some((p) => p.id === projectId),
          "Choose an agent and project.",
        );
        if (action === "goal") check(specialists(slug, text).length, "Choose a manager with direct reports.");
        const job = { id, slug, projectId, action, text };
        if (action === "chat") {
          const previous = [...(history.jobs || []), ...jobs];
          check(
            !thread ||
              previous.some(
                (j) => j.id === thread && j.action === "chat" && j.slug === slug && j.projectId === projectId,
              ),
            "Start a new chat.",
          );
          const chatIds = new Set(previous.filter((j) => j.action === "chat").map((j) => j.taskId));
          const team = /team|everyone|department|delegat/i.test(text);
          const rows = [...original.tasks, ...tasks].filter(
            (t) =>
              t.projectId === projectId &&
              (t.slug === slug || (team && people.get(t.slug)?.manager === slug)) &&
              !chatIds.has(t.id),
          );
          const result = answer(text, rows, [...(history.approvals || []), ...approvals], slug, projectId);
          queue({ ...job, thread: thread || id }, at, 0);
          done(pending.get(id), result);
        } else queue(job, at, action === "goal" ? 2000 : 8000);
      }
      receipts.set(requestId, id);
    }
    const due = advance(now);
    const control = {
      jobs: [...(history.jobs || []), ...jobs],
      approvals: [...(history.approvals || []), ...approvals],
    };
    return {
      due,
      receipts,
      report: {
        ...original,
        local: true,
        at: iso(now),
        projects,
        control,
        tasks: [...original.tasks, ...tasks],
      },
    };
  }
  let log = [],
    timer,
    state,
    storage,
    persistent = false;
  const offset = Math.max(0, (Date.parse(original.at) || 0) - Date.now());
  const now = () => Math.max(Date.now() + offset, log.at(-1)?.at || 0);
  function update(next, computed = build(next, now())) {
    clearTimeout(timer);
    log = next;
    state = computed;
    if (state.due)
      timer = setTimeout(
        () => {
          update(log);
          onChange();
        },
        Math.max(1, state.due - now()),
      );
  }
  try {
    storage = window.localStorage;
    const stored = JSON.parse(storage?.getItem(key) || "[]");
    if (Array.isArray(stored)) {
      update(stored);
      persistent = !!storage;
    }
  } catch {
    persistent = false;
  }
  if (!state) update([]);
  function save(next) {
    const computed = build(next, now());
    try {
      if (next.length) storage?.setItem(key, JSON.stringify(next));
      else storage?.removeItem(key);
      persistent = !!storage;
    } catch {
      persistent = false;
    }
    update(next, computed);
  }
  function submit(input) {
    const { action, slug, projectId, thread, jobId, taskId, version } = input;
    const text = typeof input.text === "string" ? input.text.trim() : "";
    check(
      (text || ["approve", "cancel"].includes(action)) && text.length <= 3000 && !text.includes("\0"),
      "Enter up to 3,000 characters.",
    );
    check(
      !/#control=|\bBearer +|--approve[= ]|\b(?:password|api[_-]?key|access[_-]?token)\s*[:=]|\b(?:owner approved|review|approval(?: code)?)[ :=]+[a-f\d]{12}\b/i.test(
        text,
      ),
      "Remove credentials and approval codes.",
    );
    const requestId = input.requestId || crypto.randomUUID();
    const fields = { action, slug, projectId, thread, jobId, taskId, version, text, requestId };
    const previous = log.find((c) => c.requestId === requestId);
    if (previous)
      check(
        Object.keys(fields).every((k) => fields[k] === previous[k]),
        "Choose a new request ID.",
      );
    else save([...log, { ...fields, at: now() }]);
    return { id: state.receipts.get(requestId) };
  }
  return {
    snapshot() {
      if (state.due <= now()) update(log);
      return state.report;
    },
    submit,
    reset() {
      save([]);
      onChange();
    },
    destroy() {
      clearTimeout(timer);
    },
    get persistent() {
      return persistent;
    },
  };
};
