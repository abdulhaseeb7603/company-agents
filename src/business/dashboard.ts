import { createHash } from "node:crypto";
import { approval, price } from "./pipeline.js";
import type { Lead, Message, State } from "./store.js";
import type { Evidence } from "./research.js";

const escape = (v: unknown) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
const money = (cents: number) =>
  (cents < 0 ? "−" : "") + price(Math.abs(cents)).replace(/\B(?=(\d{3})+\.)/g, ",");
const time = (at: string) =>
  Number.isFinite(Date.parse(at))
    ? new Date(at).toISOString().replace("T", " ").slice(0, 16) + " UTC"
    : "Unknown date";
const label = (l: Lead) => escape(l.company || l.signal.company || l.signal.title);
const latest = (l: Lead) => l.replies.at(-1);
const draft = (l: Lead) => l.messages.find((m) => m.status === "draft" || m.status === "sending");
const stopped = (l: Lead, s: State) => l.stopped || (l.email && s.suppression.includes(l.email));
const badge = (name: string, tone = "") => `<span class="tag ${tone}">${escape(name)}</span>`;

function link(href: string, text: string) {
  try {
    const url = new URL(href);
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password)
      return `<a class="external" href="${escape(url.href)}" target="_blank" rel="noopener noreferrer">${escape(text)} ↗</a>`;
  } catch {
    /* Invalid URLs remain inert. */
  }
  return escape(text);
}

function source(e: Evidence, index?: number) {
  return `<div class="source">
    <b>${index === undefined ? "" : index + 1 + ". "}${link(e.url, e.title)}</b>
    <small>${escape(e.source)} · ${escape(e.date?.slice(0, 10) ?? "Undated")}</small><p>${escape(e.text)}</p>
  </div>`;
}

// Only fixed commands and validated, generated IDs can enter a terminal command.
// Contents of customer messages, model summaries and business names never enter one.
function command(action: string) {
  return `<div class="cmd"><code>company-agents venture ${escape(action)}</code><button type="button">Copy</button></div>`;
}

function next(l: Lead, s: State) {
  if (draft(l)?.status === "sending") return "Check SMTP records";
  if (stopped(l, s)) return "Contact stopped";
  if (draft(l)) return "Review draft";
  return {
    prospect: "Verify contact",
    qualified: "Write introduction",
    contacted: l.next ? "Follow up " + time(l.next).slice(5, 10) : "Await reply",
    conversation: "Review conversation",
    proposed: "Confirm agreement",
    accepted: "Send invoice",
    invoiced: "Check payment",
    paid: "Deliver pilot",
    delivered: "Complete",
    lost: "Closed",
  }[l.stage];
}

