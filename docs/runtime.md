# Operating the review team

Use the native ZeroClaw engine and local Ollama for the lightest configuration. The optional Paperclip deployment adds organizational reporting, issue history, schedules and a dashboard. Paperclip includes a Node server, an embedded PostgreSQL database and dependencies for other adapters. Allow several GB of disk space for the image and keep model memory in mind separately.

For the hosted [DeepSeek V4.1 Flash setup](deepseek.md), skip the local Ollama install and model download. Use the provider wizard in the private company directory. The following walkthrough uses Ollama.

## Start a private deployment

Use a dedicated non-root account on a trusted Linux host with Docker Compose v2 and an installed local Ollama model. Docker Desktop users need Linux containers and [host networking enabled](https://docs.docker.com/engine/network/drivers/host/). The Paperclip service shares the host network so it can bind the dashboard to loopback and access Ollama at 127.0.0.1. The server uses private authenticated mode. A user with access to the project files or Docker can administer this deployment. Use only on a private, single-user host.

Run these commands in an empty project directory with the built CLI installed on PATH. The repository itself contains build assets and an example Compose file, so initialization there will intentionally fail to prevent accidental overwrites.

```sh
ollama pull qwen3:8b
mkdir venture-office
cd venture-office
COMPANY_AGENTS_DEFAULTS=1 company-agents init
company-agents doctor
```

The defaults use the five-role Venture template and Ollama. Set `COMPANY_AGENTS_MODEL` before initialization for another local model. Run `company-agents init` without defaults for other templates or a hosted model. Hosted inference transfers prompts, including the supplied evidence, to that provider. The wizard writes the key locally in `.company-agents/model-key`. Keep the entire installation private and out of version control. The key, brief and agent profiles mount read-only, separately from the host's prospect records.

On first setup, the CLI creates a local owner account on the new private Paperclip instance. It registers through the standard email and password flow and claims the first administrator role using the resulting session. The generated email is a local username under a reserved domain. No email delivery is required.

Open [Paperclip](http://127.0.0.1:3100), sign in with the address and password stored in `.company-agents/owner.json`, and check **Routines**. The owner file is private and is never mounted into workers. Keep a secure backup. If you change your password, update that local file too. The host CLI signs in as this operator when it manages the team. Setup will refuse a different deployment mode or an existing instance that belongs to someone else.

The default schedules start paused. They use the timezone of the computer running setup. Enable them individually when ready. The research, product, sales and operations roles review the latest aggregate brief. Growth reads the latest available specialist reports, including their timestamps. Missing and stale reports deserve attention. Add specific context to a manual assignment for a focused review.

For a VPS, initialize on the VPS and use an SSH tunnel. `company-agents deploy` prints instructions. Never publish this private dashboard through an Internet-facing proxy.

## How a review runs

1. A scheduled [Paperclip routine](https://github.com/paperclipai/paperclip/blob/v2026.1221.0/skills/paperclip/references/routines.md) creates an assigned issue. A manually assigned to-do also works.
2. Paperclip launches its [process adapter](https://docs.paperclip.ing/reference/adapters/process/). The worker claims the issue using a short-lived run token.
3. The worker copies the role profile into a private temporary directory and calls the pinned [ZeroClaw 0.9.1](https://github.com/zeroclaw-labs/zeroclaw/releases/tag/v0.9.1) Rust CLI. No agent daemon, gateway or browser runs between calls.
4. A successful review posts a comment, completes the issue and stores the latest report. Failures after checkout mark the issue blocked when the API is available. Check the run log and model availability before retrying.
5. The owner acts on recommendations in the host's venture CLI. The review agents have no sending, signing, payment, file-editing or shell tools. The legacy template fields `toolsets` and `internetTools` are descriptive and grant no permissions.

The same Rust executable supports on-demand business tasks through an isolated analyst profile. A model response cannot execute shell commands, receive the Paperclip token, or access the sales database through a tool. Use synthetic or redacted inputs. Keep other users off the host because prompt text passed to the CLI may be visible in local process listings.

## Supervision and recovery

- Keep provider-level spend limits. The worker forwards measured token counts and estimated or unpriced cost events for scheduled work. Missing pricing, local inference and on-demand business calls can leave costs outside Paperclip's numbers. A configured budget does not guarantee a hard cap at your provider.
- `company-agents list <companyId>` lists roles. `company-agents logs sales` reads the latest sales review. Use the dashboard for historical runs and failures.
- `company-agents add <companyId>` registers a new role with a paused schedule. `company-agents remove sales` pauses the agent and its schedule, retaining the workspace.
- `company-agents init` reuses configuration and saved IDs after a failed build or partial setup. It never tears down volumes or kills listeners. If a create call timed out after the server accepted it, inspect the dashboard before retrying to avoid duplicates. If an abrupt shutdown interrupted registration, check that company settings require board approval for new hires.
- Back up the entire project securely alongside the Paperclip data volume. `docker compose stop` preserves them. `company-agents destroy` requires two confirmations and removes the Paperclip data volume. The private business database, local credentials and role files remain on the host.
- To rotate a key or replace a bind-mounted brief file by rename, recreate the service with `docker compose up -d --force-recreate paperclip` so it sees the new file.
