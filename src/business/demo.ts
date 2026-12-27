import { Pipeline, approval, type Connections } from "./pipeline.js";
import type { Store } from "./store.js";
import type { Evidence } from "./research.js";

function example(id: string, title: string, text: string): Evidence {
  return { url: "https://example.org/" + id, title, text, source: "Fictional example" };
}
export const pain = [
  example(
    "1",
    "Order entry takes hours",
    "Every morning we retype purchase orders into our ERP and fix item codes.",
  ),
  example(
    "2",
    "Re-keying wholesale PDFs",
    "We manually check every item code before approving a draft sales order.",
  ),
];
export const rivals = [
  example("3", "Generic PDF import", "Exports order lines but leaves unknown codes to the operator."),
];
export const prospects = [
  example("4", "Oak Supply", "We need a pilot to review missing SKU numbers."),
  example("5", "Field Wholesale", "Can anyone help with order entry from PDF attachments?"),
  example("6", "North Tools", "Seeking an order automation consultant."),
  example("7", "Lake Industrial", "We are looking for an ERP import specialist."),
  example("8", "Juniper Distribution", "Order entry clerk needed to type order lines."),
];
export const fixtures = {
  plan: { pain: "order entry", competitors: "purchase order OCR", buyers: "order automation request" },
  ideas: {
    ideas: [
      {
        buyer: "Wholesale operations manager",
        pain: "Re-keying orders leads to SKU errors.",
        offer: "Check 20 redacted purchase orders and flag unmapped codes.",
        test: "Will a distributor pay $500 to halve operator review time without new errors?",
        evidence: [
          { source: 1, quote: "we retype purchase orders" },
          { source: 2, quote: "manually check every item code" },
        ],
      },
    ],
  },
  reviews: {
    reviews: [
      {
        alternative: "Generic PDF import",
        gap: "Unmapped product codes still require review.",
        risk: "An existing ERP mapping rule may solve this.",
        competitor: 1,
        verdict: "test",
      },
    ],
  },
  draft: {
    subject: "One question about order entry",
    text: "How did you handle the last order with an unknown item code? I can show a small example that flags uncertain lines for review.",
  },
  summary: {
    summary: "One simulated pilot delivered. Check review time with the next buyer before expanding.",
    decisions: ["Can we reuse the test protocol for the next qualified buyer?"],
  },
};
export function simulated(): Connections {
  return {
    now: () => new Date(),
    ai: async (p) =>
      JSON.stringify(
        p.includes("Turn this objective")
          ? fixtures.plan
          : p.includes("Market researcher")
            ? fixtures.ideas
            : p.includes("skeptical procurement")
              ? fixtures.reviews
              : p.includes("Audit the funnel")
                ? fixtures.summary
                : fixtures.draft,
      ),
    research: async (_, o) =>
      o?.purpose === "pain" ? pain : o?.purpose === "competitors" ? rivals : prospects,
    receiveMail: async () => [],
    sendMail: async (m) => ({ messageId: "<" + m.id + "@example.org>" }),
    createInvoice: async () => ({ id: "simulation", url: "https://example.org/checkout", live: false }),
    checkPayment: async () => ({
      paid: true,
      email: "ops@example.org",
      currency: "usd",
      amountCents: 50000,
      live: false,
    }),
  };
}
export async function demo(store: Store) {
  if (store.state.mode !== "demo" || store.state.events.length)
    throw Error("Use a new, isolated demo workspace.");
  const p = new Pipeline(store, simulated());
  const send = async (id: string) => p.send(id, approval(p.lead(id), p.lead(id).messages.at(-1)!));
  await p.scout("Test an order entry pilot for wholesale distributors.");
  p.choose("I1", "Two simulated reports plus a documented comparison.");
  await p.source(p.s.buyerSearch!);
  for (const [n, address] of ["ops", "owner", "hello", "buyer"].entries()) {
    const id = "P" + (n + 1);
    p.qualify(
      id,
      prospects[n].title,
      address + "@example.org",
      "Fictional buyer requested information.",
    );
    await p.draft(id);
    if (n !== 2) await send(id);
  }
  p.note("P4", "Please unsubscribe me.");
  p.note("P2", "Does this work on scanned orders?");
  p.note("P1", "We can provide a redacted sample and compare the review times. Please send a quote.");
  p.interview(
    "P1",
    "Manual order checks after import",
    "Two hours a day",
    "Owner",
    "requested",
    "DEMO buyer call",
  );
  p.proposal(
    "P1",
    "500",
    "20 redacted orders, draft only",
    "No invented codes and review time reduced by 50%.",
    "5",
  );
  await send("P1");
  p.note("P1", "We agree to the price, timing and scope.");
  p.accept("P1", "Fictional agreement DEMO-001");
  await p.invoice("P1", "Simulated transfer only. No real payment is requested.");
  await send("P1");
  await p.pay("P1", "DEMO-RECEIPT-01", "500");
  p.deliver("P1", "Sample sign-off DEMO-A");
  p.expense("19.50", "Demonstration compute and delivery");
  await p.review();
  return p;
}
