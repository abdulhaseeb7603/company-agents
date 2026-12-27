import { loadRuntime, persist } from "./init.js";
import inquirer from "inquirer";
import {spawnSync} from "node:child_process";
import ora from "ora";
import pc from "picocolors";
import { fatal } from "../utils/log.js";

export async function destroyCommand(): Promise<void> {
  const runtime = await loadRuntime();
  console.log(`\n  ${pc.red(pc.bold("WARNING:"))} This will delete Paperclip data (sales records and profiles remain on disk).\n`);

  const { first } = await inquirer.prompt<{ first: boolean }>([
    {
      type: "confirm",
      name: "first",
      message: "Are you sure you want to destroy everything?",
      default: false,
    },
  ]);

  if (!first) {
    console.log(pc.yellow("\nAborted.\n"));
    return;
  }

  const { second } = await inquirer.prompt<{ second: string }>([
    {
      type: "input",
      name: "second",
      message: 'Type "destroy" to confirm:',
    },
  ]);

  if (second !== "destroy") {
    console.log(pc.yellow("\nAborted.\n"));
    return;
  }

  const spinner = ora("Destroying all services and volumes...").start();
  const result = spawnSync("docker",["compose","--profile","search","down","-v"],{encoding:"utf8",timeout:120000});
  if (result.status !== 0) {
    spinner.fail("Failed to destroy services");
    fatal(result.stderr || "docker compose --profile search down -v failed");
  }
  runtime.state = { agentMap: {}, routines: {}, scheduled: {} };
  await persist(runtime);
  spinner.succeed("Paperclip volume destroyed");
}
