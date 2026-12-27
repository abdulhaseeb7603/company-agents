import { DatabaseSync } from "node:sqlite";
import { chmodSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { Evidence } from "./research.js";
import type { Idea } from "./model.js";

export type Stage =
  | "prospect"
  | "qualified"
  | "contacted"
  | "conversation"
  | "proposed"
  | "accepted"
  | "invoiced"
  | "paid"
  | "delivered"
  | "lost";
export type Offer = { scope: string; success: string; days: number; amount: number; accepted?: string };
export type Message = {
  id: string;
  kind: "intro" | "reply" | "followup" | "proposal" | "invoice";
  subject: string;
  text: string;
  status: "draft" | "sending" | "sent" | "cancelled";
  at: string;
  messageId?: string;
  sender: string;
  inReplyTo?: string;
};
export type Lead = {
  id: string;
  signal: Evidence;
  company?: string;
  email?: string;
  reason?: string;
  stage: Stage;
  messages: Message[];
  replies: { id: string; at: string; text: string; messageId?: string }[];
  invoiceRevision?: number;
  offer?: Offer;
  invoice?: { mode: "manual" | "stripe"; id: string; url: string; live: boolean };
  payment?: { ref: string; at: string; amount: number; verified: "operator" | "stripe" };
  screening?: { fit: string; quote: string; reason: string; ask: string };
  interview?: {
    problem: string;
    cost: string;
    authority: string;
    intent: "declined" | "exploring" | "requested";
    reference: string;
  };
  next?: string;
  delivery?: string;
  stopped?: boolean;
  lost?: string;
  proof?: string;
};
export type State = {
  goal?: string;
  buyerSearch?: string;
  review?: { summary: string; decisions: string[]; at: string };
  query: string;
  sources: Evidence[];
  rivals: Evidence[];
  ideas: Idea[];
  chosen?: string;
  decision?: string;
  leads: Lead[];
  suppression: string[];
  events: { at: string; what: string }[];
  expenses: number;
  calls: Record<string, number>;
  mode: "demo" | "live" | "test";
  workspace: string;
};
export function initial(mode: State["mode"]): State {
  return {
    query: "",
    sources: [],
    rivals: [],
    ideas: [],
    leads: [],
    suppression: [],
    events: [],
    expenses: 0,
    calls: {},
    mode,
    workspace: crypto.randomUUID(),
  };
}

// One transactional snapshot per founder workspace. A revision mismatch stops a stale process
// before it can claim any network side effect. Sent mail is never automatically replayed.
export class Store {
  private db: DatabaseSync;
  private rev: number;
  state: State;
  constructor(
    public dir: string,
    mode: State["mode"],
  ) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const exclude = join(dir, ".gitignore");
    if (!existsSync(exclude)) writeFileSync(exclude, "*\n", { flag: "wx", mode: 0o600 });
    const path = join(dir, "sales.sqlite");
    this.db = new DatabaseSync(path);
    chmodSync(path, 0o600);
    this.db.exec(
      "PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS sales(id INTEGER PRIMARY KEY,rev INTEGER,data TEXT)",
    );
    this.db.prepare("INSERT OR IGNORE INTO sales VALUES (1,0,?)").run(JSON.stringify(initial(mode)));
    const row = this.db.prepare("SELECT rev,data FROM sales WHERE id=1").get()!;
    this.rev = Number(row.rev);
    this.state = JSON.parse(String(row.data));
    if (this.state.mode !== mode) {
      this.close();
      throw Error("Workspace mode mismatch. Keep test, demo and live records separate.");
    }
  }
  save() {
    const result = this.db
      .prepare("UPDATE sales SET rev=rev+1,data=? WHERE id=1 AND rev=?")
      .run(JSON.stringify(this.state), this.rev);
    if (!result.changes)
      throw Error("Workspace changed concurrently. Reload the dashboard before continuing.");
    this.rev++;
  }
  close() {
    this.db.close();
  }
}
