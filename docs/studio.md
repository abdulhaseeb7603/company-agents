# Smoothway Studio

Open a trusted local folder as a staffed 3D project. Each room has a separate roster, instructions, tool grants, conversation history, jobs and approvals. You can use one or more engines. Studio is a standalone local mode and does not require the sales database, Docker or Paperclip. The [sales office](office.md) remains available with its original board. An exported HTML file cannot launch programs.

## Windows x64 portable edition

Extract the entire archive to a permanent directory outside your projects. Keep the runtime, launchers and app together. Double-click **Start-Studio.cmd** and choose a folder, or drop a folder on the launcher. Use **DeepSeek-Studio.cmd** to enter a hidden key for this session. The portable edition includes Node. Install and sign in to any coding CLI you want to use separately.

The launcher opens the private local URL. Keep the terminal running. If opening a browser is disabled, use the complete URL printed in the terminal. Never forward that URL or expose this port. Use **Rooms → Open folder** to add projects while the office is running. Press Ctrl+C to stop the office.

## Install the CLI

Use Node 24 and the supplied package. In the directory containing the download, run the following.

```sh
npm install -g ./Smoothway-Studio-CLI.tgz
company-agents studio "/path/to/project" --engine deepseek
```

Or build the feature branch from source with pnpm 11.25.0.

```sh
pnpm install --frozen-lockfile
pnpm run build
node dist/index.js studio "/path/to/project" --engine codex --jobs 2
```

From an existing project directory use `company-agents studio .`. No project initialization is needed. Port 3210 is the default. Set `--port 3211` if occupied. The app keeps one active controller per Studio home. The first time a room opens, `--engine` sets its default, or Studio picks a configured DeepSeek key, then Codex, then Claude Code. Returning rooms keep their settings.

## Set up the team

Open **Studio**. Choose an agent, pick a runtime and optionally enter a model name. Choose **+ Agent** for an additional specialist. The project lead delegates to the other desks. A job starts only on submission. Installed status detects a CLI binary, while a real run checks your login and quota. Restart after adding an executable or changing environment variables.

| Engine | Prerequisite | Scope |
| --- | --- | --- |
| Codex | Recent Codex CLI on PATH, signed in, or `CODEX_API_KEY` | One ephemeral non-interactive session in the staged folder. Restricted filesystem profile, workspace commands and selected MCP servers. The CLI's native sandbox must work. |
| Claude Code | Recent Claude Code on PATH, signed in, or `ANTHROPIC_API_KEY` | Restricted print mode with Read, Edit, Write, Grep, Glob and selected MCP servers. No Bash or PowerShell tool. |
| DeepSeek | Set `DEEPSEEK_API_KEY` in the launching terminal, or use the Windows DeepSeek launcher | Direct chat completions with `deepseek-flash` by default. Built-in list, read and write tools for text files, plus the selected MCP servers. Up to 12 turns and 32 tool calls per job. |

Set `SMOOTHWAY_CODEX_BIN` or `SMOOTHWAY_CLAUDE_BIN` to a trusted absolute executable path if discovery fails. For a verified Studio CLI setup, try a simple task before attaching sensitive projects. Provider calls use your own account, quota or API billing. The office cannot guarantee a subscription covers a particular request. No account automatically falls back to another provider.

## First assignment

1. Choose **Studio → + Skill**. Write instructions or import Markdown, then save. A skill supplies prompt text only. Scripts, hooks, files referenced by the skill and native CLI extensions are not auto-installed.
2. Under **Studio**, select **Writer**, enable the skill and save.
3. Choose **Assign** and send “Inspect this project and write a short QUICKSTART.md for a new contributor. Include commands only when supported by the files.”
4. Choose **Activity → Review files** to inspect the diff. **Apply** accepts those edits in the original folder. **Discard edits** preserves the originals. **Request changes** discards the proposed working copy and runs a new assignment against the latest original files with the previous report, a limited diff and your feedback.
5. Choose **Talk** or walk to a desk and press **E**. Talk uses the six most recent completed turns in that thread and up to three recent results at that desk. File changes from chats and manager plans or summaries are discarded.

**Delegate** asks the lead to choose up to three specialists out of the first 100. The lead gets the reports and writes a summary. Each job uses its own copy. Assign distinct files to parallel writers and approve each proposed patch separately. An approval of a summary accepts only the summary. **Activity → Stop** interrupts one desk. **Stop team** covers unfinished jobs in that plan. **Edit & retry** starts a fresh job. A cancellation cannot undo charges, writes by external tools or completed jobs.

## MCP and YouTube

In **Studio → + Server**, enter the absolute executable, one argument per line and any required environment variable names. Use absolute paths for server scripts. For example, use the Node executable suggested by the form and one argument pointing to a trusted local server script outside the project. Set credentials in the launcher environment, never in arguments, prompts or skills. Save the server, open an agent and select it. Remove the server to revoke it from all desks in this room.

A selected MCP server runs local code under your user account. All tools exposed by it can run without another prompt during chats, assignments or delegated work. External tool actions are outside the file review gate. Prefer narrowly scoped read-only servers. Remote HTTP MCP URLs require a separately trusted stdio bridge.

**Studio → YouTube export** connects a bundled read-only server to an absolute path to one local JSON export, up to 8 MiB. It reads a top-level array or an object with a `videos` array. Example input uses synthetic figures.

```json
[{"title":"First film","views":1250,"likes":76,"retention":0.58}]
```

Enable **cockpit** on the desired desk and ask it to call `top_videos` and compare the strongest videos. This reads the file on each call. It has no channel login, upload permission or direct connection to a specific Cockpit application. It passes only titles, views and optional numeric likes, comments, ctr, averageViewDuration and retention.

## Storage and limits

The owner capability lives in the printed URL fragment. Anyone with it can start local programs. Keep the app private to a trusted computer. Studio uses `~/.smoothway` by default, or `SMOOTHWAY_HOME`. It stores SQLite history, pending proposals and backups locally. Protect that directory like your project files. Back it up while Studio is stopped. A crash marks unfinished jobs blocked on restart to avoid duplicate provider work.

- Choose a specific existing project directory. A filesystem root, home, or a folder overlapping Studio's storage cannot be opened. The same real folder reopens the saved room. A project is a context boundary. Local CLIs and trusted MCP executables still have their own operating system permissions.
- The working copy includes up to 6,000 UTF-8 text files, 64 MiB total and 2 MiB per file. It skips links, binaries, dependencies, build artifacts, agent startup settings and common secrets. Filtering is heuristic. Review the folder before sharing it with a provider. Video editing, binary output and unrestricted terminal access are outside this workflow.
- Review supports additions and modifications, up to 80 changed files and 16 MiB combined. Some diffs are abbreviated. Inspect the full local staged file before applying a long change. Deletions are refused. Both the source and proposed content are checked at application time. A conflict stops the apply. Backups live under `runs/<job-id>/work.studio/backup-*`.
- Choose `--jobs 1` through `--jobs 12` to bound parallel work. The default is two. One desk runs a single job at a time. A room can have up to 500 configured desks. Registering desks does not start 500 CLI processes. Stop active work before changing that room's configuration.
- Use Studio on trusted projects. A tool may access external data, and a model can make mistakes. Check all changes before applying them.

## Verification

Run `npm run check`. For the browser test install Python Playwright and Chromium, then run `python scripts/smoke-studio.py --webgl`. Add `--mobile` to check touch controls. For the installed native clients, use `node scripts/smoke-studio-cli.mjs`. The fixtures simulate hosted model responses on loopback and use dummy credentials. They exercise the actual filesystem, CLI and MCP transports without a provider bill.

