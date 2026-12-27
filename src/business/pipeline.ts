import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import * as channels from "./channels.js";
import { research } from "./research.js";
import { analyze, complete, compose, draftSchema, plan, summarize, prioritize } from "./model.js";
import type { Store, Lead, Message, Stage } from "./store.js";

const day = 86400000;
const email = z
  .string()
  .trim()
  .email()
  .max(254)
  .regex(/^[^\s<>,;:"]+$/)
  .toLowerCase();
const line = z
  .string()
  .trim()
  .min(2)
  .max(500)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const reference = line.min(6);
const url = z
  .string()
  .url()
  .max(1800)
  .refine((s) => {
    const u = new URL(s);
    return u.protocol === "https:" && !u.username && !u.password;
  }, "Provide a public HTTPS URL without credentials");
const integer = (value: unknown, max = 500) => z.coerce.number().int().min(1).max(max).parse(value);
export function usd(s: string) {
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(s)) throw Error("Enter USD as e.g. 500.00");
  return z
    .number()
    .int()
    .min(50)
    .max(99999999)
    .parse(Math.round(Number(s) * 100));
}
export function price(cents: number) {
  return "$" + (cents / 100).toFixed(2);
}
const dependencies = { ...channels, ai: complete, research, now: () => new Date() };
export type Connections = typeof dependencies;
const hardStop =
  /\b(unsubscribe|opt[ -]?out|remove (me|my (?:address|email))|do ?n['’]?t (?:ever )?(?:email|contact|message)|do not (?:ever )?(?:email|contact|message)|no (?:more|further) (?:emails?|messages?|contact)|stop(?: (?:sending|contacting|emailing|messaging|mailing))?|not interested|no thanks|no thank you|take me off|leave me alone)\b/i;
function inStage(l: Lead, ...stages: Stage[]) {
  if (!stages.includes(l.stage)) throw Error(`${l.id} is ${l.stage}. Expected ${stages.join(" or ")}.`);
}
function cancelDrafts(l: Lead) {
  for (const m of l.messages) if (m.status === "draft") m.status = "cancelled";
}
export function approval(l: Lead, m: Message) {
  return createHash("sha256")
    .update(JSON.stringify([m.id, m.sender, l.email, m.subject, m.text, m.inReplyTo]))
    .digest("hex")
    .slice(0, 12);
}
export class Pipeline {
  readonly io: Connections;
  get s() {
    return this.store.state;
  }
  constructor(
    readonly store: Store,
    io: Partial<Connections> = {},
  ) {
    this.io = { ...dependencies, ...io };
  }
  now() {
    return this.io.now().toISOString();
  }
  log(what: string) {
    this.s.events.push({ at: this.now(), what });
    this.store.save();
  }
  private ai = async (prompt: string) => {
    const date = this.now().slice(0, 10);
    const used = this.s.calls[date] ?? 0;
    if (used >= integer(process.env.MAX_AI_CALLS_PER_DAY || "20", 1000))
      throw Error("Daily venture model call limit reached.");
    this.s.calls[date] = used + 1;
    this.store.save();
    return this.io.ai(prompt);
  };
  lead(id: string) {
    const lead = this.s.leads.find((l) => l.id === id);
    if (!lead) throw Error("Unknown lead " + id);
    return lead;
  }
  choice() {
    const idea = this.s.ideas.find((i) => i.id === this.s.chosen);
    if (!idea) throw Error("Review the evidence and choose a pilot hypothesis first.");
    return idea;
  }
  async scout(goal: string) {
    if (this.s.chosen) throw Error("Finish this cohort before starting another.");
    const objective = reference.parse(goal);
    const q = await plan(this.ai, objective);
    await this.discover(q.pain, undefined, undefined, q.competitors);
    this.s.goal = objective;
    this.s.buyerSearch = q.buyers;
    this.log("Manager stored public search plan.");
  }
  async review() {
    const s = this.s;
    const result = await summarize(this.ai, {
      mode: s.mode,
      goal: s.goal ?? s.query,
      date: this.now(),
      expensesUsd: price(s.expenses),
      idea: s.ideas.find((i) => i.id === s.chosen),
      candidates: s.ideas.map((i) => [i.id, i.verdict, i.risk]),
      pipeline: s.leads.reduce<Record<string, number>>((a, l) => {
        a[l.stage] = (a[l.stage] ?? 0) + 1;
        return a;
      }, {}),
      paymentsUsd: price(s.leads.reduce((n, l) => n + (l.payment?.amount ?? 0), 0)),
      conversations: s.leads
        .filter((l) => l.replies.length || l.lost)
        .slice(-15)
        .map((l) => ({
          id: l.id,
          stage: l.stage,
          stopped: l.stopped,
          interview: l.interview
            ? {
                problem: l.interview.problem,
                cost: l.interview.cost,
                authority: l.interview.authority,
                intent: l.interview.intent,
              }
            : undefined,
          last: l.replies.at(-1)?.text.slice(0, 350),
          lost: l.lost,
        })),
    });
    s.review = { ...result, at: this.now() };
    this.log("Manager submitted decision brief.");
  }
  async discover(query: string, file?: string, alternatives?: string, comparison?: string) {
    if (this.s.chosen)
      throw Error("Discovery locked for an active cohort. Use a new workspace to test another.");
    if (!!file !== !!alternatives)
      throw Error(
        "Supply both --file and --alternatives or neither. Private research is never silently mixed with public search.",
      );
    const [sources, rivals] = await Promise.all([
      this.io.research(query, { file, purpose: "pain" }),
      this.io.research(comparison || query, { file: alternatives, purpose: "competitors" }),
    ]);
    if (!sources.length) throw Error("No pain evidence. Change keywords or import interviews.");
    const ideas = await analyze(this.ai, query, sources, rivals);
    delete this.s.goal;
    delete this.s.buyerSearch;
    delete this.s.review;
    Object.assign(this.s, { query, sources, rivals, ideas });
    this.log(`Research and challenge completed for ${ideas.length} opportunities.`);
  }
  choose(id: string, why: string) {
    if (this.s.chosen) throw Error("Cohort already selected.");
    const idea = this.s.ideas.find((i) => i.id === id);
    if (!idea || idea.verdict !== "test")
      throw Error(
        "Only a research candidate rated test can proceed. Collect independent evidence and an alternative first.",
      );
    this.s.decision = reference.parse(why);
    this.s.chosen = id;
    this.log("Owner authorized customer interviews for " + id + ". Demand remains unconfirmed.");
  }
  async source(query: string, file?: string) {
    this.choice();
    const signals = await this.io.research(query, { file, purpose: "prospects" });
    let count = 0;
    for (const signal of signals) {
      if (this.s.leads.some((l) => l.signal.url === signal.url)) continue;
      this.s.leads.push({
        id: "P" + (this.s.leads.length + 1),
        signal,
        stage: "prospect",
        messages: [],
        replies: [],
      });
      count++;
    }
    this.log("Added " + count + " new public signals for qualification.");
  }
  async triage() {
    const candidates = this.s.leads.filter((l) => l.stage === "prospect" && !l.screening).slice(0, 12);
    if (!candidates.length) return;
    const reviews = await prioritize(this.ai, this.choice(), candidates);
    for (const { id, ...screening } of reviews) this.lead(id).screening = screening;
    this.log(
      "Sales screened " +
        reviews.length +
        " of " +
        candidates.length +
        " signals with matching citations. Owner verification pending.",
    );
  }
  interview(id: string, problem: string, cost: string, authority: string, intent: string, ref: string) {
    const l = this.lead(id);
    inStage(l, "conversation", "proposed", "accepted", "invoiced", "paid", "delivered");
    const data = {
      problem: reference.parse(problem),
      cost: line.parse(cost),
      authority: line.parse(authority),
      intent: z.enum(["declined", "exploring", "requested"]).parse(intent),
      reference: reference.parse(ref),
    };
    l.interview = data;
    this.log(id + " interview recorded. Buyer response: " + data.intent);
  }
  qualify(id: string, company: string, to: string, reason: string, proof?: string) {
    const l = this.lead(id);
    inStage(l, "prospect", "qualified");
    const target = email.parse(to);
    if (this.s.suppression.includes(target) || this.s.leads.some((p) => p !== l && p.email === target))
      throw Error("Suppressed or duplicate address.");
    if (l.messages.some((m) => m.status === "sending")) throw Error("Reconcile pending mail first.");
    const data = {
      company: line.max(110).parse(company),
      email: target,
      reason: reference.parse(reason),
      proof: url.optional().parse(proof),
    };
    cancelDrafts(l);
    Object.assign(l, data, { stage: "qualified" });
    this.log(id + " contact, fit and outreach basis reviewed by owner.");
  }
  private canWrite(l: Lead) {
    if (!l.email || l.stopped || this.s.suppression.includes(l.email) || l.stage === "lost")
      throw Error("Address unavailable or suppressed.");
    if (l.messages.some((m) => m.status === "sending")) throw Error("Reconcile pending mail first.");
  }
  private prepare(l: Lead, kind: Message["kind"], subject: string, body: string) {
    this.canWrite(l);
    const dry = this.s.mode === "demo";
    const sender = dry ? "founder@example.org" : email.parse(process.env.MAIL_FROM);
    const name = dry ? "Demo Supply" : line.parse(process.env.BUSINESS_NAME);
    const address = dry ? "Simulation only" : line.parse(process.env.POSTAL_ADDRESS);
    const marketing = ["intro", "followup"].includes(kind);
    const footer = marketing
      ? `Commercial inquiry from ${name}\n${address}\nReply STOP to opt out.`
      : `${name}\n${address}`;
    const m: Message = {
      kind,
      subject: line.max(180).parse(subject),
      sender,
      id: randomUUID(),
      text: body.trim() + "\n\n" + footer,
      status: "draft",
      at: this.now(),
      inReplyTo: l.replies.at(-1)?.messageId,
    };
    cancelDrafts(l);
    l.messages.push(m);
    this.log(l.id + " " + kind + " draft pending review.");
    return m;
  }
  async draft(id: string, custom?: { subject: string; text: string }) {
    const l = this.lead(id);
    this.canWrite(l);
    inStage(l, "qualified", "contacted", "conversation", "proposed", "accepted", "invoiced");
    const kind = l.stage === "qualified" ? "intro" : l.stage === "contacted" ? "followup" : "reply";
    if (kind === "followup" && (!l.next || l.next > this.now()))
      throw Error("Follow-up not due or limit reached.");
    if (l.messages.some((m) => m.status === "draft" && (m.kind === "proposal" || m.kind === "invoice")))
      throw Error("Review the outstanding offer or invoice first.");
    const idea = this.choice();
    const msg = custom
      ? draftSchema.parse(custom)
      : await compose(this.ai, {
          kind,
          company: l.company,
          pain: idea.pain,
          offer: idea.offer,
          proof: l.proof,
          signal: l.signal.text.slice(0, 700),
          latestReply: l.replies.at(-1)?.text.slice(0, 1500),
          lastSent: l.messages
            .filter((m) => m.status === "sent")
            .at(-1)
            ?.text.slice(0, 1000),
          calendar: process.env.BOOKING_URL ? url.parse(process.env.BOOKING_URL) : undefined,
        });
    return this.prepare(l, kind, msg.subject, msg.text);
  }
  proposal(id: string, amount: string, scope: string, success: string, days: string) {
    const l = this.lead(id);
    inStage(l, "conversation");
    const offer = {
      amount: usd(amount),
      scope: reference.parse(scope),
      success: reference.parse(success),
      days: integer(days, 365),
    };
    this.canWrite(l);
    l.offer = offer;
    return this.prepare(
      l,
      "proposal",
      "Pilot proposal for " + l.company,
      `Scope: ${offer.scope}\nAcceptance test: ${offer.success}\nFee: ${price(offer.amount)} USD, payable before work begins.\nDelivery: ${offer.days} days after payment and receipt of inputs.\n\nPlease reply confirming the scope, price and delivery terms, or let us know what needs to change.`,
    );
  }
  accept(id: string, ref: string) {
    const l = this.lead(id);
    inStage(l, "proposed");
    const m = l.messages.filter((m) => m.kind === "proposal" && m.status === "sent").at(-1);
    if (!m || !l.offer) throw Error("No sent offer.");
    if (l.messages.some((m) => m.status === "sending")) throw Error("Reconcile pending mail first.");
    l.offer.accepted = reference.parse(ref);
    cancelDrafts(l);
    l.stage = "accepted";
    this.log(id + " owner recorded buyer acceptance. Payment outstanding.");
  }
  async invoice(id: string, instructions?: string) {
    const l = this.lead(id);
    inStage(l, "accepted");
    this.canWrite(l);
    const o = l.offer!;
    if (!o.accepted) throw Error("No accepted terms.");
    const live = this.s.mode === "live";
    if (
      l.invoice &&
      (instructions !== undefined
        ? l.invoice.mode !== "manual" || l.invoice.url !== instructions.trim()
        : l.invoice.mode !== "stripe")
    )
      throw Error("Existing payment request differs. Reuse its original instructions.");
    if (!l.invoice) {
      const key = this.s.workspace + "-" + id + "-" + (l.invoiceRevision ?? 0);
      if (instructions)
        l.invoice = { mode: "manual", id: key, url: reference.parse(instructions), live };
      else {
        if (live !== (process.env.STRIPE_LIVE === "true"))
          throw Error("Set STRIPE_LIVE to match the workspace mode or provide manual instructions.");
        const result = await this.io.createInvoice({
          id: key,
          amountCents: o.amount,
          email: l.email!,
          description: "Pilot for " + l.company,
        });
        if (result.live !== live) throw Error("Payment mode mismatch.");
        l.invoice = { mode: "stripe", ...result };
      }
      this.store.save();
    }
    return this.prepare(
      l,
      "invoice",
      "Payment request for " + l.company,
      `Thank you for approving the pilot. Amount due: ${price(o.amount)} USD.\nScope: ${o.scope}\n\n${l.invoice.url}\n\nReference: ${this.s.workspace.slice(0, 8)}-${id}`,
    );
  }
  async pay(id: string, ref?: string, amount?: string) {
    const l = this.lead(id);
    if (l.payment) return;
    inStage(l, "invoiced");
    const inv = l.invoice!,
      expected = l.offer!.amount;
    let receipt = inv.id;
    if (inv.live !== (this.s.mode === "live")) throw Error("Payment mode mismatch.");
    if (inv.mode === "stripe") {
      const r = await this.io.checkPayment(inv.id);
      if (!r.paid) {
        if ("expired" in r && r.expired) {
          l.invoiceRevision = (l.invoiceRevision ?? 0) + 1;
          delete l.invoice;
          l.stage = "accepted";
          cancelDrafts(l);
          this.log(id + " expired checkout. Review terms and request a new invoice.");
        }
        return;
      }
      if (
        r.email !== l.email ||
        r.currency !== "usd" ||
        r.amountCents !== expected ||
        r.live !== inv.live
      )
        throw Error("Checkout does not match approved terms.");
    } else {
      receipt = reference.parse(ref);
      if (!amount || usd(amount) !== expected)
        throw Error("Cleared amount must match the agreed price.");
    }
    if (this.s.leads.some((p) => p.payment?.ref === receipt))
      throw Error("Payment reference already used.");
    l.payment = {
      ref: receipt,
      at: this.now(),
      amount: expected,
      verified: inv.mode === "stripe" ? "stripe" : "operator",
    };
    l.stage = "paid";
    cancelDrafts(l);
    this.log(id + " payment recorded (" + l.payment.verified + "). Handoff to delivery.");
  }
  deliver(id: string, ref: string) {
    const l = this.lead(id);
    inStage(l, "paid");
    l.delivery = reference.parse(ref);
    l.stage = "delivered";
    this.log(id + " delivery recorded.");
  }
  expense(amount: string, note: string) {
    const value = usd(amount);
    const reason = line.parse(note);
    this.s.expenses += value;
    this.log("Expense " + price(value) + " " + reason);
  }
  lose(id: string, reason: string) {
    const l = this.lead(id);
    inStage(l, "prospect", "qualified", "contacted", "conversation", "proposed");
    if (l.messages.some((m) => m.status === "sending")) throw Error("Reconcile pending mail first.");
    l.lost = line.parse(reason);
    l.stage = "lost";
    cancelDrafts(l);
    delete l.next;
    this.log(id + " closed lost. " + l.lost);
  }
  stop(address: string) {
    const to = email.parse(address);
    if (!this.s.suppression.includes(to)) this.s.suppression.push(to);
    const l = this.s.leads.find((p) => p.email === to);
    if (l) {
      l.stopped = true;
      cancelDrafts(l);
      delete l.next;
    }
    this.log((l?.id ?? "Address") + " suppressed.");
  }
  private inbound(l: Lead, id: string, text: string, at: string, messageId?: string) {
    if (l.replies.some((r) => r.id === id)) return;
    // Do not treat a quoted copy of our own unsubscribe footer as an opt-out.
    const newContent = text
      .split(/(?:\nOn [^\n]+wrote:|\n[- ]*Original Message[- ]*\n)/i)[0]
      .replace(/^>.*$/gm, "")
      .replace(/Reply STOP to opt out\./gi, "");
    const optOut = hardStop.test(newContent);
    if (!optOut && (l.stopped || l.stage === "lost")) return;
    l.replies.push({ id, at, text: text.slice(0, 6000), messageId });
    cancelDrafts(l);
    delete l.next;
    if (optOut) {
      this.stop(l.email!);
      return;
    }
    if (l.stage === "contacted") l.stage = "conversation";
    this.log(l.id + " inbound recorded. Review before responding.");
  }
  note(id: string, text: string) {
    const l = this.lead(id);
    inStage(l, "contacted", "conversation", "proposed", "accepted", "invoiced");
    this.inbound(l, randomUUID(), z.string().trim().min(1).max(6000).parse(text), this.now());
  }
  async sync() {
    if (
      this.s.mode === "test" &&
      this.io.receiveMail === channels.receiveMail &&
      !["127.0.0.1", "localhost", "::1"].includes(process.env.IMAP_HOST ?? "")
    )
      throw Error("Test mode only permits local IMAP.");
    const items = await this.io.receiveMail();
    for (const r of items) {
      const from = r.from.toLowerCase();
      const l = this.s.leads.find((p) => p.email === from);
      const text = r.subject + "\n" + r.text;
      if (!l) {
        if (
          hardStop.test(text.replace(/Reply STOP to opt out\./gi, "")) &&
          !this.s.suppression.includes(from)
        )
          this.stop(from);
        continue;
      }
      const first = l.messages.find((m) => m.status === "sent" || m.status === "sending");
      if (!first || Date.parse(r.date) < Date.parse(first.at) - 60000) {
        if (hardStop.test(text.replace(/Reply STOP to opt out\./gi, "")) && !l.stopped) this.stop(from);
        continue;
      }
      this.inbound(l, r.id, text, r.date, r.replyMessageId);
    }
  }
  recordSent(id: string, code: string, ref: string) {
    const l = this.lead(id);
    this.canWrite(l);
    const m = l.messages.find((x) => x.status === "draft");
    if (!m || approval(l, m) !== code) throw Error("No matching draft. Review the exact message.");
    const receipt = "external:" + reference.parse(ref);
    if (this.s.leads.some((p) => p.messages.some((x) => x.messageId === receipt)))
      throw Error("Duplicate delivery reference.");
    this.sent(l, m, receipt);
  }
  private sent(l: Lead, m: Message, messageId: string) {
    m.status = "sent";
    m.messageId = messageId;
    m.at = this.now();
    if (m.kind === "intro") l.stage = l.replies.length ? "conversation" : "contacted";
    if (m.kind === "proposal") l.stage = "proposed";
    if (m.kind === "invoice") l.stage = "invoiced";
    if (m.kind === "intro" && !l.stopped && !l.replies.length)
      l.next = new Date(this.io.now().getTime() + 4 * day).toISOString();
    if (m.kind === "followup") delete l.next;
    this.log(
      l.id +
        " " +
        m.kind +
        (messageId.startsWith("external:")
          ? " manually recorded as sent."
          : " recorded as submitted to SMTP."),
    );
  }
  async send(id: string, code: string) {
    const l = this.lead(id);
    this.canWrite(l);
    const m = l.messages.find((x) => x.status === "draft");
    if (!m || code !== approval(l, m))
      throw Error("No matching draft. Review its current approval code.");
    if (this.s.mode !== "demo") {
      if (process.env.ALLOW_SEND !== "true" || m.sender !== email.parse(process.env.MAIL_FROM))
        throw Error("Enable ALLOW_SEND and verify the reviewed sender address.");
      if (
        this.s.mode === "test" &&
        !["127.0.0.1", "localhost", "::1"].includes(process.env.SMTP_HOST ?? "")
      )
        throw Error("Test mode only permits local SMTP.");
    }
    // Always process pending responses, including opt-outs, before committing a send.
    await this.sync();
    this.canWrite(l);
    if (m.status !== "draft") throw Error("Inbound message changed this draft. Review again.");
    const today = this.now().slice(0, 10);
    const count = this.s.leads.reduce(
      (n, p) =>
        n +
        p.messages.filter((x) => ["sent", "sending"].includes(x.status) && x.at.startsWith(today))
          .length,
      0,
    );
    if (count >= integer(process.env.MAX_SENDS_PER_DAY || "10")) throw Error("Daily send cap reached.");
    m.status = "sending";
    m.at = this.now();
    this.log(id + " owner approved " + code + ". SMTP submission pending.");
    const reply = await this.io.sendMail({
      to: l.email!,
      id: m.id,
      text: m.text,
      subject: m.subject,
      inReplyTo: m.inReplyTo,
    });
    this.sent(l, m, reply.messageId);
  }
  reconcile(id: string, result: string, referenceId: string) {
    const l = this.lead(id),
      m = l.messages.find((x) => x.status === "sending");
    if (!m) throw Error("No outstanding submission to review.");
    const ref = reference.parse(referenceId);
    if (result === "sent") this.sent(l, m, ref);
    else if (result === "failed") {
      m.status = "cancelled";
      this.log(id + " operator confirmed non-delivery: " + ref);
    } else throw Error("Use sent or failed after checking provider records.");
  }
  revise(id: string, reason: string) {
    const l = this.lead(id);
    inStage(l, "proposed");
    this.canWrite(l);
    const note = reference.parse(reason);
    delete l.offer;
    cancelDrafts(l);
    l.stage = "conversation";
    this.log(id + " reopen negotiation: " + note);
  }
  async tick() {
    await this.sync();
    const failures: string[] = [];
    for (const l of this.s.leads) {
      try {
        if (l.stage === "invoiced" && l.invoice?.mode === "stripe") await this.pay(l.id);
        if (l.stopped || l.messages.some((m) => m.status === "draft" || m.status === "sending"))
          continue;
        if (
          l.stage === "qualified" ||
          (l.stage === "contacted" && l.next && l.next <= this.now()) ||
          (l.stage === "conversation" &&
            l.replies.length &&
            l.replies.at(-1)!.at >= (l.messages.filter((m) => m.status === "sent").at(-1)?.at ?? ""))
        )
          await this.draft(l.id);
      } catch (e) {
        failures.push(l.id + ": " + (e instanceof Error ? e.message : "action required"));
      }
    }
    this.log("Review cycle finished. " + failures.length + " errors. No email sent.");
    if (failures.length) throw Error(failures.join("\n"));
  }
}
