// Windows portable entry. Project paths are always values, never shell instructions.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { runStudio } from "./app/node_modules/create-company-agents/dist/studio.js";
const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
try {
  const path =
    process.argv[2] ||
    execFileSync(
      powershell,
      [
        "-NoProfile",
        "-STA",
        "-Command",
        [
          "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
          "Add-Type -AssemblyName System.Windows.Forms",
          "$dialog=New-Object System.Windows.Forms.FolderBrowserDialog",
          "$dialog.Description='Smoothway Studio - Choose a project folder'",
          "$dialog.ShowNewFolderButton=$true",
          "if($dialog.ShowDialog() -eq 'OK'){[Console]::WriteLine($dialog.SelectedPath)}",
        ].join(";"),
      ],
      { encoding: "utf8" },
    ).trim();
  if (path) {
    console.log("Keep this window open while using Studio. Press Ctrl+C to stop.");
    await runStudio(path, { port: "3210", jobs: "2", open: process.env.SMOOTHWAY_NO_OPEN !== "1" });
  }
} catch (e) {
  console.error(
    e.code === "EADDRINUSE"
      ? "Another app is using port 3210. Use your existing Studio window or close it first."
      : e.message,
  );
  process.exitCode = 1;
}
