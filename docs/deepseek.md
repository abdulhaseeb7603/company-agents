# DeepSeek V4.1 Flash for Smoothway HQ

Use the direct DeepSeek API for a shared, hosted model. The browser draws the office and the local machine runs the company server, PostgreSQL, Paperclip and the short-lived ZeroClaw workers. You can leave Ollama stopped. The frontend never receives the model key.

## New company

1. [Install the current CLI](office.md#install-or-update). Use Docker Compose with host networking enabled. In a new private directory, run `company-agents init`.
2. Choose **Venture**, then **deepseek**, and accept **deepseek-flash**. Leave extended thinking off for shorter routine calls, or turn it on for more reasoning. Enter your [DeepSeek API key](https://platform.deepseek.com/api_keys) at the masked prompt. Leave scheduled reviews paused until you are ready for paid calls.
3. Run `company-agents office --control` in the same directory. Open the full private URL printed by the CLI. Start with a short assignment using synthetic data. Review the provider's charge and the Paperclip cost event before increasing concurrency.

[DeepSeek's official model table](https://api-docs.deepseek.com/quick_start/pricing/) lists `deepseek-flash` as the API name for DeepSeek V4.1 Flash (1214 at verification on December 27, 2026). This is a provider-managed alias and the version can change. Calls use `https://api.deepseek.com/chat/completions`. The wizard exposes the [thinking toggle](https://api-docs.deepseek.com/guides/thinking_mode/). Extended thinking can exceed the worker's 120-second timeout on long jobs.

With an OpenRouter key, explicitly choose **openrouter** and **deepseek/deepseek-v4.1-flash** instead. [OpenRouter](https://openrouter.ai/deepseek/deepseek-v4.1-flash) controls routing and pricing on that path. The direct preset's thinking toggle only applies to the direct API. Neither provider is used as an automatic fallback for the other.

## Existing company or key rotation

Install the current CLI and [update the copied worker files](office.md#install-or-update), merging any private customizations. The updated worker recognizes ZeroClaw's priced receipts. Keep your company data backed up. Wait for active jobs to finish, stop the office terminal, then run the following from your private company directory.

```sh
docker compose stop paperclip
company-agents model
docker compose up -d --build --force-recreate --wait paperclip
company-agents office --control
```

The model command updates the generated profiles for all registered roles and the private analyst. It also updates the defaults used when adding agents. It preserves workspaces, the CRM, the board and the approval ledger. It checks for custom profile edits before writing any changes. If a profile has custom edits, back it up and merge them into the new profile. Keep Paperclip stopped if the switch is interrupted. Restore the backup if the key and profiles are out of sync. The new container must remount the new key file. Running `init` on an existing company retains its previous model.

## Unattended setup

For a fresh deployment, set `COMPANY_AGENTS_DEFAULTS=1`, `COMPANY_AGENTS_PROVIDER=deepseek` and supply `DEEPSEEK_API_KEY` through a secret manager, then run `company-agents init`. Remove stale `COMPANY_AGENTS_MODEL` overrides or set it to `deepseek-flash`. Optional `COMPANY_AGENTS_THINKING=1` enables direct Flash thinking. For OpenRouter use `COMPANY_AGENTS_PROVIDER=openrouter` and `OPENROUTER_API_KEY`. The same provider variables work with `company-agents model` on a stopped company. Setting only an API key leaves the default local route unchanged.

The credential is stored in the private `.company-agents/model-key` file and used in a temporary runtime profile. Do not put keys in a web page, chat or source control. Hosted inference sends the relevant task data, model prompts and report excerpts to the provider. Review what data you submit. The installed company's venture commands use the same analyst by default. Unset any `VENTURE_AI=ollama` or `VENTURE_AI=native` override to use that route.

## Costs and verification

The direct preset estimates USD 0.30 per million input tokens, 0.006 per million cached input tokens and 1.20 per million output tokens at the published peak rates. Off-peak bills may be lower. The OpenRouter preset uses a planning estimate of USD 0.375 input and 1.50 output per million, without assuming cache discounts, based on listed routes. These estimates can become stale and do not enforce a provider spending limit. Check provider usage, set spending limits where available and keep approval controls in place.

After building the repository, run `node scripts/smoke-deepseek.mjs` with ZeroClaw 0.9.1 on PATH or `ZEROCLAW_BIN` pointing to its absolute path. This local fixture verifies both thinking modes, the direct API request format, authorization, response handling and cached-token cost accounting. It uses a fake key and a loopback server. Live billing, latency, credentials and available account concurrency require a real provider account.
