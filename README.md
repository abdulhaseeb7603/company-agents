# Company Agents

A supervised B2B sales operation for one founder. Find a specific customer problem, challenge the proposed solution, talk to buyers, submit a reviewed proposal and track the money through delivery. Each account has its own evidence, correspondence, next action and payment record.

**Start with the offline demo.** It uses fictional companies, a simulated model and fake payments. No Docker, mailbox, model download or API key is required for the demo. Nothing is sent.

## Open a project folder

For a local project team, use [Smoothway Studio](docs/studio.md). Start from a trusted project directory with the updated CLI, then use the Studio tab to assign Codex, Claude Code or DeepSeek to each agent. Add Markdown instructions and trusted MCP servers, delegate a goal and review proposed text edits before applying them.

```sh
company-agents studio .
```

## Try the branch

Use Node 24 LTS and pnpm 11.25.0. Run from the checked-out project directory. All examples use this source version. The npm registry may have an older version.

```sh
pnpm install --frozen-lockfile
pnpm demo
```

Open the private HTML dashboard printed by the command. Expand Oak Supply to inspect a complete simulated sale. Search for North Tools to review an unsent introduction. Each demo runs in a new directory under `.company-demo`.

For the commands below, make the built CLI available on PATH. From the project directory run `npm pack` and then `npm install -g ./create-company-agents-0.2.0.tgz`. Alternatively, substitute `node /absolute/path/to/company-agents/dist/index.js` for `company-agents`. Start each real business in a **new private directory**. Preserve older OpenClaw data separately. Do not initialize in the source checkout or upgrade a production installation in place.

## Run the team from the 3D office

Use the [updated CLI and worker](docs/office.md#install-or-update). In an initialized private company directory, start the local founder server.

```sh
company-agents office --control
```

**Open the private URL printed in the terminal.** In Overview choose an agent, then **Talk**, **Assign** or **Delegate**. In Walk use WASD, drag to look and press **E** at a desk. Use **Activity** to stop a job, edit and retry, review reports, or request changes. **Stop team** also interrupts unfinished assignments from a manager goal.

The header shows which office you opened. **Live** uses your configured model. A staffed HTML export opens in **Local demo**, with saved report search and offline planning. Use its mode menu to replay the original run. [Quick start and interruption behavior](docs/office.md#start-here)

Omit `--control` for read-only access. `--test` changes only the sales database. Both views use the real Paperclip board. Approvals do not authorize email, payments or publication. [Setup, keyboard controls, data and privacy](docs/office.md)

For **DeepSeek V4.1 Flash** with ZeroClaw, follow the [direct API setup and existing company upgrade](docs/deepseek.md). In Help (?), try Auto graphics and the frame meter. See [performance and scaling](docs/office-performance.md) for worker settings, tests with 500 desks and what the results cover.

## Choose an engine

| Profile | What runs | Setup |
| --- | --- | --- |
| Lightweight default | [ZeroClaw 0.9.1](https://github.com/zeroclaw-labs/zeroclaw/releases/tag/v0.9.1) Rust binary on demand, Ollama, SQLite | Install the binary on PATH, install Ollama, run `ollama pull qwen3:8b` and start the local server. No Docker required. |
| Direct model | Local Ollama and SQLite | Set `VENTURE_AI=ollama` in `.env.sales`. Useful for checking local generation independently. |
| Full organization | Paperclip, PostgreSQL, on-demand ZeroClaw, five role profiles and scheduled reviews | Run `company-agents init` in an empty directory. Choose Venture and either DeepSeek or Ollama. See [deployment and recovery](docs/runtime.md). |

The full profile supports hosted models as well. The host venture CLI discovers an initialized deployment automatically. It uses the analyst profile via Docker unless explicitly overridden. Local inference uses your memory and electricity. The model generally consumes more resources than the worker. [Integration decisions and sources](docs/decisions.md) explain the trade-offs.

## Run a first experiment

Copy [the settings example](examples/sales.env.example) to `.env.sales` in your new directory. Leave sending disabled. Set the model and operator identity. Test and live records use separate databases. Run the following commands one at a time.

```sh
company-agents venture doctor
company-agents venture scout "Find a paid pilot for distributors retyping purchase orders from PDFs"
company-agents venture dashboard
```

Scout plans public search terms, collects problem descriptions and existing solutions, and asks a second model pass to challenge the first. Only grounded ideas with two distinct cited URLs and an alternative can qualify for a test. Check whether the sources represent independent buyers and the exact same problem. A public complaint is a lead for investigation. Only a buyer can establish willingness to pay.

```sh
company-agents venture show I1
company-agents venture choose I1 --why "Two distributors confirmed different ERP import failures and existing tools miss them"
company-agents venture source "purchase order entry consultant"
company-agents venture triage
company-agents venture show P1
```

These examples assume I1 and P1 exist and survived review. Use your own evidence and IDs. A weak result is a reason to change the search or stop. Use [the detailed operating guide](docs/operator.md) for the complete path from a verified contact to a paid, delivered pilot.

## Operating model

| Responsible party | What happens |
| --- | --- |
| Researcher and skeptic | Propose offers with source excerpts. Identify alternatives, missing evidence and a test that could disprove the idea. |
| Sales | Screen requests, draft outreach and handle buyer questions. Queue a single follow-up after four days without a reply. |
| Founder | Verify relevance and contact rights. Review every message. Set scope, pricing and timing. Record the buyer's explicit acceptance. |
| Operations | Match payments against the agreed terms. Track outstanding delivery and logged expenses. |
| Manager | Summarize recent conversations and decisions with `venture review`. The optional Paperclip manager also reads the latest specialist reports. |

The sales engine enforces state transitions. Board workers have read-only analysis profiles and no mailbox, payment or sales database tools. Paperclip routines start paused by default. Host `venture watch` handles repeated inbox and payment checks and queues drafts. It never dispatches them. Push a reviewed message with its exact approval code only after verifying the recipient and content.

## Connections

| Function | Free-first route | Alternative |
| --- | --- | --- |
| Market research | GitHub Issues and Hacker News search, or owner-supplied evidence | Self-hosted SearXNG for broader discovery |
| Models | Ollama with a local model | DeepSeek, OpenRouter, Anthropic or OpenAI via full setup |
| CRM, approvals and reports | SQLite and a self-contained HTML dashboard | Optional Paperclip review board |
| Outreach and replies | Manual email with `record-sent` and `note` | A dedicated SMTP and IMAP mailbox with TLS |
| Meetings | Agree by email | Add an existing HTTPS booking page |
| Payment | Verified manual invoice instructions and independent reconciliation | Stripe Checkout for eligible businesses |

[Research adapters](docs/research.md) · [Mailbox and payments](docs/channels.md) · [Runtime](docs/runtime.md) · [Founder guide](docs/operator.md) · [Tests](docs/verification.md)

## Development

```sh
pnpm run typecheck
pnpm run check
pnpm run test:native
pnpm run test:stack
```

The check suite needs OpenSSL for temporary loopback mail fixtures. The last two commands are optional integration checks. They require free loopback ports. See [test prerequisites](docs/verification.md). The entire workflow is designed for small pilots, one operator and one active hypothesis per directory.

MIT
