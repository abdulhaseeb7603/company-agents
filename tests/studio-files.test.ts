import { existsSync } from "node:fs";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stageFolder, stageNotes, changesFor, applyChanges } from "../src/studio-files.js";

// Exercise recovery after two commits without relying on platform file permission behavior.
vi.mock("node:fs/promises", async (load) => {
  const fs = await load<typeof import("node:fs/promises")>();
  return {
    ...fs,
    link: async (from: string, to: string) => {
      if (to.endsWith("fail-on-commit.md")) throw new Error("fixture link error");
      if (to.endsWith("no-links.md")) throw Object.assign(new Error("fixture exFAT"), { code: "ENOTSUP" });
      return fs.link(from, to);
    },
  };
});

let dir: string, root: string, work: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "studio-files-"));
  root = join(dir, "My project");
  work = join(dir, "runs", "first", "work");
  await mkdir(root);
});
afterEach(async () => rm(dir, { recursive: true, force: true }));
async function put(dir: string, path: string, s: string | Buffer) {
  const dest = join(dir, path);
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, s);
}
const get = (base: string, path: string) => readFile(join(base, path), "utf8");
const stage = () => stageFolder(root, work);
const review = () => changesFor(work);

it("stages private copies and applies exactly the approved text, keeping a local backup", async () => {
  await put(root, "src/app.ts", "old\nsecond\nend\n");
  await put(root, "other.py", "not changed");
  await stage();
  expect(await review()).toEqual([]);
  await put(work, "src/app.ts", "new\nsecond\nend\n");
  await put(work, "one/two/日本語.md", "A new page\n");
  await put(work, "empty.txt", "");
  const changes = await review();
  expect(changes).toHaveLength(3);
  expect(changes.find((c) => c.path === "src/app.ts")).toMatchObject({
    kind: "modified",
    preview: expect.stringContaining("-old\n+new"),
  });
  expect(changes.find((c) => c.path === "one/two/日本語.md")).toMatchObject({ kind: "added", before: null });
  expect(await get(root, "src/app.ts")).toBe("old\nsecond\nend\n");
  expect(existsSync(join(root, "one"))).toBe(false);
  await put(root, "other.py", "human edit");
  await applyChanges(root, work, changes);
  expect(await get(root, "empty.txt")).toBe("");
  expect(await get(root, "one/two/日本語.md")).toBe("A new page\n");
  expect(await get(root, "src/app.ts")).toBe("new\nsecond\nend\n");
  expect(await get(root, "other.py")).toBe("human edit");
  const backup = (await readdir(work + ".studio")).find((s) => s.startsWith("backup-"));
  expect(await get(work + ".studio", backup + "/src/app.ts")).toBe("old\nsecond\nend\n");
  await expect(applyChanges(root, work, changes)).rejects.toThrow(/conflict/);
});
it("skips sensitive and auto-loaded settings, generated output, binary and oversized files", async () => {
  for (const path of [
    ".ENV.local",
    "private.pem",
    "config/credentials.json",
    "id_ed25519",
    "lib/.npmrc",
    ".company-agents/model-key",
    ".aws/config",
    ".git/config",
    ".claude/settings.json",
    ".codex/config.toml",
    ".mcp.json",
    "AGENTS.md",
    "CLAUDE.md",
    "dist/package.js",
    "node_modules/@pkg/thing",
    "nested/.venv/file",
    "auth.json",
    "sample.db",
    "data/service-account.json",
    "tokens.json",
    "build/a",
    "my.project.env",
    "secrets.yml",
  ])
    await put(root, path, "sensitive");
  await put(root, "video.mkv", Buffer.alloc(2 * 1024 * 1024 + 1));
  await put(root, "small.bin", Buffer.from([97, 0, 98]));
  await put(root, "non-utf8", Buffer.from([255, 255]));
  await put(root, "nonstandard.txt", "-----BEGIN " + "RSA PRIVATE KEY-----\nprivate data");
  await put(root, "unusual.json", JSON.stringify({ internal: "sk-" + "x".repeat(40) }));
  await put(root, "keep.txt", "Keep this");
  await stage();
  expect(await readdir(work)).toEqual(["keep.txt"]);
  expect(await stageNotes(work)).toMatch(/1 text file staged.*excluded.*2 binary.*1 oversized/);
  expect(await review()).toEqual([]);
});
it("detects source conflicts before writing any part of a multiple-file edit", async () => {
  await put(root, "existing.txt", "keep");
  await stage();
  await put(work, "existing.txt", "change");
  await put(work, "added.txt", "addition");
  const expected = await review();
  await put(root, "existing.txt", "newer data");
  await expect(applyChanges(root, work, expected)).rejects.toThrow(/conflict/);
  expect(await get(root, "existing.txt")).toBe("newer data");
  expect(await readdir(root)).toEqual(["existing.txt"]);
});
it("does not overwrite a new file created during review", async () => {
  await stage();
  await put(work, "created.md", "from agent");
  const expected = await review();
  await put(root, "created.md", "from user");
  await expect(applyChanges(root, work, expected)).rejects.toThrow(/conflict/);
  expect(await get(root, "created.md")).toBe("from user");
});
it("refuses staged content changes hidden beyond the preview", async () => {
  await stage();
  await put(work, "long.txt", "a".repeat(12000) + "first");
  const before = await review();
  expect(before[0].preview.length).toBeLessThanOrEqual(4000);
  expect(before[0].preview).toContain("Partial preview");
  await put(work, "long.txt", "a".repeat(12000) + "second");
  const after = await review();
  expect(before[0].preview).toBe(after[0].preview);
  expect(before[0].after).not.toBe(after[0].after);
  await expect(applyChanges(root, work, before)).rejects.toThrow(/review/);
  expect(existsSync(join(root, "long.txt"))).toBe(false);
});
it("rejects omitted, forged, or cross-project approvals", async () => {
  await stage();
  await put(work, "a", "new");
  const expected = await review();
  await expect(applyChanges(root, work, [])).rejects.toThrow(/review/);
  await expect(applyChanges(root, work, [{ ...expected[0], path: "../../escape" }])).rejects.toThrow(
    /review/,
  );
  await expect(applyChanges(root, work, [{ ...expected[0], preview: "safe" }])).rejects.toThrow(/review/);
  await expect(applyChanges(dir, work, expected)).rejects.toThrow(/replaced/);
  expect(await readdir(root)).toEqual([]);
  expect(existsSync(join(dir, "escape"))).toBe(false);
});
it("presents a deletion for review but refuses an entire patch containing one", async () => {
  await put(root, "a", "keep");
  await stage();
  await rm(join(work, "a"));
  await put(work, "b", "new");
  const edits = await review();
  expect(edits.find((e) => e.path === "a")).toMatchObject({
    kind: "deleted",
    after: null,
    preview: expect.stringContaining("-keep"),
  });
  await expect(applyChanges(root, work, edits)).rejects.toThrow(/delete/);
  expect(await get(root, "a")).toBe("keep");
  expect(await readdir(root)).toEqual(["a"]);
});
it("rejects redirected project folders and replaced staging directories", async () => {
  await stage();
  await put(work, "a", "new");
  const expected = await review();
  await rename(root, root + "-old");
  await mkdir(root);
  await expect(applyChanges(root, work, expected)).rejects.toThrow(/replaced/);
  await rename(work, work + "-old");
  await mkdir(work);
  await expect(review()).rejects.toThrow(/replaced/);
});
it("never places a workspace inside the project and never reuses a previous run", async () => {
  await expect(stageFolder(root, join(root, "nested", "work"))).rejects.toThrow(/outside/);
  expect(await readdir(root)).toEqual([]);
  await stage();
  await put(work, "a", "keep");
  await expect(stage()).rejects.toThrow();
  expect(await get(work, "a")).toBe("keep");
});
it("limits changed files and refuses protected path additions or new binaries", async () => {
  await stage();
  await put(work, ".env", "private");
  await expect(review()).rejects.toThrow(/excluded/);
  await rm(join(work, ".env"));
  await put(work, "xyz", Buffer.alloc(5));
  await expect(review()).rejects.toThrow(/binary/);
  await put(work, "xyz", Buffer.alloc(2 * 1024 * 1024 + 1));
  await expect(review()).rejects.toThrow(/oversized/);
  await rm(join(work, "xyz"));
  for (let i = 0; i < 81; i++) await put(work, String(i), "a");
  await expect(review()).rejects.toThrow(/80 changes/);
});
it("ignores new build output", async () => {
  await stage();
  await put(work, "node_modules/lodash/x.js", "generated");
  await put(work, "dist/file.tmp", "generated");
  expect(await review()).toEqual([]);
});
it("serializes concurrent jobs touching the same original", async () => {
  await put(root, "a", "base");
  const other = join(dir, "runs", "second", "work");
  await Promise.all([stage(), stageFolder(root, other)]);
  await put(work, "a", "first");
  await put(other, "a", "second");
  const expected = await Promise.all([review(), changesFor(other)]);
  const results = await Promise.allSettled([
    applyChanges(root, work, expected[0]),
    applyChanges(root, other, expected[1]),
  ]);
  expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
  expect(await get(root, "a")).toBe("first");
});
const unix = it.skipIf(process.platform === "win32");
unix("skips project links, including hard links, and refuses either kind in staging", async () => {
  await put(dir, "secret", "outside");
  await link(join(dir, "secret"), join(root, "hard"));
  await symlink(dir, join(root, "soft"), "dir");
  await stage();
  expect(await readdir(work)).toEqual([]);
  expect(await stageNotes(work)).toContain("2 links");
  await link(join(dir, "secret"), join(work, "hard"));
  await expect(review()).rejects.toThrow(/links/);
  await rm(join(work, "hard"));
  await symlink(dir, join(work, "soft"), "dir");
  await expect(review()).rejects.toThrow(/links/);
});
unix("refuses a symlink at an uncreated ancestor after review", async () => {
  await stage();
  await put(work, "sub/nested/a", "new");
  const expected = await review();
  await symlink(dir, join(root, "sub"), "dir");
  await expect(applyChanges(root, work, expected)).rejects.toThrow(/link/);
  expect(existsSync(join(dir, "nested"))).toBe(false);
});
unix("refuses unexpected aliases and control names in a change", async () => {
  await stage();
  for (const path of ["evil\\thing", "a:stream", "CON", "misleading\u202Ename", "name."]) {
    await put(work, path, "new");
    await expect(review()).rejects.toThrow(/excluded/);
    await rm(join(work, path));
  }
});
unix("rejects a workspace symlink and preserves executable bits on approved updates", async () => {
  await put(root, "custom.sh", "before");
  const { chmod } = await import("node:fs/promises");
  await chmod(join(root, "custom.sh"), 0o750);
  await stage();
  await put(work, "custom.sh", "after");
  const changes = await review();
  await applyChanges(root, work, changes);
  expect((await stat(join(root, "custom.sh"))).mode & 0o777).toBe(0o750);
  await rename(work, work + "-old");
  await symlink(work + "-old", work, "dir");
  await expect(review()).rejects.toThrow(/link/);
});