function customer(l: Lead, s: State, n: number) {
  const offer = l.offer;
  const canDraft =
    s.mode !== "demo" &&
    !stopped(l, s) &&
    /^P[1-9]\d*$/.test(l.id) &&
    ["qualified", "conversation"].includes(l.stage);
  const tone = l.payment
    ? "green"
    : ["proposed", "accepted", "invoiced"].includes(l.stage)
      ? "gold"
      : "";
  return `<details id="lead-${n}" class="lead">
    <summary><span><b>${label(l)}</b><small>${escape(l.id)}${l.email ? " · " + escape(l.email) : ""}</small></span>
      ${badge(l.stage, tone)}<span class="action">${escape(l.stage === "prospect" && l.screening ? l.screening.fit : next(l, s))}</span>
      <span class="fee">${offer ? money(offer.amount) : "—"}</span></summary>
    <div class="detail">
      ${source(l.signal)}
      ${l.screening ? `<p><b>Screening · ${escape(l.screening.fit)}</b> ${escape(l.screening.reason)}</p><blockquote>${escape(l.screening.quote)}</blockquote><p>Ask · ${escape(l.screening.ask)}</p>` : ""}
      ${l.interview ? `<p><b>Interview · ${escape(l.interview.intent)}</b> ${escape(l.interview.problem)}</p><p>Impact · ${escape(l.interview.cost)} · Buyer · ${escape(l.interview.authority)} · ${escape(l.interview.reference)}</p>` : ""}
      ${l.reason ? "<p><b>Fit</b> · " + escape(l.reason) + "</p>" : ""}
      ${l.proof ? link(l.proof, "View demonstration") : ""}
      ${
        offer
          ? `<p><b>Pilot</b> · ${escape(offer.scope)}</p><p><b>Pass condition</b> · ${escape(offer.success)}
        · ${escape(offer.days)} days</p>${offer.accepted ? "<p>Acceptance · " + escape(offer.accepted) + "</p>" : ""}`
          : ""
      }
      ${l.invoice ? "<p>Payment request · " + escape(l.invoice.mode) + " · " + escape(l.invoice.id) + "</p>" : ""}
      ${l.delivery ? "<p>Delivery · " + escape(l.delivery) + "</p>" : ""}
      ${l.lost ? "<p>Loss reason · " + escape(l.lost) + "</p>" : ""}
      ${l.replies.length ? "<h4>Buyer replies and objections</h4>" : ""}
      ${[...l.replies]
        .reverse()
        .map((r) => `<small>${time(r.at)}</small><pre>${escape(r.text)}</pre>`)
        .join("")}
      ${l.messages
        .filter((m) => m.status === "sent")
        .reverse()
        .map(
          (m) =>
            `<details><summary>Sent · ${time(m.at)} · ${escape(m.subject)}</summary><pre>${escape(m.text)}</pre></details>`,
        )
        .join("")}
      ${draft(l) ? `<a href="#mail-${n}">Review this message ↓</a>` : canDraft ? command("draft " + l.id) : ""}
    </div>
  </details>`;
}

function message(l: Lead, m: Message, s: State, n: number) {
  const reply = latest(l);
  const blocked =
    m.status === "sending" ||
    stopped(l, s) ||
    s.mode === "demo" ||
    !l.email ||
    !/^P[1-9]\d*$/.test(l.id);
  return `<article class="panel" id="mail-${n}">
    <div class="row"><h3>${label(l)}</h3>${badge(m.kind, "gold")}</div>
    <a href="#lead-${n}">View ${escape(l.id)} in pipeline ↑</a>
    ${reply ? `<h4>Latest buyer reply</h4><pre>${escape(reply.text)}</pre>` : ""}
    <dl><dt>From</dt><dd>${escape(m.sender)}</dd><dt>To</dt><dd>${escape(l.email)}</dd>
      <dt>Subject</dt><dd>${escape(m.subject)}</dd></dl>
    <pre class="letter">${escape(m.text)}</pre>
    ${
      blocked
        ? `<p>${
            m.status === "sending"
              ? "Submission pending. Check your mail provider before reconciling this message. Do not resend."
              : "Sending unavailable for this record."
          }</p>`
        : `<p>Check every line. Running this command authorizes this exact message in ${escape(s.mode)} mode.</p>
         ${command(`send ${l.id} --approve ${approval(l, m)}`)}`
    }
  </article>`;
}

