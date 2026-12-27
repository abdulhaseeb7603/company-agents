export async function deployCommand(): Promise<void> {
  console.log([
    "Run init directly in a private project directory on your Linux VPS.",
    "Leave the dashboard bound to loopback. Never publish a local-trusted dashboard.",
    "From your workstation open an SSH tunnel, replacing user and host as appropriate.",
    "ssh -N -L 3100:127.0.0.1:3100 user@host",
    "Then open http://127.0.0.1:3100. No files or credentials were copied.",
  ].join("\n"));
}
