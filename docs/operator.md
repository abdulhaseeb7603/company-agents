# Founder guide • from a signal to a paid pilot

Run every command from a dedicated private project directory. The program prints the path to a self-contained dashboard after each successful action. Reopen or refresh the HTML file to see changes. The dashboard contains customer information and approval codes. Do not host it publicly.

## 1. Define a falsifiable offer

Start with one buyer, one repeated task and one observable failure. For example, a distributor might need human review when product codes are missing from emailed purchase orders. A paid test could process 20 redacted orders and require zero invented codes. This is a hypothesis. Replace it with evidence from your market.

```sh
company-agents venture scout "Find a narrow paid order-entry pilot for wholesale distributors"
```

Use `discover` for more control. Each rerun replaces the unselected research shortlist. Use both files for an owner-supplied research set. The JSON format is in [research.md](research.md).

```sh
company-agents venture discover "order entry" --compare "ERP order import"
company-agents venture discover "order entry" --file interviews.json --alternatives competing-tools.json
company-agents venture show I1
```

Check the linked evidence and challenge the exact gap. Two URLs can quote a single customer. Model verdicts are opinions. If everything is on hold, collect stronger evidence or try another niche. Keep raw customer data out of prompts. With a hosted model, even imported snippets and buyer replies may be transmitted to that provider.

## 2. Identify and qualify buyers

```sh
company-agents venture choose I1 --why "Independent workflows confirmed and existing alternatives leave one costly exception"
company-agents venture source "purchase order entry consultant"
company-agents venture triage
company-agents venture show P1
```

Use real rationale and replace example IDs. Source also accepts `--file buyers.json`. Triage screens up to 12 new results and checks each quoted excerpt against the corresponding signal. It cannot qualify a buyer or populate an email address. An unanswered question in a developer forum is weak sales evidence. Find a request from someone responsible for the workflow, verify that it is current, and check the approved response channel.

Before starting a second cohort in a new directory, carry over all opt-outs with `venture stop`. Suppression, duplicate detection and daily limits apply per workspace. Keep one workspace per sender or maintain an external suppression list across directories.

## 3. Prepare the first conversation

Copy the settings example and set your real identity, monitored return address and postal address. Select `VENTURE_MODE=live` for real records and keep `ALLOW_SEND=false` until ready. Use `test` for isolated mail fixtures. The offline demo uses a separate database and has no dispatch capability.

```sh
company-agents venture qualify P1 --company "Example Supply" --email "operations@example.org" --reason "The buyer requested proposals at this address in their published brief"
company-agents venture draft P1
company-agents venture show P1
```

An optional `--proof https://...` on qualify supplies a link to an example you already reviewed. Use synthetic data for personalized previews. Avoid making claims about a buyer's internal operations. You can replace an AI draft with your own wording.

```sh
company-agents venture draft P1 --subject "Order entry pilot" --text "How did your team handle the last order with an unknown item code? I can show a small redacted example if helpful."
```

Check the sender, exact recipient, scope, factual claims, opt-out line and subject. Follow one path per draft.

- **Connected mailbox**. Configure SMTP and IMAP, run `company-agents venture sync`, and enable sending only when prepared. Run `company-agents venture send P1 --approve CODE` with the current code from the dashboard. The program checks the inbox again first.
- **Manual mailbox**. Check your inbox and opt-outs. If you have already sent the exact reviewed message through your own client, use `company-agents venture record-sent P1 --approve CODE --reference "Sent item 1234"`. This command logs a delivery attestation. It makes no network call. Use a unique message reference each time.

A changed draft requires a new code. Use the same send or record step for replies, proposals and payment requests. If the network fails during submission, inspect the provider record before using `reconcile`. Never blindly retry. See [channels.md](channels.md).

## 4. Test willingness to buy

Use `venture sync` for mailbox replies. Record a real call or reply from another channel with `note`. Ask when the issue last happened, how much review time it took, what they already tried, who approves spending, and what outcome would justify payment. Record what the buyer actually said. Keep references to supporting documents privately.

```sh
company-agents venture note P1 "Our buyer requested a quote for 20 documents"
company-agents venture interview P1 --problem "Missing item codes on orders" --cost "Two hours per day" --authority "Operations director" --intent requested --reference "Call notes 2026-12-27"
company-agents venture review
```

Intent accepts `declined`, `exploring` or `requested`. Logging a request moves no money. For an objection, `venture draft P1` prepares a reviewed response. Log a failed fit with `venture lost P1 "ERP already solves this"`. Use `venture stop operations@example.org` for an opt-out immediately. English heuristics can miss requests in natural language, especially quoted text, forwarding and other languages. Inspect the inbox yourself.

## 5. Negotiate, obtain acceptance and collect

The example below is a proposed USD pilot. Set terms only after understanding scope, delivery risk and costs.

```sh
company-agents venture proposal P1 --usd 500 --scope "Review 20 redacted orders and deliver a draft CSV" --success "Flag every unknown code with zero invented values" --days 5
company-agents venture show P1
```

Review and send or record this draft as above. A sent offer remains open. Use `venture revise P1 "Buyer requested a smaller sample"` to reopen negotiation. A person must verify that an authorized buyer accepted this exact price, scope and deadline. Store the signed document or original message independently.

```sh
company-agents venture accept P1 --reference "Signed offer AC-012 version 2"
company-agents venture invoice P1 --manual "Use the verified payment instructions in signed offer AC-012"
company-agents venture show P1
```

Send or record the invoice draft. Check the account statement independently before recording payment. A reference must be unique and the full USD amount must match. Record delivery only after the actual work is done.

```sh
company-agents venture payment P1 --usd 500 --reference "Cleared bank transaction 012"
company-agents venture expense 32.50 "Review and delivery cost"
company-agents venture deliver P1 --reference "Customer handoff receipt AC-012"
company-agents venture review
```

With a supported Stripe account, omit `--manual` at invoice creation. After sending the checkout link, `venture payment P1` verifies its payment status directly. The initial scope supports one full USD payment per account. Partial payments, issuing compliant tax invoices, signing, disputes, accounting, refunds and the customer's actual deliverable remain external responsibilities.

## 6. Run the daily operation

```sh
company-agents venture tick --source --review
company-agents venture watch --minutes 60 --source --review
```

Both require an IMAP mailbox. Tick runs once. Watch runs immediately and then repeats while the terminal stays open. It polls replies and unpaid Stripe sessions and prepares unsent drafts. It queues at most one introductory follow-up after four days of silence. With the flags shown, the watch process also searches, screens and summarizes once per UTC day and on restart. Stop with Ctrl+C. A connection failure stops watch for operator attention. If an operator action overlaps another update, the database rejects the stale write. Refresh the dashboard before retrying. Manual mailbox operators can run source, triage, draft, note and review individually.

The default venture limits are 20 model requests and 10 connected email submissions per UTC day. A failed request can consume capacity. Keep API spending caps at your provider. Paperclip routines have separate usage accounting. `SHARE_HYPOTHESIS=true` adds the selected hypothesis to the aggregate report shared with advisory workers. Review the content first. Each dashboard refresh rewrites the report.

### Working files

- `.company-agents/sales.sqlite` holds the live cohort, evidence, approvals, events and payment references. Keep encrypted backups when the CLI is idle.
- `.company-agents/dashboard.html` is the live review surface. The test workspace is under `.company-agents/test/`.
- `.company-agents/brief.txt` is the aggregate export for the review team. The private buyer list stays on the operator host.
- `.env.sales` holds private configuration. Keep credentials, documents and secrets out of commands, example files, Git and chat.
