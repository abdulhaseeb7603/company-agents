import inquirer from "inquirer";
import { PaperclipClient } from "../paperclip/client.js";
import { loadRuntime } from "./init.js";

export async function removeCommand(slug: string): Promise<void> {
  const { state } = await loadRuntime();
  if (!Object.hasOwn(state.agentMap, slug)) throw new Error("Unknown agent");
  const { confirmed } = await inquirer.prompt([{
    type: "confirm", name: "confirmed", message: "Pause " + slug + " and its scheduled review?", default: false,
  }]);
  if (!confirmed) return;
  const client = new PaperclipClient("http://127.0.0.1:3100", "");
  if (state.routines[slug]) await client.pauseRoutine(state.routines[slug]);
  await client.pauseAgent(state.agentMap[slug]);
  console.log("Paused", slug, "and retained its workspace. Resume from the Paperclip dashboard.");
}
