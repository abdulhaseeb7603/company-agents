# Verification and limits

Use Node 24, pnpm 11.25.0 and OpenSSL. The local test servers bind only to loopback. No test needs a real customer, paid model API key or payment account.

| Check | Command | What it exercises |
| --- | --- | --- |
| Compile | `pnpm run typecheck` | Strict TypeScript project |
| Main suite | `pnpm run check` | Build, Vitest and fresh CLI processes talking to an HTTP model fixture |
| Native runtime | `pnpm run test:native` | Actual ZeroClaw 0.9.1 on PATH or set by ZEROCLAW_BIN. Needs free loopback port 11434. Each model reply comes from a fixture. |
| Docker | `pnpm run test:stack` | Optional clean install, repeated init, five agents and a live worker task. Requires a Docker daemon, host networking and free loopback ports 3100 and 11434. Downloads images and packages and removes its own temporary deployment. |
| Offline demonstration | `pnpm demo` | Fictional discovery, outreach, pricing, payment, delivery, opt-out and review dashboard |

## Checks performed during implementation

- Verified public source collection against Hacker News and GitHub. Checked schema and citation rejection, stale-write protection, subscriber suppression, uncertain SMTP outcomes, private drafts, and test/live separation.
- Used real local TLS SMTP and IMAP protocol servers for message submission, MIME parsing, replies and opt-outs. Tested an operator-recorded receipt and a separate mocked Stripe Checkout flow with expiry, replacement, reconciliation and delivery. No provider charged money.
- Ran the compiled CLI with a local HTTP model fixture on both the direct Ollama path and actual Rust ZeroClaw 0.9.1. This verifies prompt transport, parsing and persistence. It does not measure model quality, lead relevance or conversion rates.
- Installed Paperclip 2026.1221.0 in a separate test area and ran its real server with PostgreSQL 18 on local TCP. Used loopback-only interface reporting and local paths in place of container mounts. Created the Venture agents and routines and ran an issue through the process adapter and Rust binary to a completed comment and reported cost event. Used a local inference fixture.
- Validated generated Compose with the Docker Compose v2.39.4 configuration parser. The development environment has no Docker daemon. An additional [Linux CI job](https://github.com/abdulhaseeb7603/company-agents/actions/workflows/venture-integration.yml) runs the full image build, installation, repeated initialization and issue round trip. Check the latest branch run for the container result. Windows, macOS and ARM64 deployments require separate testing.
- Inspected the generated dashboard in Chromium at desktop and phone widths. Checked record filtering, draft navigation, escaping and narrow-screen overflow.

Before enabling outbound work, review model output on redacted examples from your actual niche. Check the operator identity, dedicated mailbox policies, scheduling, bounced messages, opt-outs, access controls and provider limits. First submit a message to a mailbox you own and test a buyer reply. Use a test merchant account before considering a real checkout. A test result cannot establish willingness to pay.
