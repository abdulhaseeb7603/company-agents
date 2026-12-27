import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { renderDashboard } from "../src/business/dashboard.js";
import { approval } from "../src/business/pipeline.js";
import { initial, type State } from "../src/business/store.js";

const signal = {
  title: "Rekeying errors",
  text: "We need help catching misses",
  url: "https://example.org/request",
  source: "Buyer request",
};
const when = "2025-06-04T12:00:00.000Z";
function sample(mode: State["mode"] = "live"): State {
  const data = initial(mode);
  data.query = "order entry";
  data.sources = [signal];
  data.rivals = [{ ...signal, url: "https://example.org/competitor", title: "Existing solution" }];
  data.ideas = [
    {
      id: "I1",
      offer: "Trial",
      buyer: "Purchasing",
      risk: "No gap",
      alternative: "ERP add-on",
      gap: "Manual fields",
      pain: "Rekeying",
      evidence: [{ source: 1, quote: "need help catching misses" }],
      test: "Compare accuracy",
      competitor: 1,
      verdict: "test",
    },
  ];
  data.review = { summary: "Short pilot", decisions: ["Confirm scope"], at: when };
  data.events.push({ what: "Research complete", at: when });
  data.leads = [
    {
      id: "P1",
      signal,
      email: "buyer@example.org",
      company: "Oak Supply",
      stage: "conversation",
      replies: [{ id: "r", at: when, text: "Can you import PDFs?" }],
      messages: [
        {
          id: "m",
          kind: "reply",
          sender: "rep@example.org",
          subject: "PDF scope",
          text: "Let's test a sample.\nSecond line.",
          status: "draft",
          at: when,
        },
      ],
    },
  ];
  return data;
}

describe("private founder dashboard", () => {
  it("explains how to start, with no external assets and a hash-limited script", () => {
    const page = renderDashboard(initial("live"));
    expect(page).toContain("company-agents venture scout");
    expect(page).not.toMatch(/<script src=|<link |<img |<form |<iframe |@import|fetch\(/i);
    const script = page.match(/<script>([\s\S]+?)<\/script>/)![1];
    expect(page).toContain(
      "script-src 'sha256-" + createHash("sha256").update(script).digest("base64") + "'",
    );
  });
  it("shows draft details, the exact approval command, objections, manager decisions and sources", () => {
    const s = sample(),
      l = s.leads[0];
    const page = renderDashboard(s);
    for (const value of [
      "buyer@example.org",
      "rep@example.org",
      "PDF scope",
      "Let&#39;s test a sample.\nSecond line.",
      "Can you import PDFs?",
      "Confirm scope",
      "Research complete",
      "https://example.org/competitor",
      signal.url,
      "company-agents venture send P1 --approve " + approval(l, l.messages[0]),
    ])
      expect(page).toContain(value);
  });
  it("keeps simulated, stopped and ambiguous submissions out of approval commands", () => {
    const s = sample("demo");
    expect(renderDashboard(s)).toContain("DEMO · All messages and receipts are simulated.");
    expect(renderDashboard(s)).not.toContain("--approve");
    s.mode = "test";
    expect(renderDashboard(s)).toContain("TEST · Local mail and test payments only.");
    s.suppression = ["buyer@example.org"];
    expect(renderDashboard(s)).not.toContain("--approve");
    s.suppression = [];
    s.leads[0].messages[0].status = "sending";
    const pending = renderDashboard(s);
    expect(pending).toContain("Check your mail provider");
    expect(pending).not.toContain("--approve");
  });
  it("counts only recorded payments, keeps commitments separate and distinguishes verification methods", () => {
    const s = sample();
    for (const verified of ["stripe", "operator"] as const)
      s.leads.push({
        id: "P" + (s.leads.length + 1),
        signal,
        stage: "paid",
        messages: [],
        replies: [],
        payment: { amount: 65000, ref: verified + "-01", verified, at: when },
      });
    s.leads.push({
      id: "P4",
      signal,
      stage: "invoiced",
      messages: [],
      replies: [],
      offer: { amount: 29900, scope: "Pilot", days: 10, success: "Half the time" },
    });
    s.expenses = 280000;
    const html = renderDashboard(s);
    for (const value of ["$1,300.00", "−$1,500.00", "$299.00", "Operator recorded", "Stripe checkout"])
      expect(html).toContain(value);
  });
  it("escapes inbox, search and model content, rejects unsafe links and malicious command IDs", () => {
    const s = sample();
    const attack = "</script><img src=x onerror=alert(1)>";
    s.query = s.review!.summary = s.events[0].what = attack;
    s.leads[0].replies[0].text = s.leads[0].messages[0].text = attack;
    s.leads[0].id = "P1 && echo run";
    s.ideas[0].id = "I1 && echo run";
    s.rivals[0].url = "javascript:alert(1)";
    s.leads[0].proof = "https://me:password@example.org";
    const html = renderDashboard(s);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;/script&gt;");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("password");
    expect(html).not.toContain("venture choose");
    expect(html).not.toContain("venture send");
  });
});
