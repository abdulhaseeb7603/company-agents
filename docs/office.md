# Smoothway HQ

Run the 3D interface from the directory that holds your company's `.company-agents` folder. A browser handles the graphics. The local office process talks to your private Paperclip board, and the board sends work to ZeroClaw.

For hosted inference, see [DeepSeek V4.1 Flash](deepseek.md). For a larger roster, see [performance and scaling](office-performance.md).

## Start here

Select the agent portrait in the **Overview** action bar to change recipients. Pick **Talk** for a conversation, **Assign** for a single deliverable, or **Delegate** on a manager to split up a goal. The project selector sets the context. Press **Enter** to submit, **Shift + Enter** for a new line, or use the microphone for supported on-device dictation.

| Header | Available actions |
| --- | --- |
| Live | Chat with the configured model, queue work, stop an assignment, and review results on your private board. |
| Local demo | Search saved reports and generate local checklists. Try assigning, interrupting, delegating or approving local work without credentials or provider calls. |
| Replay | Browse the original saved timeline. Select Replay in the header to return to the local workspace. |
| Read only | Inspect a connected board. To issue commands open the full private founder URL. |

## Install or update

1. Check out the branch with the office on a machine running Node 24 and pnpm 11.25.0. From the source checkout, install the updated CLI.

   ```sh
   pnpm install --frozen-lockfile
   pnpm run build
   npm pack
   npm install -g ./create-company-agents-0.2.0.tgz
   ```