function findings(s: State) {
  return s.ideas
    .map(
      (i) => `<article class="panel">
    <div class="row"><span class="kicker">${escape(i.id)} · ${escape(i.buyer)}</span>
      ${badge(i.id === s.chosen ? "Selected" : i.verdict, i.verdict === "test" ? "green" : "gold")}</div>
    <h3>${escape(i.offer)}</h3>
    <p>${escape(i.pain)}</p>
    ${i.evidence
      .map((e) => {
        const item = s.sources[e.source - 1];
        return `<blockquote>“${escape(e.quote)}”<small>${item ? link(item.url, item.title) : "Source unavailable"}</small></blockquote>`;
      })
      .join("")}
    <dl><dt>Alternative</dt><dd>${escape(i.alternative)}
      ${i.competitor && s.rivals[i.competitor - 1] ? link(s.rivals[i.competitor - 1].url, "Evidence") : ""}</dd>
      <dt>Gap</dt><dd>${escape(i.gap)}</dd><dt>Risk</dt><dd>${escape(i.risk)}</dd>
      <dt>Test</dt><dd>${escape(i.test)}</dd></dl>
    ${i.id === s.chosen ? "<p><b>Decision</b> · " + escape(s.decision) + "</p>" : ""}
    ${
      !s.chosen && i.verdict === "test" && /^I[1-9]\d*$/.test(i.id) && s.mode !== "demo"
        ? command(`choose ${i.id} --why "Replace with your rationale"`)
        : ""
    }
  </article>`,
    )
    .join("");
}

const script = `
function reveal(){
  const el=document.getElementById(location.hash.slice(1));
  if(el instanceof HTMLDetailsElement){
    if(el.hidden && filter){filter.value="";filter.dispatchEvent(new Event("input"))}
    el.open=true;el.scrollIntoView({block:"start"})
  }
}
window.addEventListener("hashchange",reveal);
for(const button of document.querySelectorAll(".cmd button")){
  button.addEventListener("click",async()=>{
    const code=button.previousElementSibling;
    try {await navigator.clipboard.writeText(code.textContent);button.textContent="Copied"}
    catch {const r=document.createRange();r.selectNodeContents(code);
      const selection=window.getSelection();selection.removeAllRanges();selection.addRange(r);
      button.textContent="Selected"}
    setTimeout(()=>button.textContent="Copy",1800);
  });
}
const filter=document.querySelector("#filter");
if(filter)filter.addEventListener("input",()=>{
  let count=0;
  for(const lead of document.querySelectorAll(".lead")){
    lead.hidden=!lead.textContent.toLowerCase().includes(filter.value.toLowerCase().trim());
    if(!lead.hidden) count++;
  }
  document.getElementById("empty").hidden=count!==0;
});
reveal();
`;

