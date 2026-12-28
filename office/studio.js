// Loaded by the loopback application only. There are no filesystem commands in HTML exports.
window.folderStudio = function ({ $, esc, icon, desk, dialog, open, switchRoom, read }) {
  const modal = $("modal"),
    panel = $("drawer"),
    tab = document.querySelector("[data-tab=drafts]");
  const state = () => read().studio;
  const engine = (k) => ({ codex: "Codex", claude: "Claude Code", deepseek: "DeepSeek" })[k];
  const room = () => read().defaultProjectId;
  const job = (id) => read().control.jobs.find((j) => j.id === id);
  const btn = (key, value, label, cls = "quiet") =>
    `<button type="button" class="${cls}" data-${key}="${esc(value)}">${label}</button>`;
  const input = (id, label, value = "", extra = "") =>
    `<label class="field"><span>${label}</span><input id="${id}" value="${esc(value)}" autocomplete="off" ${extra}></label>`;
  const textarea = (id, label, value = "", rows = 4, extra = "") =>
    `<label class="field"><span>${label}</span><textarea id="${id}" rows="${rows}" ${extra}>${esc(value)}</textarea></label>`;
  const title = (caption, extra = "") => `<div class="line st-cap"><strong>${caption}</strong>${extra}</div>`;
  const route = (key, v, label, svg = "plus") => btn(key, v, icon(svg) + label, "smallbtn");
  function paint(active) {
    if (!tab) return;
    if (active && tab.dataset.tab !== "studio") {
      tab.dataset.tab = "studio";
      tab.innerHTML = 'Studio<span id="mailcount" hidden></span>';
      document.body.classList.add("studio-mode");
    }
  }
  async function detail(prop, value) {
    const res = await fetch("/api/studio?" + new URLSearchParams({ [prop]: value }), {
      headers: desk.headers(),
      cache: "no-store",
      redirect: "error",
    });
    const data = await res.json();
    if (!res.ok) throw Error(data.error);
    return data;
  }
  function show(caption, body, wide = false) {
    dialog(caption, '<div class="st-body">' + body + "</div>");
    modal.classList.toggle("wide", wide);
    modal.scrollTop = 0;
  }
  modal.addEventListener("close", () => {
    if (!modal.open) modal.classList.remove("wide");
  });
  const error = (msg) => {
    let p = $("confirm-error");
    if (!p) {
      p = document.createElement("p");
      p.id = "confirm-error";
      $("explain").append(p);
    }
    p.textContent = msg;
    p.scrollIntoView({ block: "nearest" });
  };
  function edit(caption, body, save, extract, done, footer = "") {
    const rid = room();
    show(
      caption,
      `<form class="st-form" id="setup-form">${body}<div class="st-actions">${footer}<button type="submit" class="primary">${esc(save)}</button></div></form>`,
    );
    $("setup-form").onsubmit = async (e) => {
      e.preventDefault();
      $("confirm-error")?.remove();
      if (rid !== room()) return error("The room changed. Reopen settings.");
      try {
        const payload = extract(new FormData(e.target));
        const response = await desk.send(
          { ...payload, ...(payload.action === "folder" ? {} : { projectId: rid }) },
          e.submitter,
        );
        if (!response) return;
        modal.close();
        done?.(response.id);
      } catch (e) {
        error(e.message);
      }
    };
  }
  function folder() {
    edit(
      "Open folder",
      input("folder-path", "Project path", state().path, 'required spellcheck="false"') +
        `<div class="st-dir"><div class="line">${btn("browse", "up", "↑ Parent", "smallbtn")}${btn("browse", "home", "Home", "smallbtn")}${btn("browse", "go", "Browse", "smallbtn")}</div><div id="directories"></div></div>` +
        input("folder-name", "Room name", "", "maxlength=68 placeholder='Use folder name'") +
        "<small>Choose a trusted project. Agents can send selected files to their model. Keep secrets outside this folder.</small>",
      "Open room",
      () => ({
        action: "folder",
        path: $("folder-path").value.trim(),
        name: $("folder-name").value.trim() || undefined,
      }),
      (id) => switchRoom(id),
    );
    const path = $("folder-path"),
      box = $("directories");
    let view,
      version = 0;
    async function load(p) {
      const n = ++version;
      try {
        const v = await detail("path", p);
        if (version !== n || !box.isConnected) return;
        view = v;
        path.value = v.dir;
        box.innerHTML =
          v.items
            .map((d, i) =>
              btn("dir", i, icon("roomsicon") + "<span>" + esc(d.name) + "</span>" + icon("next"), "st-link"),
            )
            .join("") +
          (v.more
            ? "<small>Paste a full path for other folders.</small>"
            : v.items.length
              ? ""
              : "<small>No subfolders here</small>");
        box.scrollTop = 0;
      } catch (e) {
        box.textContent = e.message;
      }
    }
    path.oninput = () => {
      version++;
    };
    $("setup-form").onclick = (e) => {
      const d = e.target.closest("button")?.dataset;
      if (!d) return;
      if (d.browse)
        load(
          d.browse === "up"
            ? view?.parent || path.value
            : d.browse === "home"
              ? view?.home || path.value
              : path.value,
        );
      if (d.dir !== undefined) load(view.items[Number(d.dir)].path);
    };
    load(path.value);
    path.select();
  }
  const summary = () =>
    `<div class="st-mini">${route("configure", "new", "Agent")}${btn("switch", "studio", icon("bolt") + "Skills & tools", "smallbtn")}</div>`;
  const configure = (a) =>
    btn(
      "configure",
      a.slug,
      icon("bolt") +
        esc(engine(a.engine)) +
        " · " +
        a.skills.length +
        " skills · " +
        a.tools.length +
        " tools" +
        icon("next"),
      "st-config",
    );
  const styleEngine = (e) =>
    `<span class="st-brand brand-${e}">${e === "codex" ? "›_" : e === "claude" ? "✳" : "D"}</span>`;
  function settings() {
    const st = state(),
      rows = (kind, items) =>
        items
          .map((s) =>
            btn(
              kind,
              s.id,
              icon(kind === "tool" ? "bolt" : "report") + "<span>" + esc(s.name) + "</span>" + icon("next"),
              "st-link",
            ),
          )
          .join("");
    const pending = read().control.jobs.filter((j) => j.patch === "pending");
    return `<div class="st-setup"><div class="line"><h2>${esc(desk.project().name)}</h2>${route("folder", 1, "Folder")}</div><small class="st-path">${esc(st.path)}</small>
    ${pending.length ? title("Pending edits") + pending.map((j) => btn("diff", j.id, icon("assign") + "<span>" + esc(j.text.slice(0, 58)) + "</span><b>" + j.count + "</b>", "st-link")).join("") : ""}
    ${title("Agents", route("configure", "new", "Agent"))}
    <div class="st-list">${read()
      .agents.map((a) =>
        btn(
          "configure",
          a.slug,
          styleEngine(a.engine) +
            "<span>" +
            esc(a.name) +
            "</span><small>" +
            esc(engine(a.engine)) +
            "</small>" +
            icon("next"),
          "st-link",
        ),
      )
      .join("")}</div>
    ${title("Skills", route("skill", "new", "Skill"))}${rows("skill", st.skills) || "<small>Add instructions or import a SKILL.md.</small>"}
    ${title("MCP tools", route("tool", "new", "Server"))}${rows("tool", st.tools) || "<small>Connect a trusted local stdio server.</small>"}
    ${st.tools.some((t) => t.name === "cockpit") ? "" : btn("cockpit", "1", icon("play") + "YouTube export", "st-config")}
    ${title("Runtimes")}${Object.entries(st.engines)
      .map(
        ([k, v]) =>
          `<div class="line st-runtime"><span>${esc(engine(k))}</span><small class="${v ? "ok" : ""}">${v ? (k === "deepseek" ? "Key set" : "Installed") : "Not configured"}</small></div>`,
      )
      .join("")}
    <details><summary>Setup & permissions</summary><p>Sign in with Codex or Claude Code in a terminal. For DeepSeek set DEEPSEEK_API_KEY there, then restart Studio. Installed tools still need valid credentials.</p><p>Up to ${st.limit} jobs run at once. File edits use working copies. MCP tools can act directly on your computer.</p></details></div>`;
  }
  const remove = (kind, id) => btn("forget", kind + ":" + id, "Remove", "st-remove");
  function agent(slug) {
    const a = read().agents.find((v) => v.slug === slug);
    const st = state(),
      selected = a?.engine || read().agents[0].engine;
    const checks = (kind, items, chosen) =>
      items.length
        ? `<fieldset><legend>${kind === "skills" ? "Skills" : "Trusted MCP servers"}</legend>${items.map((v) => `<label class="st-check"><input type="checkbox" name="${kind}" value="${v.id}" ${chosen?.includes(v.id) ? "checked" : ""}>${esc(v.name)}</label>`).join("")}</fieldset>`
        : "";
    edit(
      a ? "Configure agent" : "Add agent",
      input("agent-name", "Name", a?.name, 'required maxlength=68 placeholder="Scriptwriter"') +
        `<fieldset><legend>Runtime</legend><div class="st-runtime-grid">${Object.entries(st.engines)
          .map(
            ([k, v]) =>
              `<label><input type="radio" name="engine" value="${k}" ${k === selected ? "checked" : ""}>${styleEngine(k)}<b>${engine(k)}</b><small>${v ? (k === "deepseek" ? "Key set" : "Installed") : "Set up"}</small></label>`,
          )
          .join("")}</div></fieldset>` +
        '<small id="runtime-note"></small>' +
        input("agent-model", "Model override", a?.model, 'placeholder="Runtime default" maxlength="100"') +
        textarea(
          "agent-role",
          "Instructions",
          a?.role,
          3,
          'maxlength=2400 placeholder="What is this agent responsible for?"',
        ) +
        checks("skills", st.skills, a?.skills) +
        checks("tools", st.tools, a?.tools) +
        (st.tools.length
          ? "<small>Selected tools can run immediately, including during chats and delegated work.</small>"
          : "") +
        btn("resources", 1, "Manage skills & tools", "inline"),
      a ? "Save changes" : "Add agent",
      (fd) => ({
        action: "agent",
        agent: {
          slug: a?.slug,
          name: $("agent-name").value,
          role: $("agent-role").value,
          model: $("agent-model").value.trim(),
          engine: fd.get("engine"),
          skills: fd.getAll("skills"),
          tools: fd.getAll("tools"),
        },
      }),
      (key) => {
        desk.showNotice(a ? "Agent updated" : "Agent added");
        if (!a) desk.compose(key, "assign");
      },
      a && a.slug !== "growth" ? remove("agent", a.slug) : "",
    );
    function hint() {
      const k = $("setup-form").querySelector("input[name=engine]:checked").value;
      $("runtime-note").textContent = st.engines[k]
        ? k === "deepseek"
          ? "deepseek-flash · Metered API"
          : "Uses this computer’s CLI login"
        : k === "deepseek"
          ? "Set DEEPSEEK_API_KEY, then restart Studio."
          : "Install " + engine(k) + ", sign in and restart Studio.";
    }
    hint();
    $("setup-form").onchange = (e) => {
      if (e.target.name === "engine") {
        $("agent-model").value = "";
        hint();
      }
    };
  }
  function skill(id) {
    const s = state().skills.find((x) => x.id === id);
    edit(
      s ? "Edit skill" : "Add skill",
      input(
        "skill-name",
        "Skill name",
        s?.name,
        'required maxlength="68" placeholder="Video script review"',
      ) +
        textarea(
          "skill-text",
          "Instructions",
          s?.body,
          8,
          'required maxlength="18000" placeholder="Check the first five seconds for a clear hook…"',
        ) +
        '<label class="st-import">Import Markdown<input type="file" id="skill-upload" accept=".md,.txt,text/markdown,text/plain"></label><small>Only the text is imported. Assign the skill to a desk in Studio.</small>',
      "Save skill",
      () => ({ action: "skill", id: s?.id, name: $("skill-name").value, body: $("skill-text").value }),
      () => desk.showNotice("Skill saved · Select an agent to attach it"),
      s ? remove("skill", s.id) : "",
    );
    $("skill-upload").onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      if (f.size > 72000) return error("Choose a smaller skill file.");
      const text = await f.text();
      if (text.length > 18000) return error("Limit the instructions to 18,000 characters.");
      $("skill-text").value = text;
      $("skill-name").value ||=
        text.match(/^name:\s*(.+)$/im)?.[1]?.slice(0, 68) || f.name.replace(/\.[^.]*$/, "").slice(0, 68);
    };
  }
  function tool(id) {
    const s = state().tools.find((x) => x.id === id);
    edit(
      s ? "Edit MCP server" : "Add MCP server",
      input(
        "server-name",
        "Server name",
        s?.name,
        'required pattern="[a-zA-Z][a-zA-Z0-9_\\-]{0,35}" placeholder="cockpit"',
      ) +
        input(
          "server-command",
          "Executable · absolute path",
          s?.command || state().exe,
          'required spellcheck="false"',
        ) +
        textarea(
          "server-args",
          "Arguments · one per line",
          s?.args.join("\n"),
          3,
          'placeholder="Absolute path to a trusted server script"',
        ) +
        input(
          "server-env",
          "Environment variable names",
          s?.env.join(", "),
          'placeholder="COCKPIT_TOKEN, COCKPIT_URL"',
        ) +
        '<small>Use names only. This server inherits the selected values from your terminal. Use absolute script paths and never store keys in arguments.</small><label class="st-check st-warn"><input id="server-trust" type="checkbox" required>I trust this program and all its tools to run on my computer without a file review.</label>',
      "Save server",
      () => ({
        action: "tool",
        trusted: $("server-trust").checked,
        id: s?.id,
        name: $("server-name").value.trim(),
        command: $("server-command").value.trim(),
        args: $("server-args").value.split(/\r?\n/).filter(Boolean),
        env: $("server-env")
          .value.split(/[,\s]+/)
          .filter(Boolean),
      }),
      () => desk.showNotice("Server saved · Select an agent to attach it"),
      s ? remove("tool", s.id) : "",
    );
  }
  async function diff(id) {
    const j = job(id);
    if (!j) return;
    show("Review files", "<p>Loading edits…</p>", true);
    const waiting = $("explain").firstElementChild;
    try {
      const r = await detail("diff", id);
      if (!waiting.isConnected || !modal.open) return;
      const deletion = r.files.some((x) => x.kind === "deleted");
      show(
        "Review files",
        `<small class="st-path">${esc(r.root)}</small><p>${esc(j.notes || "")}</p>
     ${r.files
       .map(
         (f, i) =>
           `<details class="st-file" ${i === 0 ? "open" : ""}><summary>${esc(f.path)} <small>${esc(f.kind)}</small></summary><pre>${f.preview
             .split("\n")
             .map(
               (l) =>
                 `<span class="${l.startsWith("+") ? "added" : l.startsWith("-") ? "removed" : ""}">${esc(l)}</span>`,
             )
             .join("")}</pre></details>`,
       )
       .join("")}
     <details><summary>Staged folder</summary><small class="st-path">${esc(r.stage)}</small></details>
     <p>${deletion ? "This proposal includes a deletion. Request a revision or discard it." : "Applying writes the proposed files to the original folder and approves this result."}</p>
     <div class="st-actions">${btn("discard", id, "Discard edits", "st-remove")}${deletion ? "" : btn("apply", id, "Apply " + j.count + (j.count === 1 ? " file" : " files"), "primary")}</div>`,
        true,
      );
    } catch (e) {
      error(e.message);
    }
  }
  document.addEventListener("click", async (e) => {
    if (!read()?.studio) return;
    const b = e.target.closest("button"),
      d = b?.dataset;
    if (!d) return;
    if (d.folder) return folder();
    if (d.configure) return agent(d.configure);
    if (d.skill) return skill(d.skill);
    if (d.tool) return tool(d.tool);
    if (d.cockpit)
      return edit(
        "YouTube analytics",
        "<p>Give an agent read-only access to a local JSON export. It can rank videos by views.</p>" +
          input("youtube-path", "Absolute path to a JSON file", "", "required") +
          "<small>Use an array of videos with title and numeric views. Likes, comments, ctr and retention are optional. The selected model receives the results.</small>",
        "Connect export",
        () => ({
          action: "tool",
          name: "cockpit",
          trusted: true,
          command: state().exe,
          args: [state().cockpit, $("youtube-path").value.trim()],
          env: [],
        }),
        () => desk.showNotice("Select an agent and enable cockpit."),
      );
    if (d.diff) return diff(d.diff);
    if (d.resources) {
      modal.close();
      return open("studio");
    }
    if (d.forget) {
      const [kind, item] = d.forget.split(":");
      if (!confirm("Remove this " + kind + " from this room?")) return;
      if (await desk.send({ action: "remove", kind, item, projectId: room() }, b)) {
        modal.close();
        open("studio");
      }
    }
    if (d.discard || d.apply) {
      const j = job(d.discard || d.apply);
      if (d.discard && !confirm("Discard this working copy? Your original files will stay unchanged."))
        return;
      if (
        j &&
        (await desk.send({ action: d.apply ? "apply" : "discard", taskId: j.taskId, version: j.version }, b))
      ) {
        modal.close();
        desk.showNotice(d.apply ? "Files applied" : "Edits discarded");
      }
    }
  });
  return { paint, summary, configure, settings, engine, folder };
};
