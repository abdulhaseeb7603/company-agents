import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:net";
import { once } from "node:events";
import { hasOpenSSL, mailbox } from "./mail-fixture.js";
import { checkPayment, createInvoice, receiveMail, sendMail } from "../src/business/channels.js";

const outbound = {
  to: "buyer@example.test",
  subject: "Pilot proposal",
  text: "What would you test?",
  id: "proposal-7",
  inReplyTo: "<hello@example.test>",
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("mail safeguards", () => {
  beforeEach(() => {
    vi.stubEnv("MAIL_FROM", "sender@example.test");
  });
  it("rejects multiple recipients and header injection before network I/O", async () => {
    for (const bad of [
      { to: "a@d.test,b@d.test" },
      { subject: "Hello\r\nBcc: evil@e.test" },
      { inReplyTo: "<hello@example.test>\r\nBcc: evil@e.test" },
    ]) {
      await expect(sendMail({ ...outbound, ...bad })).rejects.toMatchObject({ name: "ZodError" });
    }
  });
  it("refuses SMTP without STARTTLS before transmitting credentials or content", async () => {
    const commands: string[] = [];
    const plain = createServer((socket) => {
      socket.write("220 localhost ESMTP\r\n");
      socket.on("data", (chunk) => {
        const command = chunk.toString();
        commands.push(command);
        if (command.startsWith("EHLO")) socket.write("250-localhost\r\n250 AUTH PLAIN\r\n");
        else socket.end("502 Unsupported\r\n");
      });
    });
    plain.listen(0, "127.0.0.1");
    await once(plain, "listening");
    try {
      const address = plain.address();
      if (!address || typeof address === "string") throw new Error("Missing loopback port");
      vi.stubEnv("SMTP_HOST", "127.0.0.1");
      vi.stubEnv("SMTP_PORT", String(address.port));
      vi.stubEnv("SMTP_USER", "sender");
      vi.stubEnv("SMTP_PASS", "local-only");
      await expect(sendMail(outbound)).rejects.toThrow("SMTP submission unconfirmed");
      expect(commands.join("")).not.toMatch(/AUTH |MAIL FROM:|RCPT TO:|DATA/);
      expect(commands.join("")).toMatch(/EHLO/);
    } finally {
      plain.close();
    }
  });
  it("requires explicit credentials, validates limits", async () => {
    vi.stubEnv("IMAP_HOST", "");
    vi.stubEnv("SMTP_HOST", "");
    vi.stubEnv("SMTP_PORT", "465");
    await expect(receiveMail()).rejects.toThrow("IMAP_HOST");
    await expect(sendMail(outbound)).rejects.toThrow("SMTP_HOST");
    vi.stubEnv("SMTP_PORT", "70000");
    await expect(sendMail(outbound)).rejects.toThrow("SMTP_PORT");
  });
});

describe.skipIf(!hasOpenSSL)("TLS loopback mail protocols", () => {
  it("submits a single text-only envelope with stable Message-ID and reply reference", async () => {
    const smtp = await mailbox();
    const { lines } = smtp;
    try {
      const { messageId } = await sendMail(outbound);
      expect(messageId).toMatch(/^<[a-f0-9]{64}@example\.test>$/);
      expect(lines.filter((l) => l.startsWith("RCPT TO:"))).toEqual(["RCPT TO:<buyer@example.test>"]);
      expect(lines.join("\r\n").replace(/\r\n[ \t]+/g, " ")).toContain("Message-ID: " + messageId);
      expect(lines).toContain("In-Reply-To: <hello@example.test>");
      expect(lines).toContain("What would you test?");
      expect(lines).toContain("Content-Type: text/plain; charset=utf-8");
      expect(await sendMail(outbound)).toEqual({ messageId });
    } finally {
      smtp.close();
    }
  });

  it("reads the latest message via EXAMINE, decodes MIME and deduplicates by mailbox UID", async () => {
    const imap = await mailbox();
    const { commands } = imap;
    vi.stubEnv("IMAP_LIMIT", "1");
    const raw = [
      "From: Alex <Buyer@example.test>",
      "Subject: =?UTF-8?B?WWVzIQ==?=",
      "Message-ID: <reply@example.test>",
      "In-Reply-To: <offer@seller.test>",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "Budget =3D 500",
      "",
    ].join("\r\n");
    imap.inbox.push({ raw: "ignored" }, { raw });
    try {
      const mail = await receiveMail();
      expect(mail).toMatchObject([
        {
          from: "buyer@example.test",
          subject: "Yes!",
          text: "Budget = 500\n",
          inReplyTo: "<offer@seller.test>",
          replyMessageId: "<reply@example.test>",
          date: "2026-12-21T10:00:00.000Z",
        },
      ]);
      expect(mail[0].id).toMatch(/^[a-f0-9]{64}$/);
      expect(await receiveMail()).toEqual(mail);
      expect(commands.some((c) => c.includes(" EXAMINE INBOX"))).toBe(true);
      expect(commands.some((c) => c.includes(" FETCH 2") && c.includes("BODY.PEEK"))).toBe(true);
      expect(commands.some((c) => c.includes(" STORE "))).toBe(false);
      imap.inbox[1].size = 1024 * 1024 + 1;
      await expect(receiveMail()).rejects.toThrow("IMAP poll incomplete");
    } finally {
      imap.close();
    }
  });
});

describe("Stripe Checkout via mocked fetch", () => {
  const order = { id: "deal-7", email: "buyer@example.test", amountCents: 50_000, description: "Pilot" };
  const id = "cs_test_abc7";
  const url = "https://checkout.stripe.com/c/pay/" + id;
  let changes: Record<string, unknown>;
  let post: URLSearchParams;
  const request = vi.fn(async (_url: string, request: RequestInit) => {
    if (request.method === "POST") post = request.body as URLSearchParams;
    const complete = request.method === "GET";
    return Response.json({
      object: "checkout.session",
      id,
      url: complete ? null : url,
      livemode: false,
      mode: "payment",
      status: complete ? "complete" : "open",
      payment_status: complete ? "paid" : "unpaid",
      customer_email: order.email,
      customer_details: complete ? { email: order.email } : null,
      client_reference_id: post.get("client_reference_id"),
      metadata: { buyer: post.get("metadata[buyer]"), amount: post.get("metadata[amount]") },
      amount_total: order.amountCents,
      currency: "usd",
      ...changes,
    });
  });
  beforeEach(() => {
    changes = {};
    request.mockClear();
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture");
    vi.stubEnv("STRIPE_SUCCESS_URL", "https://example.test/thank-you");
    vi.stubEnv("STRIPE_LIVE", "");
    vi.stubGlobal("fetch", request);
  });
  it("pins the host, binds the quote to USD cents, and retries with the same opaque key", async () => {
    expect(await createInvoice(order)).toEqual({ id, url, live: false });
    await createInvoice(order);
    const [endpoint, init] = request.mock.calls[0];
    expect(endpoint).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: { Authorization: "Bearer sk_test_fixture" },
    });
    const headers = new Headers(init.headers);
    expect(headers.get("Idempotency-Key")).toMatch(/^company-agents-checkout-[a-f0-9]{64}$/);
    expect(request.mock.calls[1][1].headers).toEqual(init.headers);
    expect(post.get("line_items[0][price_data][currency]")).toBe("usd");
    expect(post.get("line_items[0][price_data][unit_amount]")).toBe("50000");
    expect(await checkPayment(id)).toEqual({
      paid: true,
      amountCents: 50_000,
      email: order.email,
      currency: "usd",
      live: false,
    });
    expect(request.mock.calls.at(-1)?.[0]).toBe(endpoint + "/" + id);
  });
  it("refuses live credentials by default, bad amounts, injected paths and HTTP redirects", async () => {
    await expect(checkPayment(id + "/../../customers")).rejects.toThrow("Invalid Stripe session");
    await expect(createInvoice({ ...order, amountCents: 123.45 })).rejects.toThrow();
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_fixture");
    await expect(createInvoice(order)).rejects.toThrow("STRIPE_LIVE");
    vi.stubEnv("STRIPE_LIVE", "true");
    await expect(checkPayment(id)).rejects.toThrow("Invalid Stripe session");
    vi.stubEnv("STRIPE_SUCCESS_URL", "http://example.test");
    await expect(createInvoice(order)).rejects.toThrow("HTTPS");
    expect(request).not.toHaveBeenCalled();
  });
  it("requires an exact complete and paid match, including the buyer and mode", async () => {
    await createInvoice(order);
    for (const pending of [
      { payment_status: "unpaid" },
      { status: "expired" },
      { payment_status: "no_payment_required" },
    ]) {
      changes = pending;
      expect((await checkPayment(id)).paid).toBe(false);
    }
    changes = { status: "expired", payment_status: "unpaid" };
    expect(await checkPayment(id)).toMatchObject({ paid: false, expired: true });
    for (const invalid of [
      { amount_total: 1_000 },
      { currency: "eur" },
      { id: id + "2" },
      { livemode: true },
      { customer_details: null },
      { customer_details: { email: "different@example.test" } },
      { metadata: {} },
    ]) {
      changes = invalid;
      await expect(checkPayment(id)).rejects.toThrow();
    }
  });
  it("rejects unexpected URLs and redacts provider errors", async () => {
    for (const url of [
      "https://checkout.stripe.com.attacker.test/",
      "blob:https://checkout.stripe.com/other",
    ]) {
      changes = { url };
      await expect(createInvoice(order)).rejects.toThrow("Unexpected Stripe Checkout URL");
    }
    request.mockResolvedValueOnce(new Response("secret", { status: 429 }));
    await expect(checkPayment(id)).rejects.toThrow(/^Stripe Checkout request failed \(HTTP 429\)\.$/);
  });
});
