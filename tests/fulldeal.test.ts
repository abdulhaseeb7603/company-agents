import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { simpleParser } from "mailparser";
import { approval, Pipeline, type Connections } from "../src/business/pipeline.js";
import { Store, type Message } from "../src/business/store.js";
import { hasOpenSSL, mailbox } from "./mail-fixture.js";

const buyer = "buyer@example.test";
const signals = [
  "We manually rekey emailed purchase orders.",
  "Our team types incoming orders by hand.",
];

const fixtures: Partial<Connections> = {
  now: () => new Date("2026-12-21T10:00:00Z"),
  research: async (_query, options) => {
    const purpose = options?.purpose;
    const texts =
      purpose === "pain"
        ? signals
        : [
            purpose === "competitors"
              ? "Import orders from a spreadsheet."
              : "We need order entry help.",
          ];
    return texts.map((text, index) => ({
      url: `https://${purpose}${index}.example.test/request`,
      title: "Order entry",
      text,
      source: "Test",
    }));
  },
  ai: async (prompt) => {
    if (prompt.includes('"buyers":'))
      return JSON.stringify({
        pain: "manual order entry",
        competitors: "order imports",
        buyers: "order entry help",
      });
    if (prompt.includes('"reviews":'))
      return JSON.stringify({
        reviews: [
          {
            alternative: "Spreadsheet import",
            gap: "Email attachments",
            risk: "Existing importer",
            competitor: 1,
            verdict: "test",
          },
        ],
      });
    if (prompt.includes('"ideas":'))
      return JSON.stringify({
        ideas: [
          {
            buyer: "Sales operations",
            pain: "Manual orders",
            offer: "Draft order pilot",
            test: "Compare error counts",
            evidence: signals.map((quote, n) => ({ quote, source: n + 1 })),
          },
        ],
      });
    if (prompt.includes('"subject":'))
      return JSON.stringify({
        subject: "Order entry",
        text: "May I ask about the last order you had to rekey?",
      });
    if (prompt.includes('"decisions":'))
      return JSON.stringify({
        summary: "One simulated pilot completed.",
        decisions: ["Repeat the pilot?"],
      });
    throw new Error("Unknown model task");
  },
};

