import { spawnSync } from "node:child_process";
import { selectedEngine } from "./model.js";

export async function readiness() {
  const engine = selectedEngine();
  const env = process.env;
  const checks: string[] = [];
  function report(title: string, ok: boolean, note: string) {
    checks.push((ok ? "[ok] " : "[check] ") + title + (ok ? "" : " — " + note));
  }
  function settings(title: string, keys: string[]) {
    const absent = keys.filter((k) => !env[k]?.trim());
    report(title, absent.length === 0, "set " + absent.join(", "));
  }
  report(
    "Model route: " + engine,
    ["native", "zeroclaw", "ollama"].includes(engine),
    "choose native, zeroclaw or ollama",
  );
  if (engine === "native") {
    report(
      "Rust ZeroClaw v0.9.1",
      spawnSync(env.ZEROCLAW_BIN || "zeroclaw", ["--version"], {
        encoding: "utf8",
        timeout: 5000,
      }).stdout?.includes("0.9.1") ?? false,
      "install v0.9.1 or set ZEROCLAW_BIN",
    );
  }
  if (engine === "zeroclaw") {
    report(
      "Paperclip container",
      spawnSync("docker", ["compose", "exec", "-T", "paperclip", "zeroclaw", "--version"], {
        timeout: 10000,
      }).status === 0,
      "run company-agents init",
    );
  } else {
    const model = env.OLLAMA_MODEL || "qwen3:8b";
    const host = new URL(
      engine === "ollama" && env.OLLAMA_HOST ? env.OLLAMA_HOST : "http://127.0.0.1:11434",
    );
    if (!["localhost", "127.0.0.1", "[::1]"].includes(host.hostname))
      throw Error("Only a local Ollama server is supported.");
    const ok = await fetch(new URL("/api/tags", host), {
      redirect: "error",
      signal: AbortSignal.timeout(4000),
    })
      .then((r) => r.json() as Promise<{ models: { name: string }[] }>)
      .then((r) => r.models.some((m) => m.name === model))
      .catch(() => false);
    report("Local model " + model, ok, "start Ollama and pull the model");
  }
  settings("Draft identity", ["MAIL_FROM", "BUSINESS_NAME", "POSTAL_ADDRESS"]);
  settings("Send credentials", ["SMTP_HOST", "SMTP_USER", "SMTP_PASS"]);
  settings("Inbox credentials", ["IMAP_HOST", "IMAP_USER", "IMAP_PASS"]);
  const pay =
    env.STRIPE_SECRET_KEY && env.STRIPE_SUCCESS_URL
      ? "Stripe settings present, use --manual to bypass"
      : "Manual payments only";
  return checks
    .concat([
      "[info] " + pay,
      "[info] Sending " +
        (env.ALLOW_SEND === "true" ? "requires approval" : "disabled") +
        ". No mailbox or payment connection attempted.",
    ])
    .join("\n");
}
