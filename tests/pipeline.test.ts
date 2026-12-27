import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/business/store.js";
import { Pipeline, approval, usd } from "../src/business/pipeline.js";
import { analyze, complete } from "../src/business/model.js";
import { demo, simulated, fixtures, pain, rivals } from "../src/business/demo.js";
import { brief } from "../src/business/brief.js";
let dir: string, store: Store, p: Pipeline;
const approve = (id = "P1") => approval(p.lead(id), p.lead(id).messages.at(-1)!);
async function start() {
  await p.scout("Purchase order problem");
  p.choose("I1", "Two primary sources");
  await p.source("test");
  p.qualify("P1", "Company", "ops@example.org", "Customer requested contact");
  await p.draft("P1");
}
async function proposed() {
  await start();
  await p.send("P1", approve());
  p.note("P1", "I would like a quote.");
  p.proposal("P1", "500", "Scope example", "Success example", "5");
  await p.send("P1", approve());
}
async function invoiced(manual?: string) {
  await proposed();
  p.accept("P1", "Buyer email 1");
  await p.invoice("P1", manual);
  await p.send("P1", approve());
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "venture-"));
  store = new Store(dir, "demo");
  p = new Pipeline(store, simulated());
  vi.stubEnv("MAX_SENDS_PER_DAY", "10");
  vi.stubEnv("MAX_AI_CALLS_PER_DAY", "20");
  vi.stubEnv("STRIPE_LIVE", "false");
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
describe("venture business rules", () => {
  it("traces every stage, persists receipts and isolates demo", async () => {
    const q = await demo(store);
    expect(q.lead("P1").stage).toBe("delivered");
    expect(q.lead("P4").stopped).toBe(true);
    expect(brief(q.s)).not.toContain("@");
    expect(brief(q.s)).not.toContain("Oak Supply");
    expect(() => new Store(dir, "live")).toThrow(/mismatch/);
    store.close();
    store = new Store(dir, "demo");
    expect(store.state.leads[0].payment?.amount).toBe(50000);
    expect(store.state.expenses).toBe(1950);
  });
  it("rejects model-invented citations", async () => {
    await expect(
      analyze(async () => JSON.stringify(fixtures.ideas), "query", [], rivals),
    ).rejects.toThrow(/grounded/);
    const fake = structuredClone(fixtures.ideas);
    fake.ideas[0].evidence[0].quote = "A fabricated fact";
    await expect(analyze(async () => JSON.stringify(fake), "query", pain, rivals)).rejects.toThrow(
      /grounded/,
    );
  });
  it("forces a hold with no competitor or only one independent source", async () => {
    const first = fixtures.ideas.ideas[0].evidence[0];
    const fake = { ideas: [{ ...fixtures.ideas.ideas[0], evidence: [first, first] }] };
    p.io.ai = async (prompt) =>
      JSON.stringify(prompt.includes("Market researcher") ? fake : fixtures.reviews);
    await p.discover("test");
    expect(() => p.choose("I1", "Override this")).toThrow(/candidate/);
    expect(() => p.choice()).toThrow();
  });
  it("never sends private file keywords to a fallback research service", async () => {
    const search = vi.fn();
    p.io.research = search;
    await expect(p.discover("only-local", "private")).rejects.toThrow(/both/);
    expect(search).not.toHaveBeenCalled();
  });
  it("does not send after just qualification, draft or wrong approval", async () => {
    const mock = vi.fn();
    p.io.sendMail = mock;
    await start();
    const original = approve();
    await p.draft("P1", { subject: "Changed", text: "A different body that needs review." });
    await expect(p.send("P1", original)).rejects.toThrow(/draft/);
    expect(mock).not.toHaveBeenCalled();
    expect(() => p.qualify("P2", "Other", "OPS@example.org", "Duplicate")).toThrow(/duplicate/);
  });
  it("invalidates draft on buyer opt-out from the same polling cycle", async () => {
    await start();
    p.io.receiveMail = async () => [
      {
        id: "stop",
        from: "ops@example.org",
        date: p.now(),
        subject: "Hello",
        text: "Stop contacting me",
      },
    ];
    await expect(p.send("P1", approve())).rejects.toThrow(/suppressed/);
    expect(p.lead("P1").messages[0].status).toBe("cancelled");
    await p.sync();
    expect(p.s.suppression).toEqual(["ops@example.org"]);
  });
  it("deduplicates replies and ignores quoted opt-out footer", async () => {
    await start();
    await p.send("P1", approve());
    p.io.receiveMail = async () => [
      {
        id: "a",
        from: "ops@example.org",
        subject: "Re: Checking",
        date: p.now(),
        text: "What does it cost?\n> Reply STOP to opt out.",
      },
    ];
    await p.sync();
    await p.sync();
    expect(p.lead("P1").replies.length).toBe(1);
    expect(p.lead("P1").stage).toBe("conversation");
    expect(p.s.suppression).toEqual([]);
  });
  it("schedules only one follow-up at four days and never dispatches in tick", async () => {
    await start();
    await p.send("P1", approve());
    await expect(p.draft("P1")).rejects.toThrow(/not due/);
    const original = p.io.now().getTime();
    p.io.now = () => new Date(original + 5 * 86400000);
    const spy = vi.spyOn(p.io, "sendMail");
    await p.tick();
    await p.tick();
    expect(p.lead("P1").messages).toHaveLength(2);
    expect(spy).not.toHaveBeenCalled();
    await p.send("P1", approve());
    await expect(p.draft("P1")).rejects.toThrow(/limit reached/);
  });
  it("pauses ambiguous SMTP errors across restarts", async () => {
    await start();
    const code = approve();
    p.io.sendMail = vi.fn().mockRejectedValue(Error("uncertain"));
    await expect(p.send("P1", code)).rejects.toThrow(/uncertain/);
    store.close();
    store = new Store(dir, "demo");
    p = new Pipeline(store, simulated());
    await expect(p.send("P1", code)).rejects.toThrow(/Reconcile/);
    p.reconcile("P1", "sent", "<provider-record@example.org>");
    expect(p.lead("P1").stage).toBe("contacted");
    await expect(p.send("P1", code)).rejects.toThrow(/draft/);
  });
  it("refuses to submit from a stale process", async () => {
    await start();
    const old = new Store(dir, "demo"),
      stale = new Pipeline(old, simulated());
    const spy = vi.spyOn(stale.io, "sendMail");
    p.stop("ops@example.org");
    try {
      await expect(stale.send("P1", approve())).rejects.toThrow(/concurrently/);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      old.close();
    }
  });
  it("cannot equate a first reply, negotiation or draft with a sale", async () => {
    await start();
    expect(() => p.proposal("P1", "1", "scope one", "test one", "2")).toThrow();
    await p.send("P1", approve());
    p.note("P1", "Yes please!");
    expect(() => p.accept("P1", "Approved")).toThrow();
    p.proposal("P1", "500", "scope one", "test one", "2");
    expect(() => p.accept("P1", "Approved")).toThrow();
    await p.send("P1", approve());
    p.revise("P1", "Scope changed");
    await expect(p.invoice("P1")).rejects.toThrow();
    expect(() => p.deliver("P1", "anything")).toThrow();
  });
  it("rejects wrong amount, mode, customer and currency, ignores unpaid, records once", async () => {
    await invoiced();
    const valid = await p.io.checkPayment("x");
    for (const bad of [
      { email: "other@example.org" },
      { amountCents: 50001 },
      { currency: "eur" },
      { live: true },
    ]) {
      p.io.checkPayment = async () => ({ ...valid, ...bad });
      await expect(p.pay("P1")).rejects.toThrow(/match/);
    }
    p.io.checkPayment = async () => ({ ...valid, paid: false });
    await p.pay("P1");
    expect(p.lead("P1").stage).toBe("invoiced");
    p.io.checkPayment = async () => valid;
    await p.pay("P1");
    await p.pay("P1");
    expect(p.s.events.filter((x) => x.what.includes("payment recorded"))).toHaveLength(1);
  });
  it("allows a new checkout only after expiry", async () => {
    await invoiced();
    const valid = await p.io.checkPayment("x");
    p.io.checkPayment = async () => ({ ...valid, paid: false, expired: true });
    await p.pay("P1");
    expect(p.lead("P1").stage).toBe("accepted");
    expect(p.lead("P1").invoiceRevision).toBe(1);
    expect(p.lead("P1").invoice).toBeUndefined();
  });
  it("requires exact cleared amount and distinct receipt references", async () => {
    await invoiced("Sample payment instructions");
    await expect(p.pay("P1", "MANUAL-REF", "400")).rejects.toThrow(/amount/);
    await p.pay("P1", "MANUAL-REF", "500");
    const twin = structuredClone(p.lead("P1"));
    twin.id = "P10";
    delete twin.payment;
    twin.stage = "invoiced";
    p.s.leads.push(twin);
    await expect(p.pay("P10", "MANUAL-REF", "500")).rejects.toThrow(/already/);
    expect(usd("500.05")).toBe(50005);
    expect(() => usd("500.001")).toThrow();
  });
  it("limits even failed model calls and send attempts", async () => {
    vi.stubEnv("MAX_AI_CALLS_PER_DAY", "1");
    p.io.ai = async () => "<invalid>";
    await expect(p.discover("demo")).rejects.toThrow(/invalid/);
    await expect(p.discover("demo")).rejects.toThrow(/limit/);
    vi.stubEnv("MAX_AI_CALLS_PER_DAY", "20");
    vi.stubEnv("MAX_SENDS_PER_DAY", "1");
    p.io.ai = simulated().ai;
    await start();
    await p.send("P1", approve());
    p.note("P1", "Please discuss price.");
    await p.draft("P1");
    await expect(p.send("P1", approve())).rejects.toThrow(/cap/);
  });
  it("only connects to local Ollama, sends JSON-mode prompts with no tools", async () => {
    vi.stubEnv("VENTURE_AI", "ollama");
    vi.stubEnv("OLLAMA_HOST", "http://remote.invalid");
    await expect(complete("Hello")).rejects.toThrow(/local/);
    vi.stubEnv("OLLAMA_HOST", "http://localhost:11434");
    const request = vi.fn().mockResolvedValue(Response.json({ message: { content: "{}" } }));
    vi.stubGlobal("fetch", request);
    expect(await complete("hello")).toBe("{}");
    const body = JSON.parse(request.mock.calls[0][1].body);
    expect(body.format).toBe("json");
    expect(body.tools).toBeUndefined();
  });
});
it("screens only grounded prospects and never assigns an AI-generated address", async () => {
  await start();
  const review = {
    fit: "investigate",
    quote: "help with order entry",
    reason: "Matching pain",
    ask: "Who owns this?",
  };
  p.io.ai = async () =>
    JSON.stringify({
      results: [
        { ...review, id: "P2" },
        { ...review, id: "P3" },
        { ...review, id: "P100" },
      ],
    });
  await p.triage();
  expect(p.lead("P2").screening?.fit).toBe("investigate");
  expect(p.lead("P2").email).toBeUndefined();
  expect(p.lead("P3").screening).toBeUndefined();
});
it("requires proof of sending manually, records objections and reserves payment for receipts", async () => {
  await start();
  expect(() => p.recordSent("P1", "incorrect", "Gmail-123")).toThrow();
  p.recordSent("P1", approve(), "Gmail-123");
  p.note("P1", "Pricing is too high");
  p.interview("P1", "Duplicated entry", "30 min daily", "Manager", "declined", "Notes 1234");
  p.lose("P1", "Pricing beyond budget");
  expect(brief(p.s)).toContain("Interviews: 1");
  expect(brief(p.s)).toContain("Paid: 0");
});
it("does not queue another introduction when a reply arrives before reconciliation", async () => {
  await start();
  p.io.sendMail = vi.fn().mockRejectedValue(Error("uncertain"));
  await expect(p.send("P1", approve())).rejects.toThrow();
  p.io.receiveMail = async () => [
    {
      from: "ops@example.org",
      subject: "Reply",
      text: "Can we discuss the pilot?",
      date: p.now(),
      id: "r1",
    },
  ];
  await p.sync();
  p.reconcile("P1", "sent", "Provider accepted id 123");
  expect(p.lead("P1").stage).toBe("conversation");
  expect(p.lead("P1").next).toBeUndefined();
});
it("rejects production inboxes in a test workspace", async () => {
  store.close();
  store = new Store(join(dir, "test"), "test");
  vi.stubEnv("IMAP_HOST", "mail.example.com");
  await expect(new Pipeline(store).sync()).rejects.toThrow(/local IMAP/);
});
