import { setTimeout as wait } from "node:timers/promises";
import { readiness } from "./readiness.js";
import { Command } from "commander";
import { writeFileSync, mkdirSync, mkdtempSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { z } from "zod";
import { Pipeline } from "./pipeline.js";
import { Store } from "./store.js";
import { overview, brief } from "./brief.js";
import { demo } from "./demo.js";
import { renderDashboard } from "./dashboard.js";

function terminal(str: string) {
  return str.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "");
}
function show(p: Pipeline, quiet = false) {
  const path = join(p.store.dir, "dashboard.html");
  writeFileSync(path, renderDashboard(p.s), { mode: 0o600 });
  writeFileSync(join(p.store.dir, "brief.txt"), brief(p.s), { mode: 0o600 });
  if (!quiet) console.log(terminal(overview(p.s)) + "\n\nPrivate dashboard: " + path);
}

export function venture(program: Command) {
  const v = program
    .command("venture")
    .description("Discover, test and sell a paid pilot. All outbound emails need exact owner approval.");
  v.command("demo")
    .description("Run a fictional business end to end. No services or keys.")
    .action(async () => {
      mkdirSync(".company-demo", { recursive: true, mode: 0o700 });
      const store = new Store(mkdtempSync(resolve(".company-demo", "run-")), "demo");
      try {
        show(await demo(store));
      } finally {
        store.close();
      }
    });
  async function run(job: (p: Pipeline) => unknown) {
    if (existsSync(".env")) process.loadEnvFile(".env");
    if (existsSync(".env.sales")) process.loadEnvFile(".env.sales");
    const mode = z.enum(["test", "live"]).parse(process.env.VENTURE_MODE || "live");
    const dir = resolve(mode === "live" ? ".company-agents" : ".company-agents/test");
    const store = new Store(dir, mode);
    try {
      const p = new Pipeline(store);
      await job(p);
      show(p);
    } catch (e) {
      // An opt-out or a pending SMTP claim can commit before a later operation fails.
      // Rebuild from the committed version, never from a partially mutated snapshot.
      const fresh = new Store(dir, mode);
      try {
        show(new Pipeline(fresh), true);
      } finally {
        fresh.close();
      }
      throw e;
    } finally {
      store.close();
    }
  }
  v.command("doctor")
    .description("Check local inference and configuration without exposing credentials.")
    .action(() => run(async () => console.log(await readiness())));
  v.command("scout <goal>")
    .description("Plan public search terms, collect evidence, generate offers and challenge them.")
    .action((goal) => run((p) => p.scout(goal)));
  v.command("discover <keywords>")
    .description("Search for pain and alternatives or import both sets.")
    .option("--file <json>", "Evidence file")
    .option("--alternatives <json>", "Competing solutions file")
    .option("--compare <query>", "Alternative product search terms")
    .action((q, o) => run((p) => p.discover(q, o.file, o.alternatives, o.compare)));
  v.command("choose <idea>")
    .description("Authorize interviewing potential buyers about one hypothesis.")
    .requiredOption("--why <reason>")
    .action((id, o) => run((p) => p.choose(id, o.why)));
  v.command("source [keywords]")
    .description("Find buying signals or import first-party leads. No email sent.")
    .option("--file <json>")
    .action((q, o) => run((p) => p.source(q || p.s.buyerSearch || p.s.query, o.file)));
  v.command("triage")
    .description("Screen up to 12 new prospects and prepare evidence-backed interview questions.")
    .action(() => run((p) => p.triage()));
  v.command("interview <lead>")
    .description("Record a real buyer conversation and the response to the pilot.")
    .requiredOption("--problem <last-instance>")
    .requiredOption("--cost <observed-impact>")
    .requiredOption("--authority <buyer-role>")
    .requiredOption("--intent <declined|exploring|requested>")
    .requiredOption("--reference <evidence>")
    .action((id, o) =>
      run((p) => p.interview(id, o.problem, o.cost, o.authority, o.intent, o.reference)),
    );
  v.command("qualify <lead>")
    .description("Confirm the buyer, relevance, address and permitted contact basis.")
    .requiredOption("--company <name>")
    .requiredOption("--email <address>")
    .requiredOption("--reason <basis>")
    .option("--proof <url>", "Owner-approved example")
    .action((id, o) => run((p) => p.qualify(id, o.company, o.email, o.reason, o.proof)));
  v.command("draft <lead>")
    .description("Prepare an intro, reply or due follow-up. Use both options for manual copy.")
    .option("--subject <title>")
    .option("--text <message>")
    .action((id, o) =>
      run((p) =>
        p.draft(
          id,
          o.text !== undefined || o.subject !== undefined
            ? { subject: o.subject, text: o.text }
            : undefined,
        ),
      ),
    );
  v.command("record-sent <lead>")
    .description("Log a reviewed draft you already sent manually. Does not dispatch.")
    .requiredOption("--approve <code>")
    .requiredOption("--reference <external-message-id>")
    .action((id, o) => run((p) => p.recordSent(id, o.approve, o.reference)));
  v.command("send <lead>")
    .description("Submit one exact reviewed draft. Polls inbox first.")
    .requiredOption("--approve <code>")
    .action((id, o) => run((p) => p.send(id, o.approve)));
  v.command("reconcile <lead> <sent-or-failed>")
    .description("Resolve an uncertain SMTP submission using the provider record.")
    .requiredOption("--reference <message-id-or-evidence>")
    .action((id, result, o) => run((p) => p.reconcile(id, result, o.reference)));
  v.command("sync")
    .description("Check replies and opt-outs. Does not send mail.")
    .action(() => run((p) => p.sync()));
  v.command("note <lead> <buyer-response>")
    .description("Record a conversation from another channel.")
    .action((id, text) => run((p) => p.note(id, text)));
  v.command("stop <email>")
    .description("Suppress this address and cancel its drafts.")
    .action((a) => run((p) => p.stop(a)));
  v.command("lost <lead> <reason>")
    .description("Record rejection or failed qualification.")
    .action((id, r) => run((p) => p.lose(id, r)));
  v.command("proposal <lead>")
    .description("Prepare a fixed-price scope for review.")
    .requiredOption("--usd <amount>")
    .requiredOption("--scope <deliverables>")
    .requiredOption("--success <criteria>")
    .requiredOption("--days <number>")
    .action((id, o) => run((p) => p.proposal(id, o.usd, o.scope, o.success, o.days)));
  v.command("revise <lead> <reason>")
    .description("Reopen a sent proposal for negotiation.")
    .action((id, r) => run((p) => p.revise(id, r)));
  v.command("accept <lead>")
    .description("Record explicit acceptance of the current offer after checking buyer evidence.")
    .requiredOption("--reference <proof>")
    .action((id, o) => run((p) => p.accept(id, o.reference)));
  v.command("invoice <lead>")
    .description("Create Stripe Checkout or draft manual payment instructions.")
    .option("--manual <instructions>")
    .action((id, o) => run((p) => p.invoice(id, o.manual)));
  v.command("payment <lead>")
    .description("Verify Stripe status or attest to a cleared manual payment with both options.")
    .option("--reference <receipt>")
    .option("--usd <cleared-amount>")
    .action((id, o) =>
      run(async (p) => {
        await p.pay(id, o.reference, o.usd);
        console.log(p.lead(id).payment ? "Payment recorded." : "No cleared payment.");
      }),
    );
  v.command("deliver <lead>")
    .description("Record completed delivery after payment.")
    .requiredOption("--reference <proof>")
    .action((id, o) => run((p) => p.deliver(id, o.reference)));
  v.command("expense <usd> <description>")
    .description("Log acquisition, fulfillment or model expenses.")
    .action((amount, note) => run((p) => p.expense(amount, note)));
  v.command("review")
    .description("Ask the manager for decisions based on the sales record.")
    .action(() => run((p) => p.review()));
  v.command("tick")
    .description("Poll inbox and checkouts, queue draft replies and due follow-ups. Never sends.")
    .option("--source", "Find and screen fresh leads first")
    .option("--review", "Include a manager brief")
    .action((o) =>
      run(async (p) => {
        if (o.source) {
          await p.source(p.s.buyerSearch || p.s.query);
          await p.triage();
        }
        await p.tick();
        if (o.review) await p.review();
      }),
    );
  v.command("watch")
    .description("Keep polling the mailbox and preparing work. No sends. Stop with Ctrl+C.")
    .option("--minutes <interval>", "Minutes between inbox checks, from 5 to 1440", "60")
    .option("--source", "Discover and screen more prospects daily")
    .option("--review", "Summarize decisions daily")
    .action(async (o) => {
      const minutes = z.coerce.number().int().min(5).max(1440).parse(o.minutes);
      let lastSource = "",
        lastReview = "";
      for (;;) {
        await run(async (p) => {
          const date = p.now().slice(0, 10);
          await p.tick();
          if (o.source && lastSource !== date) {
            await p.source(p.s.buyerSearch || p.s.query);
            await p.triage();
            lastSource = date;
          }
          if (o.review && lastReview !== date) {
            await p.review();
            lastReview = date;
          }
        });
        await wait(minutes * 60_000);
      }
    });
  v.command("dashboard")
    .description("Rebuild the private HTML dashboard and the redacted agent brief.")
    .action(() => run(() => {}));
  v.command("show <id>")
    .description("Inspect an idea or deal, including exact draft content.")
    .action((id) =>
      run((p) =>
        console.log(terminal(JSON.stringify(p.s.ideas.find((i) => i.id === id) ?? p.lead(id), null, 2))),
      ),
    );
}
