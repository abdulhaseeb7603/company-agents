import { createHash } from "node:crypto";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import nodemailer from "nodemailer";
import { z } from "zod";

function required(name: string): string {
  const value = process.env[name];
  if (!value?.trim()) throw new Error(`Set ${name} in the operator environment. See docs/channels.md.`);
  return value;
}

function positiveInt(name: string, fallback: number, max = 65535): number {
  const value = Number(process.env[name] || fallback);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be an integer from 1 to ${max}.`);
  }
  return value;
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

const email = z
  .string()
  .max(254)
  .email()
  .regex(/^[^\s<>,;:"]+$/)
  .toLowerCase();
const line = z
  .string()
  .trim()
  .min(1)
  .max(250)
  .regex(/^[^\x00-\x1f\x7f]+$/);
const mailId = z
  .string()
  .max(256)
  .regex(/^<[^<>\s\x00-\x1f\x7f]+@[^<>\s\x00-\x1f\x7f]+>$/);

/** Send exactly one approved text message. SMTP has no exactly-once guarantee. */
export async function sendMail(input: {
  to: string;
  subject: string;
  text: string;
  id: string;
  inReplyTo?: string;
}): Promise<{ messageId: string }> {
  const to = email.parse(input.to);
  const from = email.parse(required("MAIL_FROM"));
  const subject = line.parse(input.subject);
  const text = z.string().min(1).max(100_000).parse(input.text);
  const inReplyTo = mailId.optional().parse(input.inReplyTo);
  const messageId = `<${digest(line.parse(input.id))}@${from.split("@")[1]}>`;
  const port = positiveInt("SMTP_PORT", 465);
  const transport = nodemailer.createTransport({
    host: required("SMTP_HOST"),
    port,
    secure: port === 465,
    requireTLS: true,
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
    auth: { user: required("SMTP_USER"), pass: required("SMTP_PASS") },
    disableFileAccess: true,
    disableUrlAccess: true,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  try {
    const result = await transport.sendMail({
      from,
      to,
      subject,
      text,
      messageId,
      inReplyTo,
      ...(inReplyTo ? { references: [inReplyTo] } : {}),
      envelope: { from, to: [to] },
    });
    if (result.accepted.length !== 1 || result.rejected.length) throw new Error();
    return { messageId };
  } catch {
    // Provider exceptions can include authentication details, recipients or message content.
    throw new Error("SMTP submission unconfirmed. Check provider logs before retrying.");
  } finally {
    transport.close();
  }
}

type Inbound = {
  id: string;
  from: string;
  subject: string;
  text: string;
  date: string;
  inReplyTo?: string;
  replyMessageId?: string;
};

/** Read a bounded window, including messages the operator has already read.
 * Deduplicate in the CRM, not via unread flags or spoofable Message-ID headers.
 */
export async function receiveMail(): Promise<Inbound[]> {
  const host = required("IMAP_HOST");
  const user = required("IMAP_USER");
  const folder = process.env.IMAP_FOLDER || "INBOX";
  const limit = positiveInt("IMAP_LIMIT", 100, 1000);
  const maxBytes = 1024 * 1024;
  const client = new ImapFlow({
    host,
    port: positiveInt("IMAP_PORT", 993),
    secure: true,
    auth: { user, pass: required("IMAP_PASS") },
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  // An asynchronous socket error must not crash the CLI or be mistaken for a full poll.
  let interrupted = false;
  client.on("error", () => {
    interrupted = true;
  });
  try {
    await client.connect();
    const lock = await client.getMailboxLock(folder, { readOnly: true });
    try {
      if (!client.mailbox) throw new Error();
      const { exists, uidValidity } = client.mailbox;
      const messages: Inbound[] = [];
      if (!Number.isSafeInteger(exists) || interrupted) throw new Error();
      if (!exists) return messages;
      if (!uidValidity) throw new Error();
      const range = `${Math.max(1, exists - limit + 1)}:${exists}`;
      for await (const item of client.fetch(range, {
        uid: true,
        internalDate: true,
        size: true,
        source: { start: 0, maxLength: maxBytes + 1 },
      })) {
        if (!item.source || item.source.length > maxBytes || (item.size ?? 0) > maxBytes) {
          throw new Error();
        }
        const parsed = await simpleParser(item.source, {
          skipImageLinks: true,
          skipTextToHtml: true,
          maxHtmlLengthToParse: maxBytes,
        });
        const senders = parsed.from?.value ?? [];
        if (senders.length !== 1 || !item.uid || !item.internalDate) throw new Error();
        const date = new Date(item.internalDate).toISOString();
        const sourceId = JSON.stringify([host, user, folder, String(uidValidity), item.uid]);
        const inReplyTo = mailId.safeParse(parsed.inReplyTo);
        const reply = mailId.safeParse(parsed.messageId);
        messages.push({
          id: digest(sourceId),
          date,
          from: email.parse(senders[0].address),
          subject: (parsed.subject ?? "").replace(/[\r\n]/g, " ").slice(0, 500),
          text: parsed.text ?? "",
          ...(inReplyTo.success ? { inReplyTo: inReplyTo.data } : {}),
          ...(reply.success ? { replyMessageId: reply.data } : {}),
        });
      }
      if (interrupted || messages.length !== Math.min(limit, exists)) throw new Error();
      return messages;
    } finally {
      lock.release();
    }
  } catch {
    throw new Error(
      "IMAP poll incomplete. Check access and review oversized (>1 MiB) or malformed mail manually.",
    );
  } finally {
    client.close();
  }
}

const cents = z.number().int().min(50).max(99_999_999);
const sessionId = /^cs_(test|live)_[a-zA-Z0-9]+$/;
const checkoutSession = z.object({
  id: z.string().regex(sessionId),
  object: z.literal("checkout.session"),
  mode: z.literal("payment"),
  livemode: z.boolean(),
  amount_total: cents,
  currency: z.literal("usd"),
  status: z.enum(["open", "complete", "expired"]),
  payment_status: z.enum(["paid", "unpaid", "no_payment_required"]),
  customer_email: email,
  customer_details: z.object({ email: email.nullable() }).nullish(),
  url: z.string().url().nullish(),
  client_reference_id: z.string().length(64),
  metadata: z.object({ buyer: z.string().length(64), amount: z.string() }),
});

async function stripe(id: string | undefined, body?: URLSearchParams, key?: string) {
  const secret = required("STRIPE_SECRET_KEY");
  const live = process.env.STRIPE_LIVE === "true";
  const mode = live ? "live" : "test";
  if (!new RegExp(`^(sk|rk)_${mode}_[A-Za-z0-9]+$`).test(secret)) {
    throw new Error("Stripe key missing or inconsistent with STRIPE_LIVE. Test mode is the default.");
  }
  if (id !== undefined && sessionId.exec(id)?.[1] !== mode)
    throw new Error("Invalid Stripe session ID or mode.");
  const endpoint = "https://api.stripe.com/v1/checkout/sessions" + (id ? "/" + id : "");
  const response = await fetch(endpoint, {
    method: body ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: {
      Authorization: `Bearer ${secret}`,
      ...(key ? { "Idempotency-Key": key } : {}),
    },
    body,
  });
  if (!response.ok) throw new Error(`Stripe Checkout request failed (HTTP ${response.status}).`);
  const result = checkoutSession.safeParse(await response.json().catch(() => null));
  if (!result.success) throw new Error("Invalid Stripe Checkout response.");
  const s = result.data;
  if (
    s.livemode !== live ||
    sessionId.exec(s.id)?.[1] !== mode ||
    (id && s.id !== id) ||
    s.metadata.buyer !== digest(s.customer_email) ||
    s.metadata.amount !== String(s.amount_total) ||
    (s.customer_details?.email && s.customer_details.email !== s.customer_email)
  ) {
    throw new Error("Stripe returned a different session, mode, buyer or amount. Review manually.");
  }
  return s;
}

/** A one-time Stripe Checkout Session, not a tax invoice or recurring plan. */
export async function createInvoice(input: {
  id: string;
  email: string;
  amountCents: number;
  description: string;
}): Promise<{ url: string; id: string; live: boolean }> {
  const buyer = email.parse(input.email);
  const amount = cents.parse(input.amountCents);
  const reference = digest(line.parse(input.id));
  const success = new URL(required("STRIPE_SUCCESS_URL"));
  if (success.protocol !== "https:" || success.username || success.password) {
    throw new Error("STRIPE_SUCCESS_URL must be an HTTPS URL without credentials.");
  }
  const body = new URLSearchParams({
    mode: "payment",
    customer_email: buyer,
    success_url: success.href,
    client_reference_id: reference,
    "metadata[buyer]": digest(buyer),
    "metadata[amount]": String(amount),
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][product_data][name]": line.parse(input.description),
    "line_items[0][price_data][unit_amount]": String(amount),
    "line_items[0][quantity]": "1",
  });
  const s = await stripe(undefined, body, "company-agents-checkout-" + reference);
  if (
    s.status !== "open" ||
    s.payment_status !== "unpaid" ||
    !s.url ||
    s.customer_email !== buyer ||
    s.amount_total !== amount ||
    s.client_reference_id !== reference
  ) {
    throw new Error("Stripe did not return the expected open checkout.");
  }
  const url = new URL(s.url);
  if (
    url.protocol !== "https:" ||
    url.origin !== "https://checkout.stripe.com" ||
    url.username ||
    url.password
  ) {
    throw new Error("Unexpected Stripe Checkout URL. Custom domains are unsupported.");
  }
  return { url: s.url, id: s.id, live: s.livemode };
}

export async function checkPayment(id: string) {
  const s = await stripe(id);
  const paid = s.status === "complete" && s.payment_status === "paid";
  if (paid && !s.customer_details?.email)
    throw new Error("No confirmed buyer email in Stripe Checkout.");
  return {
    paid,
    amountCents: s.amount_total,
    email: s.customer_email,
    currency: s.currency,
    live: s.livemode,
    ...(s.status === "expired" && s.payment_status === "unpaid" ? { expired: true } : {}),
  };
}