export function renderDashboard(s: State): string {
  const pending = s.leads.flatMap((l, n) => {
    const m = draft(l);
    return m ? [{ l, n, m }] : [];
  });
  const receipts = s.leads.filter((l) => l.payment);
  const cash = receipts.reduce((sum, l) => sum + l.payment!.amount, 0);
  const unpaid = s.leads.filter((l) => ["invoiced", "accepted"].includes(l.stage) && !l.payment);
  const meta = s.events.at(-1)?.at;
  const suggestion = !s.ideas.length
    ? ["Scout a market", 'scout "purchase order entry"']
    : !s.chosen
      ? ["Review the evidence", ""]
      : !s.leads.length
        ? ["Find prospects", "source"]
        : ["Check for replies", "sync"];
  const simulation = s.mode === "demo";
  const scriptHash = createHash("sha256").update(script).digest("base64");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${scriptHash}'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer"><title>Company Agents · ${escape(s.mode)} · Founder’s desk</title>
<style>${css}</style></head><body>
<header><div class="wrap row">
  <div class="brand"><svg width="29" height="29" viewBox="0 0 30 30" fill="none" aria-hidden="true">
    <path d="M2 24V13L15 5L28 13V24L15 16Z" fill="#8ce0c5"/><path d="M2 12L15 20L28 12M15 20V28" stroke="#143e39" stroke-width="2.5"/>
    </svg>Company Agents</div>
  <nav><a href="#pipeline">Pipeline</a><a href="#brief">Research</a><a href="#journal">Ledger</a></nav>
  ${badge(s.mode + " workspace", simulation ? "gold" : "green")}
</div></header>
<main class="wrap">
  <div class="row hero"><div><span class="kicker">Founder’s desk &nbsp; / &nbsp; ${escape(s.workspace.slice(0, 8))}</span>
    <h1>${s.query ? escape(s.query) : "Start with a problem"}</h1>
    <p>${
      simulation
        ? "DEMO · All messages and receipts are simulated."
        : s.mode === "test"
          ? "TEST · Local mail and test payments only."
          : "LIVE · Private records. Check your workspace before running a command."
    }
    ${meta ? " Last event " + time(meta) + "." : ""}</p></div>
    <a class="button" href="#${pending.length ? "outbox" : "brief"}">${pending.length ? "Review messages · " + pending.length : "Research brief"} ↓</a>
  </div>
  <section class="numbers panel" aria-label="Workspace totals in USD">
    <div><small>${s.mode === "live" ? "Collected" : escape(s.mode) + " receipts"}</small><strong>${money(cash)}</strong>
      <span>${receipts.length} payment record${receipts.length === 1 ? "" : "s"}</span></div>
    <div><small>Awaiting payment</small><strong>${money(unpaid.reduce((a, l) => a + (l.offer?.amount ?? 0), 0))}</strong>
      <span>${unpaid.length} accepted or invoiced</span></div>
    <div><small>Recorded expenses</small><strong>${money(s.expenses)}</strong><span>Manual entries · USD</span></div>
    <div><small>After expenses</small><strong>${money(cash - s.expenses)}</strong><span>Receipts less logged costs</span></div>
  </section>
  ${
    s.review
      ? `<section class="panel memo"><span class="kicker">Manager briefing · ${time(s.review.at)}</span>
    <p>${escape(s.review.summary)}</p>
    ${s.review.decisions.length ? "<h4>Decisions for you</h4><ul>" + s.review.decisions.map((d) => "<li>" + escape(d) + "</li>").join("") + "</ul>" : ""}
    </section>`
      : ""
  }
  <div class="split" id="pipeline"><section class="panel customers">
    <div class="row"><h2>Sales pipeline</h2>${badge(s.leads.length + (s.leads.length === 1 ? " record" : " records"))}</div>
    ${
      s.leads.length
        ? `
      <div class="stats">${[
        ["Signals", "prospect"],
        ["Qualified", "qualified"],
        ["Outreach", "contacted conversation"],
        ["Offers", "proposed accepted invoiced"],
        ["Won", "paid delivered"],
      ]
        .map(
          ([name, stages]) =>
            `<div><strong>${s.leads.filter((l) => stages.split(" ").includes(l.stage)).length}</strong><small>${name}</small></div>`,
        )
        .join("")}</div>
      <input type="search" id="filter" aria-label="Filter customers" placeholder="Search accounts, replies or stages">
      <div class="columns"><span>Account</span><span>Stage</span><span>Next step</span><span class="fee">Pilot</span></div>
      ${s.leads.map((l, n) => customer(l, s, n)).join("")}
      <p id="empty" hidden>No matching customers.</p>
      <small>Open a row for the source, correspondence and deal terms.</small>`
        : `<div class="empty"><h3>Your first pilot</h3>
       <ol><li>Find two independent sources describing one expensive task.</li>
       <li>Review alternatives and decide whether a pilot is worth testing.</li>
       <li>Verify a buyer, review a draft and agree on a measurable outcome.</li></ol>
       <p>Replace the sample keywords with the workflow you want to study.</p></div>`
    }
    </section>
    <aside class="panel"><div class="row"><h2>Review queue</h2>${badge(String(pending.length), pending.length ? "gold" : "green")}</div>
    ${
      pending.length
        ? pending
            .map(
              ({ l, m, n }) =>
                `<a class="item" href="#mail-${n}"><small>${escape(l.id)} · ${m.status === "sending" ? "Check submission" : escape(m.kind)}</small>
       <b>${label(l)} ↘</b><span>${escape(m.subject)}</span></a>`,
            )
            .join("")
        : `<div class="clear"><b>✓ &nbsp; No pending drafts</b><p>Messages awaiting your approval appear here.</p></div>`
    }
    <h4>${simulation ? "Walkthrough" : suggestion[0]}</h4>
    ${
      simulation
        ? "<p>Open a customer record to follow the conversation from first contact through payment.</p>"
        : suggestion[1]
          ? command(suggestion[1])
          : '<a href="#brief">Compare opportunities ↓</a>'
    }
    <div class="counts"><span>Suppressed contacts</span><b>${s.suppression.length}</b>
      <span>Model calls logged</span><b>${Object.values(s.calls).reduce((a, b) => a + b, 0)}</b></div>
    </aside></div>
  ${
    pending.length
      ? `<section id="outbox"><h2>Message review</h2>
    <p>These are drafts and pending submissions. Copying a command does not send a message.</p>
    <div class="cards">${pending.map(({ l, m, n }) => message(l, m, s, n)).join("")}</div></section>`
      : ""
  }
  <section id="brief"><div class="row"><h2>Research brief</h2>
    <span class="kicker">${s.sources.length} problem sources · ${s.rivals.length} alternatives</span></div>
    <div class="cards">${findings(s) || "<p>Scout a market to compare evidence, alternatives and pilot offers.</p>"}</div>
    ${[s.sources, s.rivals]
      .map((items, n) =>
        items.length
          ? `<details class="panel"><summary>${n ? "Competitor evidence" : "Problem evidence"} · ${items.length}</summary>${items.map(source).join("")}</details>`
          : "",
      )
      .join("")}
  </section>
  <section id="journal" class="split"><div class="panel"><h2>Activity log</h2>
    <div class="scroll">${
      [...s.events]
        .reverse()
        .map((e) => `<div class="event"><small>${time(e.at)}</small>${escape(e.what)}</div>`)
        .join("") || "<p>No activity yet.</p>"
    }</div>
    </div><div class="panel"><h2>Payment ledger</h2>
    ${
      receipts
        .map(
          (
            l,
          ) => `<div class="source"><div class="row"><b>${label(l)}</b><b>${money(l.payment!.amount)}</b></div>
      <small>${l.payment!.verified === "operator" ? "Operator recorded" : "Stripe checkout"} · ${time(l.payment!.at)}</small>
      <code>${escape(l.payment!.ref)}</code></div>`,
        )
        .join("") || "<p>Confirmed payments appear here.</p>"
    }</div></section>
  <footer><div><b>Private snapshot</b><p>Keep this file with your workspace. Open links only after verifying their destinations.</p></div>
    ${simulation ? badge("Demo data", "gold") : command("dashboard")}</footer>
</main><script>${script}</script></body></html>`;
}

const css = `
:root{--ink:#132f2e;--muted:#546a66;--jade:#006c57;--edge:#dbe3de;--paper:#fff;--light:#eff6f2;--teal:#103f39;--mono:ui-monospace,"SFMono-Regular",Consolas,monospace}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:#f4f6f2;color:var(--ink);font:14px/1.56 -apple-system,BlinkMacSystemFont,"Segoe UI",Arial,"Liberation Sans",sans-serif;overflow-wrap:anywhere}
a{color:var(--jade);text-decoration:none;font-weight:600}a:hover,.external{text-decoration:underline;text-underline-offset:3px}
summary,button{cursor:pointer}
button,input{font:inherit}
:focus-visible{outline:3px solid #da9b33;outline-offset:3px}
[id]{scroll-margin-top:16px}
.wrap{width:min(1220px,92%);margin:auto}
.row,footer,.brand,nav{display:flex;align-items:center;gap:14px;justify-content:space-between}
.row,footer{flex-wrap:wrap}
header{background:var(--teal);color:white}
header .wrap{min-height:74px;padding:16px 0}
.brand{letter-spacing:-.7px;font-size:19px;font-weight:650;gap:10px}
nav{gap:28px}nav a{color:#d6ebe4;font-size:13px;font-weight:500}
.tag{display:inline-flex;align-items:center;gap:6px;background:#eef1f2;border-radius:6px;color:#3e5558;font:600 11px/1.35 var(--mono);padding:5px 8px;text-transform:uppercase;letter-spacing:.03em}
.tag:before{content:"";width:6px;height:6px;flex:none;border-radius:50%;background:currentColor;opacity:.76}
.gold{background:#fff0cf;color:#855314}
.green{background:#dff4e8;color:#086746}
.hero{margin:39px 0 25px}
.hero>div{flex:1 1 550px}
.kicker,.columns,.numbers small,h4{color:var(--muted);font:600 11px/1.4 var(--mono);letter-spacing:.075em;text-transform:uppercase}
h1,h2,h3,h4,p{margin:0}
h1{margin:5px 0 8px;font:normal clamp(37px,4vw,55px)/1.08 Georgia,"Liberation Serif",serif;letter-spacing:-.038em}
h1:first-letter{text-transform:uppercase}
h2{font-weight:600;letter-spacing:-.65px;font-size:22px;line-height:1.3}
h3{font:normal 25px/1.14 Georgia,"Liberation Serif",serif;letter-spacing:-.035em;margin:11px 0}
h4{margin:18px 0 9px}
p{color:var(--muted);margin:7px 0}
.button{display:inline-block;color:white;background:var(--jade);padding:12px 17px;border-radius:8px;box-shadow:0 3px 5px #04392e0b}
small{font-size:12px;display:block;color:var(--muted);font-weight:400}
.panel{padding:24px;border:1px solid var(--edge);border-radius:15px;background:var(--paper);box-shadow:0 2px 3px #18302804}
.numbers{padding:0;overflow:hidden;display:grid;grid-template-columns:repeat(4,1fr);font-variant-numeric:tabular-nums}
.numbers div{padding:24px;border-left:1px solid var(--edge)}
.numbers div:first-child{color:white;border:0;background:repeating-radial-gradient(circle at 110% 130%,#ffffff00 0 9px,#ffffff0d 10px 11px),var(--teal)}
.numbers div:first-child small,.numbers div:first-child span{color:#a4e5cf}
.numbers strong{display:block;font-size:clamp(25px,2.4vw,35px);font-weight:560;letter-spacing:-.04em;margin:7px 0 4px;line-height:1.35}
.numbers span{font-size:12px;color:var(--muted)}
.split,.cards{display:grid;gap:20px;align-items:start}
.split{grid-template-columns:2fr 1fr;margin-top:22px}
.memo{margin-top:20px;border-left:4px solid var(--jade)}
.memo p{font-size:16px;color:var(--ink)}
.memo ul{margin:0;padding-left:20px}
.stats{display:flex;gap:10px;margin:17px 0}
.stats>div{border-left:3px solid #aac9bc;padding-left:11px;flex:1}
.stats>div:nth-child(4){border-color:#e3ad49}
.stats>div:last-child{border-color:var(--jade)}
.stats strong{font-size:20px;font-weight:560}
input{border:1px solid var(--edge);background:#fafbf9;border-radius:7px;padding:10px 13px;color:var(--ink);width:100%;margin:3px 0 12px}
.lead>summary,.columns{display:grid;grid-template-columns:minmax(0,1.65fr) minmax(112px,1fr) minmax(85px,1fr) minmax(72px,.7fr) 10px;gap:9px;align-items:center}
.columns{font-size:10px;padding:6px 0}
summary{list-style:none;font-weight:600}
summary::-webkit-details-marker{display:none}
summary:after{content:"+";float:right;font-weight:500;color:var(--jade)}
details[open]>summary:after{content:"−"}
summary:hover{color:var(--jade)}
.lead>summary{border-top:1px solid var(--edge);padding:14px 0;font-weight:400}
.lead .tag{justify-self:start;font-size:10px}
.action{color:var(--muted);font-size:13px}
.fee{text-align:right;font-variant-numeric:tabular-nums}
.detail{background:#f5f8f5;border-radius:8px;padding:12px 16px;margin-bottom:12px}
.detail details{margin:13px 0}
.customers>small{margin-top:14px}
.item{display:block;border-bottom:1px solid var(--edge);padding:14px 0}
.item b,.item span{display:block}
.item span{font-weight:400;color:var(--muted);font-size:13px}
.clear{margin-top:18px;padding:16px;background:var(--light);color:var(--jade);border-radius:9px}
.clear p{font-size:13px;margin:4px 0 0}
.counts{display:grid;grid-template-columns:1fr auto;margin-top:20px;border-top:1px solid var(--edge);padding-top:15px;color:var(--muted);gap:5px;font-size:13px}
code,pre{font:12px/1.65 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere}
pre{border-left:2px solid #cbdad6;padding-left:15px;direction:ltr;unicode-bidi:plaintext}
.letter{background:#f5f7f6;border:1px solid var(--edge);border-radius:9px;padding:16px;font-size:13px}
.cmd{display:flex;align-items:center;gap:10px;justify-content:space-between;background:#163d39;color:#f1f7f2;border-radius:8px;padding:12px}
button{border:none;background:#d3efe3;color:#11463e;border-radius:5px;padding:5px 9px;font-size:12px;flex:none}
.empty{background:var(--light);border-radius:9px;padding:19px;margin-top:20px}
ol{padding-left:19px}li{margin:6px 0}
#brief,#outbox{margin-top:34px}
.cards{margin:15px 0;grid-template-columns:repeat(auto-fit,minmax(min(410px,100%),1fr))}
.cards .kicker{max-width:75%}
.cards>p{margin:0}
dl{display:grid;grid-template-columns:85px 1fr;gap:8px 10px}
dt{color:var(--muted)}dd{margin:0}
blockquote{border-left:3px solid #b2d6c2;padding:8px 15px;margin:15px 0;background:#f6faf7}
blockquote small,.source small{margin:5px 0}
details.panel{margin:10px 0;padding:17px 23px}
.source,.event{border-top:1px solid var(--edge);padding:13px 0}
.source{margin-top:10px}
.detail>.source{margin-top:0;border-top:none}
.scroll{max-height:420px;overflow:auto;margin-top:15px}
.event{display:grid;grid-template-columns:minmax(130px,30%) 1fr;gap:12px}
footer{padding:20px 0 40px;font-size:12px;color:var(--muted)}
footer p{margin:0}
@media(max-width:950px){
 .split{grid-template-columns:1fr}
 .numbers div{padding:17px}
 .hero{margin-top:25px}
 .panel:not(.numbers){padding:18px}
 .hero>div{flex-basis:420px}
}
@media(max-width:720px){
 nav{order:3;width:100%;justify-content:flex-start}
 header .wrap{gap:10px}
 .brand{font-size:16px;gap:6px}
 .tag{font-size:10px}
 .numbers{grid-template-columns:repeat(2,1fr)}
 .numbers div{padding:16px 13px}
 .numbers div:nth-child(3){border-left:none}
 .numbers div:nth-child(n+3){border-top:1px solid var(--edge)}
 .numbers small,.kicker{font-size:10px}
 .numbers strong{font-size:23px}
 .stats{gap:5px}
 .stats>div{padding-left:5px}
 .stats small{font-size:10px}
 .columns{display:none}
 .lead>summary{grid-template-columns:1fr auto 10px}
 .lead>summary:after{grid-column:3;grid-row:1}
 .lead .action{grid-column:1}
 .event{display:block}
 .event small{margin-bottom:4px}
 .hero p,.hero .button{font-size:13px}
 .cards{gap:12px}
}
@media print{
 body{background:white}
 header,.button,.cmd,input,nav,footer,.columns{display:none}
 .panel{box-shadow:none;break-inside:avoid}
 .split,.cards{display:block}
 .scroll{max-height:none}
 *{print-color-adjust:exact}
}
`;
