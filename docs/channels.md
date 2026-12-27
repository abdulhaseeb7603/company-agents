# Connect a mailbox and collect a pilot payment

Start with `company-agents venture demo`. It runs offline with fictional data and needs no credentials. The sales commands run on the operator's machine. The AI workers do not need the mailbox password or a Stripe key.

## Minimum setup

| Need | Start with | Paid or optional |
| --- | --- | --- |
| Outbound email and replies | One dedicated mailbox with authenticated SMTP and IMAP over TLS | Existing hosting may include both. A new domain, mailbox or hosting can cost money. |
| Meetings | Agree on a time by email | An HTTPS booking page via `BOOKING_URL` |
| Deal tracking | Built-in SQLite and local dashboard | No CRM subscription required |
| Payment | Approved manual invoice instructions and independent verification at your bank or provider | Stripe Checkout in supported countries, subject to processing costs |

For a business based in Pakistan, start with the manual route unless an eligible merchant account is available. Check [Stripe's list of supported countries](https://stripe.com/global). Never enter a buyer's card data or credentials into the CLI.

## Operator settings

Use a private `.env.sales` in the directory where you run the CLI. On Unix, use `chmod 600 .env.sales`. Keep it outside the agent workspaces and version control. The CLI loads existing process settings first, then `.env`, then `.env.sales`. Avoid defining the same setting twice.

```dotenv
VENTURE_MODE=test
ALLOW_SEND=false
BUSINESS_NAME="Example Agency"
POSTAL_ADDRESS="Replace with your complete valid postal address"
MAIL_FROM=sales@example.org
SMTP_HOST=127.0.0.1
SMTP_PORT=465
SMTP_USER=sales@example.org
SMTP_PASS="replace with mailbox app password"
IMAP_HOST=127.0.0.1
IMAP_PORT=993
IMAP_USER=sales@example.org
IMAP_PASS="replace with mailbox app password"
IMAP_FOLDER=INBOX
IMAP_LIMIT=100
MAX_SENDS_PER_DAY=10
# BOOKING_URL=https://example.org/book
```

The example is deliberately inert. For a local integration run, `test` mode requires loopback SMTP. Use an isolated, non-relaying test server with a trusted certificate and local IMAP credentials. The included protocol tests create their own temporary TLS servers. Run `pnpm exec vitest run tests/channels.test.ts tests/fulldeal.test.ts` with OpenSSL installed. Those tests do not need an environment file. They simulate the AI, research and Stripe responses.

For actual sales set `VENTURE_MODE=live`, replace the hostnames and credentials with the mailbox provider's settings, and use an address you control. This uses separate records from test mode. `MAIL_FROM` takes one bare email address. Use an account authorized to send as that address. The adapters use password authentication. OAuth-only providers require a different integration. Port 465 uses implicit TLS. Other SMTP ports such as 587 require STARTTLS. IMAP uses implicit TLS, typically on 993.

For low volume, a mailbox you already have is usually simplest. Review [sender authentication](https://support.google.com/a/answer/81126?hl=en), your provider's acceptable-use policy and applicable outreach requirements before sending. The [FTC guide for US commercial email](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business) covers B2B mail as well. Use truthful claims, a legitimate contact basis and a monitored return address. This is a single-recipient workflow with reply-based opt-outs. It has no bulk mailing or one-click unsubscribe service.

## Send and receive

1. Run `company-agents venture sync` to confirm IMAP credentials. Check the folder for opt-outs, bounces and unrecognized addresses.
2. Set `ALLOW_SEND=true` only when ready. Review a draft using `company-agents venture show P1` and the dashboard. Start with your own approved test address.
3. Submit one reviewed message with `company-agents venture send P1 --approve CODE`. The CLI polls the mailbox first. A new reply can invalidate a draft. SMTP acceptance means the provider accepted the submission. Check the mailbox for bounces.
4. Poll regularly with `company-agents venture sync` or `company-agents venture tick`. The latter can draft responses. It never submits them. Use `company-agents venture stop buyer@example.org` for a manual opt-out.

The adapter uses [Nodemailer](https://nodemailer.com/smtp) for plain-text SMTP, [ImapFlow](https://imapflow.com/docs/guides/fetching-messages/) for read-only IMAP and [MailParser](https://nodemailer.com/extras/mailparser) for MIME decoding. It scans the newest 100 messages by default, including already-read mail. Increase `IMAP_LIMIT` up to 1,000 or poll more frequently if traffic could exceed this window. If older mail falls outside the window, review it manually. Use a dedicated sales folder. The adapter fails the poll on a malformed message or a message larger than 1 MiB including attachments. Review those messages manually, honor opt-outs, then move them to another folder. Attachments are never sent to the model by this adapter.

Inbound addresses can be spoofed. Verify buyer authority and scope independently before recording acceptance. Check reply chains, inbox aliases, bounces and opt-outs yourself. For an uncertain SMTP outcome, examine the provider's submission log before retrying. Use `venture reconcile P1 sent --reference "provider record"` or `venture reconcile P1 failed --reference "provider record"` after verification. A stable Message-ID assists investigation. SMTP cannot guarantee exactly-once delivery.

## Manual payment route

After explicit buyer acceptance, prepare the instructions using a verified account or invoice link. Review and send the draft separately. Record payment only after confirming the exact amount and a unique transaction reference at your bank or payment provider.

```sh
company-agents venture invoice P1 --manual "Use the verified instructions on signed order AC-012."
company-agents venture show P1
company-agents venture send P1 --approve CODE
# Only after confirming a cleared USD 500 payment for the USD 500 offer
company-agents venture payment P1 --reference "bank-transaction-13579" --usd 500
```

The manual route records your attestation. It has no bank connection. Treat emails, screenshots and redirects as unverified until reconciled. Keep separate accounting records for fees, currency conversion, tax, chargebacks and refunds.

## Stripe Checkout route

Use an eligible account and the least-privileged key that permits Checkout Session creation and retrieval. Begin in a test workspace with a test key. The redirect should be a public HTTPS page you control.

```dotenv
STRIPE_SECRET_KEY=sk_test_REPLACE
STRIPE_SUCCESS_URL=https://example.org/thank-you
STRIPE_LIVE=false
```

In a live workspace this route requires both a matching live-mode key and `STRIPE_LIVE=true`. The CLI uses a [one-time USD Checkout Session](https://docs.stripe.com/api/checkout/sessions/create) for an agreed amount between USD 0.50 and USD 999,999.99. Provider and merchant limits may be lower. Only links on checkout.stripe.com are accepted. The command does not issue tax invoices.

```sh
company-agents venture invoice P1
company-agents venture show P1
company-agents venture send P1 --approve CODE
company-agents venture payment P1
```

The CLI stores the returned session. Retries use an [idempotency key](https://docs.stripe.com/api/idempotent_requests) tied to the workspace, deal and invoice revision. If creation was interrupted, check the merchant dashboard before retrying after 24 hours. A session normally expires in 24 hours. A verified expired, unpaid session returns the deal to accepted so the owner can create and approve a replacement.

The payment command and `tick` [retrieve the session](https://docs.stripe.com/api/checkout/sessions/retrieve) directly. The system checks mode, ID, buyer email, amount, currency, completion and paid status. A pending payment remains open for reconciliation. Changed buyer information requires manual review. This implementation uses polling. For unattended fulfillment, implement [signed webhooks](https://docs.stripe.com/webhooks) and independent refund and dispute handling first.
