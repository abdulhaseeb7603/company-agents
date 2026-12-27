import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { PaperclipClient } from "./client.js";

const origin = "http://127.0.0.1:3100";
const identity = z.object({
  email: z.string().email(),
  password: z.string().min(12).max(128),
});

export async function createOwner(dir: string) {
  const owner = {
    email: "owner-" + randomBytes(6).toString("hex") + "@example.invalid",
    password: randomBytes(32).toString("base64url"),
  };
  await writeFile(join(dir, "owner.json"), JSON.stringify(owner, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
}

// Only the host operator uses this private Paperclip account. The worker API
// uses short-lived agent credentials and never sees the owner's password.
export async function ownerClient(directory = ".company-agents", setup = false) {
  const owner = identity.parse(JSON.parse(await readFile(join(directory, "owner.json"), "utf8")));
  const health = await new PaperclipClient(origin, "").healthCheck();
  if (health.deploymentMode !== "authenticated" || health.deploymentExposure !== "private")
    throw Error("Expected private, authenticated Paperclip on 127.0.0.1:3100.");
  const initializing = health.bootstrapStatus === "bootstrap_pending";
  if (initializing && !setup) throw Error("Complete initial owner setup with init before continuing.");
  const auth = async (action: "sign-in" | "sign-up") => {
    const response = await fetch(origin + "/api/auth/" + action + "/email", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify(action === "sign-up" ? { ...owner, name: "Company owner" } : owner),
      signal: AbortSignal.timeout(20000),
      redirect: "error",
    });
    const cookies = response.headers
      .getSetCookie()
      .map((s) => s.split(";")[0])
      .join("; ");
    await response.body?.cancel();
    return { ok: response.ok, status: response.status, cookies };
  };
  let login = await auth(initializing ? "sign-up" : "sign-in");
  // A previous interrupted setup can have a registered account but no first admin.
  if (initializing && (!login.cookies || !login.ok)) login = await auth("sign-in");
  if (!login.ok || !login.cookies)
    throw Error(
      "Owner login failed (" + login.status + "). Check the private owner.json for this project.",
    );
  const client = new PaperclipClient(origin, "", login.cookies);
  if (initializing) await client.claimFirstAdmin();
  return client;
}
