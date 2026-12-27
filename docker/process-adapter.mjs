// Installed alongside the pinned upstream process adapter in this image.
// The actual model charges go to Paperclip's cost API inside worker.mjs.
// A second, unrelated process-overhead receipt otherwise arrives as unpriced
// after each heartbeat, freezing even a correctly priced local agent.
export function accountProcess(ctx, result) {
  const { command, args } = ctx.config;
  if (
    command !== "node" ||
    !Array.isArray(args) ||
    args[0] !== "/opt/company/worker.mjs" ||
    !ctx.runId ||
    result.exitCode !== 0 ||
    result.signal ||
    result.timedOut ||
    result.errorMessage ||
    result.costUsd != null ||
    result.costUsdExact != null ||
    result.costStatus ||
    result.usage
  )
    return result;

  const lines = result.resultJson?.stdout?.trim().split("\n") ?? [];
  const receipt = lines.at(-1);
  if (
    receipt !== "company-worker:accounted " + ctx.runId &&
    receipt !== "company-worker:idle " + ctx.runId
  )
    return result;
  // No additional billable service for spawning the local Node process.
  // An unpriced *model* event will still pause the agent under its budget.
  return {
    ...result,
    costUsd: 0,
    costStatus: "reported",
    billingType: "fixed",
    provider: "local-process",
    model: "worker-overhead",
  };
}

export async function execute(ctx) {
  const upstream = await import("./execute-upstream.js");
  return accountProcess(ctx, await upstream.execute(ctx));
}