it("includes regular code with auth-related names and shows a change after a long prefix", async () => {
  const header = "same line\n".repeat(26000);
  await put(root, "src/auth/token.ts", header + "one\n");
  await stage();
  expect(await get(work, "src/auth/token.ts")).toBe(header + "one\n");
  await put(work, "src/auth/token.ts", header + "two\n");
  const [edit] = await review();
  expect(edit.preview).toBe("@@ -26001 +26001 @@\n-one\n+two\n");
});
it("shows trailing newline edits", async () => {
  await put(root, "hello.txt", "same");
  await stage();
  await put(work, "hello.txt", "same\n");
  const [edit] = await review();
  expect(edit.preview).toContain("No newline at end of file");
});

it("rolls back earlier modifications and additions if the final filesystem commit fails", async () => {
  await put(root, "a.txt", "original");
  await stage();
  await put(work, "a.txt", "edit");
  await put(work, "b.txt", "added");
  await put(work, "other/fail-on-commit.md", "trigger");
  const expected = await review();
  await expect(applyChanges(root, work, expected)).rejects.toThrow("fixture link error");
  expect(await readdir(root)).toEqual(["a.txt"]);
  expect(await get(root, "a.txt")).toBe("original");
});
it("honors cancellation while preparing and reviewing", async () => {
  const stop = AbortSignal.abort(new Error("Stop"));
  await expect(stageFolder(root, work, stop)).rejects.toThrow("Stop");
  expect(existsSync(work)).toBe(false);
  await stage();
  await expect(changesFor(work, stop)).rejects.toThrow("Stop");
});

it("creates a proposed file on a volume without hard links", async () => {
  await stage();
  await put(work, "no-links.md", "fallback");
  await applyChanges(root, work, await review());
  expect(await get(root, "no-links.md")).toBe("fallback");
  expect(await readdir(root)).toEqual(["no-links.md"]);
});
