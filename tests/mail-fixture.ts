import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { vi } from "vitest";

export const hasOpenSSL = spawnSync("openssl", ["version"]).status === 0;

function certificate() {
  const dir = mkdtempSync(join(tmpdir(), "company-mail-"));
  const certPath = join(dir, "cert.pem"),
    keyPath = join(dir, "key.pem");
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=IP:127.0.0.1,DNS:localhost",
        "-keyout",
        keyPath,
        "-out",
        certPath,
      ],
      { stdio: "ignore" },
    );
    return { cert: readFileSync(certPath), key: readFileSync(keyPath) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The real SMTP and IMAP clients talk to ephemeral TLS servers. The private
// certificate is never persisted and only trusted by the two test sockets.
export async function mailbox() {
  const credentials = certificate();
  const lines: string[] = [],
    submitted: string[] = [],
    commands: string[] = [];
  const inbox: { raw: string; size?: number }[] = [];
  const sockets = new Set<tls.TLSSocket>();
  async function listen(hello: string, open: () => (line: string) => string) {
    const server = tls.createServer(credentials, (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      const reply = open();
      socket.write(hello + "\r\n");
      let buffer = "";
      socket.on("data", (data) => {
        buffer += data.toString();
        const parts = buffer.split("\r\n");
        buffer = parts.pop()!;
        for (const line of parts) {
          const response = reply(line);
          if (response) socket.write(response + "\r\n");
        }
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No mail test port");
    return { port: address.port, server };
  }

  const smtp = await listen("220 localhost ESMTP", () => {
    let writing = false;
    const body: string[] = [];
    return (line) => {
      lines.push(line);
      if (writing) {
        if (line !== ".") {
          body.push(line);
          return "";
        }
        submitted.push(body.join("\r\n"));
        writing = false;
        return "250 Accepted";
      }
      if (line.startsWith("EHLO")) return "250-localhost\r\n250 AUTH PLAIN";
      if (line.startsWith("AUTH PLAIN")) return "235 Authenticated";
      if (line === "DATA") {
        writing = true;
        return "354 Go ahead";
      }
      if (line === "QUIT") return "221 Bye";
      return "250 OK";
    };
  });
  const imap = await listen("* OK IMAP ready", () => (line) => {
    commands.push(line);
    const [tag, command, range] = line.split(" ");
    let data = "";
    if (command === "CAPABILITY") data = "* CAPABILITY IMAP4rev1\r\n";
    if (command === "LIST") data = '* LIST () "/" "INBOX"\r\n';
    if (command === "EXAMINE") data = `* ${inbox.length} EXISTS\r\n* OK [UIDVALIDITY 71] valid\r\n`;
    if (command === "FETCH") {
      const [first, last] = range.split(":").map(Number);
      for (let n = first; n <= (last ?? first); n++) {
        const { raw, size = Buffer.byteLength(raw) } = inbox[n - 1];
        data +=
          `* ${n} FETCH (UID ${n + 90} INTERNALDATE "21-Dec-2026 10:00:00 +0000"` +
          ` RFC822.SIZE ${size} BODY[]<0> {${Buffer.byteLength(raw)}}\r\n${raw})\r\n`;
      }
    }
    return data + tag + " OK completed";
  });

  const connect = tls.connect;
  const spy = vi.spyOn(tls, "connect").mockImplementation(((
    options: tls.ConnectionOptions,
    callback: () => void,
  ) => {
    const port = options.port === 465 ? smtp.port : options.port === 993 ? imap.port : null;
    if (options.host !== "127.0.0.1" || !port) throw new Error("Unexpected test host");
    return connect({ ...options, ca: credentials.cert, port }, callback);
  }) as typeof tls.connect);
  vi.stubEnv("MAIL_FROM", "sender@example.test");
  vi.stubEnv("IMAP_LIMIT", "100");
  vi.stubEnv("IMAP_FOLDER", "INBOX");
  for (const protocol of ["SMTP", "IMAP"]) {
    vi.stubEnv(`${protocol}_HOST`, "127.0.0.1");
    vi.stubEnv(`${protocol}_USER`, "sender");
    vi.stubEnv(`${protocol}_PASS`, "local-only");
    vi.stubEnv(`${protocol}_PORT`, protocol === "SMTP" ? "465" : "993");
  }
  return {
    lines,
    submitted,
    inbox,
    commands,
    close() {
      spy.mockRestore();
      for (const socket of sockets) socket.destroy();
      smtp.server.close();
      imap.server.close();
    },
  };
}
