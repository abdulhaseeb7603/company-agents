import { execFileSync } from "node:child_process";
import { loadRuntime } from "./init.js";

export async function logsCommand(slug: string): Promise<void> {
  const { state } = await loadRuntime();
  if (!Object.hasOwn(state.agentMap, slug)) throw new Error("Unknown agent");
  console.log("Latest review for", slug, "• See the agent's Runs tab in Paperclip for complete logs.");
  execFileSync("docker", ["compose", "exec", "-T", "paperclip", "cat", "/paperclip/reports/" + slug + ".txt"], { stdio: "inherit" });
}
