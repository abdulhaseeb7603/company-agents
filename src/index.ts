#!/usr/bin/env node
import { runOffice } from "./office-export.js";
import { venture } from "./business/cli.js";
import { ZodError } from "zod";
import { Command } from "commander";
import { modelCommand } from "./commands/model.js";
import { initCommand } from "./commands/init.js";
import { statusCommand } from "./commands/status.js";
import { listCommand } from "./commands/list.js";
import { logsCommand } from "./commands/logs.js";
import { addCommand } from "./commands/add.js";
import { removeCommand } from "./commands/remove.js";
import { updateCommand } from "./commands/update.js";
import { destroyCommand } from "./commands/destroy.js";
import { doctorCommand } from "./commands/doctor.js";
import { deployCommand } from "./commands/deploy.js";

const program = new Command();

program
  .name("company-agents")
  .description("Deploy AI agent teams as business employees in Paperclip")
  .version("0.2.0");

program.command("init").description("Setup wizard — create a new Company Agents project").action(initCommand);

program
  .command("model")
  .description("Change the shared model and API key in a stopped company")
  .action(modelCommand);

program
  .command("status")
  .description("Show status of Docker services and Paperclip health")
  .action(statusCommand);

program
  .command("list")
  .argument("<companyId>", "Company ID")
  .description("List agents for a company")
  .action(listCommand);

program
  .command("logs")
  .argument("<agent>", "Agent slug")
  .description("Show recent logs for an agent")
  .action(logsCommand);

program
  .command("add")
  .argument("<companyId>", "Company ID")
  .description("Interactive wizard to add a new agent")
  .action(addCommand);

program
  .command("remove")
  .argument("<slug>", "Agent slug")
  .description("Pause an agent and retain its workspace")
  .action(removeCommand);

program.command("update").description("Rebuild pinned services").action(updateCommand);

program
  .command("destroy")
  .description("Destroy local Paperclip deployment data after confirmation")
  .action(destroyCommand);

program.command("doctor").description("Check system health and prerequisites").action(doctorCommand);

program.command("deploy").description("Show private VPS setup instructions").action(deployCommand);

program
  .command("office")
  .description("Inspect the team and its work in a private 3D office")
  .option("--port <port>", "loopback port (default 3200)")
  .option("--control", "open private founder controls and run the delegation queue on the current board")
  .option("--test", "show the test sales database with the current Paperclip board")
  .option("--snapshot <file>", "write private JSON instead of listening")
  .option("--export <file>", "write a private self-contained HTML replay instead of listening")
  .action(runOffice);

program
  .command("studio")
  .description("Launch a private 3D office for local project folders")
  .argument("[folder]", "existing project folder (defaults to the current directory)", ".")
  .option("--port <port>", "local port", "3210")
  .option("--jobs <count>", "concurrent desks, from 1 to 12", "2")
  .option("--engine <name>", "default runtime for new rooms (codex, claude or deepseek)")
  .action(async (path, options) => (await import("./studio.js")).runStudio(path, options));

venture(program);

try {
  if (process.argv.length <= 2) await initCommand();
  else await program.parseAsync();
} catch (e) {
  const details =
    e instanceof ZodError
      ? e.issues.map((i) => i.path.join(".") + " " + i.message).join(", ")
      : e instanceof Error
        ? e.message
        : "Unknown failure";
  console.error("Error: " + details.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ""));
  process.exitCode = 1;
}