function paymentFixture() {
  const keys = new Set<string>();
  let status = "open",
    last: URLSearchParams;
  const handler = vi.fn(async (url: string, options: RequestInit) => {
    const base = "https://api.stripe.com/v1/checkout/sessions";
    if (options.method === "POST") {
      expect(url).toBe(base);
      last = options.body as URLSearchParams;
      keys.add(new Headers(options.headers).get("Idempotency-Key")!);
      status = "open";
    } else {
      expect(url).toBe(base + "/cs_test_" + keys.size);
    }
    const id = "cs_test_" + keys.size;
    return Response.json({
      id,
      object: "checkout.session",
      mode: "payment",
      status,
      livemode: false,
      customer_email: last.get("customer_email"),
      customer_details: status === "complete" ? { email: buyer } : null,
      amount_total: Number(last.get("line_items[0][price_data][unit_amount]")),
      currency: last.get("line_items[0][price_data][currency]"),
      metadata: { buyer: last.get("metadata[buyer]"), amount: last.get("metadata[amount]") },
      client_reference_id: last.get("client_reference_id"),
      url: status === "open" ? "https://checkout.stripe.com/c/pay/" + id : null,
      payment_status: status === "complete" ? "paid" : "unpaid",
    });
  });
  vi.stubGlobal("fetch", handler);
  return {
    handler,
    keys,
    set: (s: "complete" | "expired") => {
      status = s;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// No live LLM, search feed, merchant or customer. The engine, SQLite, guards,
// message rendering, TLS protocols, MIME decoding and Checkout adapter are real.
describe.skipIf(!hasOpenSSL)("sales pipeline with loopback TLS and persistent SQLite", () => {
  beforeEach(() => {
    vi.stubEnv("ALLOW_SEND", "true");
    vi.stubEnv("BUSINESS_NAME", "Example Agency");
    vi.stubEnv("POSTAL_ADDRESS", "1 Test Lane, Example City");
    vi.stubEnv("STRIPE_LIVE", "false");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_local");
    vi.stubEnv("STRIPE_SUCCESS_URL", "https://example.test/thanks");
    vi.stubEnv("MAX_AI_CALLS_PER_DAY", "10");
    vi.stubEnv("MAX_SENDS_PER_DAY", "10");
    vi.stubEnv("BOOKING_URL", "");
  });

  it.each(["stripe", "manual"])(
    "takes one idea to a delivered %s pilot",
    async (method) => {
      const stripe = paymentFixture();
      const server = await mailbox();
      const dir = mkdtempSync(join(tmpdir(), "company-pilot-"));
      let db = new Store(dir, "test");
      let p = new Pipeline(db, fixtures);
      const lead = () => p.lead("P1");
      const send = (m: Message) => p.send("P1", approval(lead(), m));
      async function reply(text: string) {
        const previous = await simpleParser(server.submitted.at(-1)!);
        const raw = [
          `From: Buyer <${buyer}>`,
          "To: sender@example.test",
          "Subject: Re: " + previous.subject,
          `Message-ID: <buyer${server.inbox.length}@example.test>`,
          "In-Reply-To: " + previous.messageId,
          "Content-Type: text/plain",
          "",
          text,
          "",
        ].join("\r\n");
        server.inbox.push({ raw });
      }
      try {
        await p.scout("Explore automating order entry for distributors");
        expect(p.s.ideas[0].verdict).toBe("test");
        p.choose("I1", "Confirm with a paying buyer");
        await p.source(p.s.buyerSearch!);
        p.qualify("P1", "Sample Distribution", buyer, "Requested an example and a quote");
        const intro = await p.draft("P1");
        await expect(p.send("P1", "wrong")).rejects.toThrow();
        expect(server.submitted).toHaveLength(0);
        await send(intro);
        expect((await simpleParser(server.submitted[0])).text).toContain("Reply STOP");
        await reply("We rekey 40 orders a day. Please send a quote.\r\n> Reply STOP to opt out.");
        await p.sync();
        expect(lead().stage).toBe("conversation");
        const proposal = p.proposal("P1", "500", "Test 20 orders", "Zero critical errors", "5");
        await send(proposal);
        const sent = await simpleParser(server.submitted[1]);
        expect(sent.inReplyTo).toBe("<buyer0@example.test>");
        expect(sent.text).toContain("$500.00");
        await reply("I authorize the pilot for $500 under those terms.");
        await p.sync();
        expect(lead().replies).toHaveLength(2);
        expect(lead().stage).toBe("proposed"); // human approval is separate
        p.accept("P1", "Signed order AC-012");
        const invoice = await p.invoice(
          "P1",
          method === "manual" ? "See bank instructions in signed order." : undefined,
        );
        await send(invoice);
        expect(lead().stage).toBe("invoiced");
        expect(() => p.deliver("P1", "Delivered")).toThrow();
        db.close();
        db = new Store(dir, "test");
        p = new Pipeline(db, fixtures);
        if (method === "stripe") {
          const first = await simpleParser(server.submitted[2]);
          expect(first.text).toContain("https://checkout.stripe.com/c/pay/cs_test_1");
          await p.pay("P1");
          expect(lead().payment).toBeUndefined();
          stripe.set("expired");
          await p.pay("P1");
          expect(lead().stage).toBe("accepted");
          const next = await p.invoice("P1");
          expect(stripe.keys.size).toBe(2);
          await send(next);
          stripe.set("complete");
          await p.tick();
          expect(lead().payment).toMatchObject({ ref: "cs_test_2", amount: 50000, verified: "stripe" });
        } else {
          expect(stripe.handler).not.toHaveBeenCalled();
          await expect(p.pay("P1", "receipt-122", "499")).rejects.toThrow();
          await p.pay("P1", "receipt-122", "500");
          expect(lead().payment).toMatchObject({
            ref: "receipt-122",
            amount: 50000,
            verified: "operator",
          });
        }
        expect(lead().stage).toBe("paid");
        await p.pay("P1");
        expect(lead().replies).toHaveLength(2);
        expect(server.submitted).toHaveLength(method === "stripe" ? 4 : 3);
        p.deliver("P1", "Signed delivery #999");
        await p.review();
        expect(p.s.review?.decisions).toEqual(["Repeat the pilot?"]);
        expect(lead().stage).toBe("delivered");
      } finally {
        db.close();
        server.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    15_000,
  );

  it("cancels a reviewed draft when an opt-out arrives just before submission", async () => {
    const server = await mailbox();
    const dir = mkdtempSync(join(tmpdir(), "company-opt-out-"));
    const db = new Store(dir, "test");
    const p = new Pipeline(db, fixtures);
    try {
      await p.scout("Test lead suppression");
      p.choose("I1", "Validate with interviews");
      await p.source(p.s.buyerSearch!);
      p.qualify("P1", "Example Buyer", buyer, "Asked about a paid pilot");
      const draft = await p.draft("P1");
      const code = approval(p.lead("P1"), draft);
      server.inbox.push({
        raw: "From: buyer@example.test\r\nSubject: Contact\r\n\r\nPlease remove my address.\r\n",
      });
      await expect(p.send("P1", code)).rejects.toThrow(/suppressed/);
      expect(draft.status).toBe("cancelled");
      expect(server.submitted).toHaveLength(0);
      expect(p.s.suppression).toEqual([buyer]);
    } finally {
      db.close();
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
