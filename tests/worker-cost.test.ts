import { describe, expect, it, vi } from "vitest";
import { buildConfig } from "../src/generators/agent-workspace.js";
import { ownsTurn, usageAccounting } from "../docker/worker.mjs";

const usage = { model: "qwen3:8b", cost_usd: 0, pricing_available: false };
const config = buildConfig(
  "growth",
  { provider: "ollama", model: usage.model },
  20,
);
const local = {
  details: { format: "gguf" },
  model_info: { "general.architecture": "qwen3" },
};
const unknown = { costStatus: "unpriced" };

describe("Worker inference charges", () => {
  it("estimates zero provider fees only for a matching on-device Ollama model", async () => {
    const show = vi.fn(async () => Response.json(local));
    expect(await usageAccounting(config, "", usage, show)).toEqual({
      costStatus: "estimated",
      billingType: "fixed",
    });
    expect(show).toHaveBeenCalledWith(
      "http://127.0.0.1:11434/api/show",
      expect.objectContaining({
        body: JSON.stringify({ model: usage.model }),
        redirect: "error",
      }),
    );
  });

  it("keeps unknown provider charges and does not send credentials or remote names to Ollama", async () => {
    const show = vi.fn();
    const remote = buildConfig(
      "growth",
      { provider: "openrouter", model: usage.model },
      20,
    );
    expect(await usageAccounting(remote, "", usage, show)).toEqual(unknown);
    expect(await usageAccounting(config, "example", usage, show)).toEqual(
      unknown,
    );
    expect(
      await usageAccounting(config, "", { ...usage, cost_usd: 1 }, show),
    ).toEqual(unknown);
    expect(
      await usageAccounting(config, "", { ...usage, model: "different" }, show),
    ).toEqual(unknown);
    expect(
      await usageAccounting(
        config.replace("127.0.0.1", "other"),
        "",
        usage,
        show,
      ),
    ).toEqual(unknown);
    expect(
      await usageAccounting(
        config.replace("qwen3:8b", "qwen3:cloud"),
        "",
        { ...usage, model: "qwen3:cloud" },
        show,
      ),
    ).toEqual(unknown);
    expect(
      await usageAccounting(
        remote,
        "",
        { ...usage, pricing_available: true, cost_usd: 3 },
        show,
      ),
    ).toEqual({ costStatus: "estimated" });
    expect(show).not.toHaveBeenCalled();
  });

  it("preserves unpriced status for proxied, incomplete or failed local lookups", async () => {
    for (const info of [
      {},
      { ...local, remote_model: "external" },
      { ...local, remote_host: "remote" },
      { ...local, error: "unknown" },
    ]) {
      expect(
        await usageAccounting(config, "", usage, async () =>
          Response.json(info),
        ),
      ).toEqual(unknown);
    }
    expect(
      await usageAccounting(config, "", usage, async () => {
        throw Error("offline");
      }),
    ).toEqual(unknown);
    expect(
      await usageAccounting(
        config,
        "",
        usage,
        async () => new Response(null, { status: 500 }),
      ),
    ).toEqual(unknown);
  });
});

import { accountProcess } from "../docker/process-adapter.mjs";
describe("Local process receipt", () => {
  const ctx = {
    runId: "r1",
    config: { command: "node", args: ["/opt/company/worker.mjs", "growth"] },
  };
  const receipt = {
    exitCode: 0,
    resultJson: { stdout: "company-worker:accounted r1\n" },
  };
  it("reports only the additional local overhead after successful accounting", () => {
    for (const state of ["accounted", "idle"]) {
      const result = accountProcess(ctx, {
        exitCode: 0,
        resultJson: { stdout: "company-worker:" + state + " r1\n" },
      });
      expect(result).toMatchObject({
        costUsd: 0,
        provider: "local-process",
        billingType: "fixed",
      });
    }
  });
  it("never overrides missing, mismatched, failed, previously priced or unrelated runs", () => {
    for (const patch of [
      { resultJson: {} },
      { resultJson: { stdout: "company-worker:accounted r2" } },
      { exitCode: 1 },
      { timedOut: true },
      { signal: "SIGTERM" },
      { costUsd: 2 },
      { costStatus: "unpriced" },
      { usage: { inputTokens: 1 } },
    ]) {
      const result = { ...receipt, ...patch };
      expect(accountProcess(ctx, result)).toBe(result);
    }
    expect(
      accountProcess(
        { ...ctx, config: { ...ctx.config, args: ["./other"] } },
        receipt,
      ),
    ).toBe(receipt);
  });
});

it("rejects late worker updates after cancellation, completion, transfer or checkout replacement", () => {
  const issue = { id: "t", companyId: "org", projectId: "p", assigneeAgentId: "a" };
  const current = { ...issue, status: "in_progress", checkoutRunId: "r", executionRunId: "r" };
  expect(ownsTurn(issue, current, "a", "r")).toBe(true);
  for (const patch of [
    { status: "cancelled" }, { status: "done" }, { status: "blocked" }, { id: "other" },
    { assigneeAgentId: "b" }, { projectId: "other" }, { companyId: "other" },
    { checkoutRunId: "other" }, { executionRunId: "other" },
  ]) expect(ownsTurn(issue, { ...current, ...patch }, "a", "r")).toBe(false);
});
