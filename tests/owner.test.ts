import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createOwner, ownerClient } from "../src/paperclip/owner.js";

let dir: string;
const health = (bootstrapStatus = "ready") =>
  Response.json({ deploymentMode: "authenticated", deploymentExposure: "private", bootstrapStatus });
const session = () =>
  Response.json({}, { headers: { "Set-Cookie": "session=fixture; Path=/; HttpOnly" } });
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "operator-"));
  await createOwner(dir);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});
it("uses a private generated identity and a session for first admin bootstrap", async () => {
  const owner = JSON.parse(await readFile(join(dir, "owner.json"), "utf8"));
  expect(owner.password.length).toBeGreaterThan(30);
  if (process.platform !== "win32")
    expect((await stat(join(dir, "owner.json"))).mode & 0o777).toBe(0o600);
  await expect(createOwner(dir)).rejects.toThrow();
  const send = vi
    .fn()
    .mockResolvedValueOnce(health("bootstrap_pending"))
    .mockResolvedValueOnce(session())
    .mockResolvedValueOnce(Response.json({ claimed: true }));
  vi.stubGlobal("fetch", send);
  await ownerClient(dir, true);
  expect(send.mock.calls[1][0]).toContain("/auth/sign-up/email");
  expect(send.mock.calls[2][0]).toContain("/bootstrap/claim");
  expect(send.mock.calls[2][1].headers).toMatchObject({
    Cookie: "session=fixture",
    Origin: "http://127.0.0.1:3100",
  });
});
it("reuses the private user and never claims an initialized board", async () => {
  const send = vi.fn().mockResolvedValueOnce(health()).mockResolvedValueOnce(session());
  vi.stubGlobal("fetch", send);
  await ownerClient(dir, true);
  expect(send.mock.calls[1][0]).toContain("/auth/sign-in/email");
  expect(send).toHaveBeenCalledTimes(2);
});
it("rejects unintended servers before transmitting a password", async () => {
  const send = vi.fn().mockResolvedValueOnce(Response.json({ deploymentMode: "local_trusted" }));
  vi.stubGlobal("fetch", send);
  await expect(ownerClient(dir, true)).rejects.toThrow(/authenticated/);
  expect(send).toHaveBeenCalledTimes(1);
});
it("fails if sign-in does not establish a real session", async () => {
  const send = vi.fn().mockResolvedValueOnce(health()).mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", send);
  await expect(ownerClient(dir, true)).rejects.toThrow(/login/);
  expect(send).toHaveBeenCalledTimes(2);
});
