import { execFileSync } from "node:child_process";
import { loadRuntime } from "./init.js";

export async function updateCommand(): Promise<void> {
  await loadRuntime();
  execFileSync("docker", ["compose", "build", "--pull", "paperclip"], { stdio: "inherit" });
  execFileSync("docker", ["compose", "up", "-d", "--wait", "paperclip"], { stdio: "inherit" });
}