2. **New company** — Follow [Start a private deployment](runtime.md#start-a-private-deployment) from a new private directory. Select the Venture template for the five tested roles. The full office requires the Paperclip deployment, an available model, and registered agents.
3. **Existing company** — The installer copied the original worker into your project. Stop assigning work, wait for running jobs and back up your company, including any custom changes to `docker/worker.mjs`. Compare the new [worker](../docker/worker.mjs), [process adapter](../docker/process-adapter.mjs) and [Dockerfile](../docker/Dockerfile.paperclip) with your project files. From the private company directory, use the following commands for an unmodified worker, replacing the source path. Merge custom worker changes first.

   ```sh
   cp /absolute/path/to/company-agents/docker/worker.mjs ./docker/worker.mjs
   cp /absolute/path/to/company-agents/docker/process-adapter.mjs ./docker/process-adapter.mjs
   cp /absolute/path/to/company-agents/docker/Dockerfile.paperclip ./docker/Dockerfile.paperclip
   docker compose up -d --build --wait paperclip
   ```

   PowerShell users can use `Copy-Item C:\path\to\company-agents\docker\worker.mjs .\docker\worker.mjs` and repeat for the other two files. Rebuilding loads the project-specific prompts and keeps private chat out of the shared scheduled reports. The board data stays in the existing volume. Update the worker before using Stop so a late reply cannot reopen a cancelled issue.

4. Start the server in the private directory.

   ```sh
   company-agents office --control
   ```

   Open the entire private URL printed in that terminal. The fragment authorizes this tab and is removed from the address bar. Treat the printed URL as a secret. A new process issues a new key. Use `--port 3210` if the default port is busy.

**Read-only view** — Omit `--control` and open [the local office](http://127.0.0.1:3200/). A CRM by itself can display records but has no staffed desks. `--test` selects the test CRM only. It still uses the actual board, ledger and model. For a completely isolated run, use a separate company and deployment.

### If a desk pauses after the first reply

Check **Budgets** and the agent status in Paperclip. An unknown inference price can trigger a budget hold even when the displayed spend is zero. The updated worker checks the installed Ollama model through the local [model metadata endpoint](https://docs.ollama.com/api/show). For an unpriced, zero-charge call using the generated loopback profile and confirmed local GGUF weights, it estimates the provider fee at zero while preserving the token counts. Hardware and power costs are excluded. Remote, cloud-tagged and unverified models retain their original accounting.

The image wraps Paperclip’s process adapter. The local Node process has no separate provider charge. The wrapper records that overhead separately only when this worker successfully reports its model usage or confirms it had no assignment. The underlying model charges and original budget policies remain in place.

An upgrade does not clear existing holds. Review any outstanding unpriced usage and the responsible provider before resolving a hold in Paperclip. After restoring the desk, inspect the blocked job in **Activity** before resubmitting it. The office never changes a spending limit or resumes an agent on its own.

## Walk up and talk

| Control | Result |
| --- | --- |
| Overview | Drag to orbit. Scroll to zoom. Select a desk for reports or choose Visit desk. |
| Walk | Move with WASD or the touch pad. Hold Shift to move faster. Drag to look around. Arrow keys move and turn. |
| / | Message the current agent. |
| E or the prompt | Inspect the targeted project board or open the agent conversation. |
| R or Rooms | Open the directory, visit a department or project, or create a project. Five agent desks fit on a floor. Each wing has up to three project rooms. Choosing a project in another wing loads it. |
| T or Team | Open the roster. Use the floor controls for additional desks. |
| ? | Choose Auto, Native or Eco rendering. Turn on the frame meter to watch the frame rate and resolution during movement. |
| Escape | Close a panel, release text focus or leave Walk mode. |
| Watch team | In Walk, follow a completed delegation from the manager’s desk to the project room. Stop tour or use the movement keys to return to free walking. |
| Activity | Reopen an assignment, a conversation or a manager's delegation history. |

Project rooms are task boards, and agents keep their department desks. Each project is a Paperclip project, not a separate security boundary. A saved replay can show a recorded conversation and founder decisions but cannot submit requests. WebGL enables walking. The directory and inspection controls work without it.

At a desk select a project and choose **Talk**. The agent uses the latest six completed turns in that thread plus a bounded selection of that agent's recent work on the project. **New chat** starts a fresh thread. The microphone button requests on-device English speech recognition only where the browser and language pack support it. Check the transcript before pressing Send. **Listen** requires an installed local English voice. Keyboard input always works.

Conversations are private board issues visible to board members. They may be sent to the configured inference provider. Keep passwords, account information and sensitive buyer data out of prompts. A response can take a full model run. There is no always-on microphone.

## Follow a handoff

Enter **Walk** before submitting a goal to see the team move in real time. Choose a wing with the manager, the specialists and the project. The first snapshot establishes the current state. New delegations send up to two specialists at a time to their manager for a briefing. A completed assignment with a report brings the author and manager to the project room. If the project is outside this wing, they meet at the manager’s desk. Encounters play in sequence. You can approach a colleague on the route, aim at them and press **E**. The desk remains available throughout.

**Watch team** appears when this floor has a manager, a specialist, a corresponding completed report and its project room. It follows a recorded goal, briefing and report. A cut skips the return to work between meetings. Opening a panel ends the tour. In a saved file the timeline pauses during the tour. Jump to the end of a replay to see the latest available handoff.

The [characters and hands](office-cast.md) run entirely in the browser. Walking, turn-taking, gestures and timing illustrate the events. They do not generate speech, rerun an assignment or approve a report. **Activity** and the project board show the actual written work. In the read-only server view, where the private ledger is unavailable, the browser pairs marked tasks with the most recent matching goal for that manager and project. Use the founder view for exact parent links.

## Delegate and review a goal

1. Select **Rooms**, create or enter a project and open the manager desk. Choose **Delegate**. For a first test, try “Ask Research for one interview question and Product for a five-order experiment to check whether emailed artwork causes costly rework. No contact or spending.”
2. Select **Delegate goal**. The manager produces a plan. A plan considers up to 24 configured direct reports and selects up to three specialists. If a small model returns a malformed plan, the office can fill missing assignments using team roles. The activity detail labels this fallback.
3. Open **Activity** and select the plan to inspect each assignment. After the specialists finish or report a blocker, the manager receives their reports and produces a summary. For one deliverable, choose **Assign** at a specialist desk instead.
4. Read the task's work log. Choose **Approve** to accept that exact version or **Request changes** to open a new assignment with your feedback. The server checks for changed reports before recording your decision. The original task remains on the board. Paperclip's done status and your acceptance are separate. The local ledger records approvals. Decisions do not send mail, transfer money, publish content or run recommendations.

The office runs one job at a time by default. Set `COMPANY_AGENTS_CONCURRENCY` from 1 to 12 to dispatch independent desks in parallel. Each desk still processes one assignment at a time. A goal can use several inference calls, including the manager's summary. Worker prompts are analysis-only. No new messaging, shell, payment or browsing tools are installed. A model can still produce unsupported claims. Review the evidence before acting.

## Stop or redirect work

Open **Activity** or the active count in the header. Choose **Stop** on an individual office job. For a manager goal, **Stop team** asks for confirmation and includes unfinished children. Stopping an individual delegate leaves other specialists working and suppresses the automatic summary. Finished reports remain available. A stopped assignment offers **Edit & retry**. This opens the original instructions for editing. You decide when to submit a new request.

The local queue drops unstarted work immediately. For dispatched work the server checks the company, project, assignee and request marker, requests cancellation and verifies that the board has no live runs for the issue. **Stopping** means confirmation is pending. Check any uncertain response on the board before retrying. A task that finished first can still have a result. Already incurred provider charges and completed actions cannot be undone. **Stop tour** ends the camera tour only.

## Using an exported office

Staffed HTML exports with projects open in **Local demo**. Try asking the manager about recent reports, or select a specialist, click **Assign**, type a brief and stop it. The demo looks up saved facts and uses role-specific checklist templates with short simulated scheduling delays. It cannot research new facts, contact prospects or call the model. Local decisions apply only to newly generated work. Select **Copy brief** to carry instructions over manually to a live office.

Select the mode badge to replay the original run, clear local changes or see connection instructions. Local edits use browser storage associated with the file when permitted. If storage is unavailable, closing or refreshing the tab loses changes. Keep this file and browser profile private. Local changes never sync automatically to the live board.

## Persistence and exports

Keep the founder terminal running for automatic dispatch. The server checks the queue every two seconds even if the browser closes. The browser checks for changes approximately every three seconds while visible, using conditional requests. Returning to the tab triggers a refresh. The queue continues while a tab is hidden. Ctrl+C stops new dispatches in that process. Existing Paperclip jobs can continue. Restart with `--control` to resume pending work. Each command carries a request ID so retries can be recognized. Check a blocked or ambiguous assignment on the board before resubmitting it.

The local ledger is `.company-agents/office.sqlite`. Back it up with your project and Paperclip data. The server binds to loopback, checks request origins and requires a per-launch bearer key for founder access. The ordinary read-only listener is accessible to other processes on this computer. Keep it on a trusted device and never publish it or forward the port publicly.

```sh
company-agents office --export run.html
company-agents office --snapshot run.json
```

Use a new filename each time. Exports include private board reports, local conversations, decisions, projects and the selected CRM's open drafts. Keep them out of source control. The HTML bundles all rendering code and works offline. JSON omits the runtime credentials and queue internals.

Replay reconstructs activity using issue timestamps and comments, with the current task assignments. It cannot recover deleted data or every historical change. The board view requests the 100 most recently updated issues and the 20 latest comments per issue. Rooms display the five most recent visible tasks on the wall. Open a room to see its task list. The browser uses its local time zone. If a source goes offline, inspect the connection badge and run `company-agents status`.
