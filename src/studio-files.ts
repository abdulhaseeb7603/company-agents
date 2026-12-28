// The provider only receives work/. The server owns its sibling review manifest.
// Never apply agent-supplied paths or a reply that merely describes an edit.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  opendir,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isUtf8 } from "node:buffer";

export type Change = {
  path: string;
  kind: "added" | "modified" | "deleted";
  preview: string;
  before: string | null;
  after: string | null;
};

const MiB = 1024 * 1024;
const maxFile = 2 * MiB,
  maxBytes = 64 * MiB,
  maxFiles = 6000,
  maxChanges = 80;
const outputs = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "vendor",
  "dist",
  "build",
  "target",
  "coverage",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".turbo",
  ".cache",
  ".gradle",
  ".nuxt",
  ".svelte-kit",
  ".yarn",
  ".pnpm-store",
  ".pytest_cache",
  ".tox",
]);
const sensitive = new Set([
  ".company-agents",
  ".company-demo",
  ".smoothway",
  ".ssh",
  ".aws",
  ".azure",
  ".kube",
  ".local",
  ".mozilla",
  ".password-store",
  ".vault",
  ".gem",
  ".bash_profile",
  ".zprofile",
  ".config",
  ".gnupg",
  ".docker",
  ".git-credentials",
  ".npmrc",
  ".pypirc",
  ".netrc",
  "_netrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".bash_history",
  ".zsh_history",
  ".bashrc",
  ".zshrc",
  ".profile",
  ".direnv",
  ".editorconfig.local",
  ".vscode",
  ".idea",
  ".husky",
  ".agents",
  ".cursor",
  ".gemini",
  ".github-private",
  ".windsurf",
  "agents.md",
  "agents.override.md",
  "claude.md",
  "claude.local.md",
  "gemini.md",
  "mcp.json",
  "config.toml.local",
  "keychain",
  "authorized_keys",
  "known_hosts",
  "kubeconfig",
  "auth.json",
  ".auth",
  "client_secret.json",
  "serviceaccountkey.json",
  "application_default_credentials.json",
]);
function protectedName(name: string) {
  return (
    sensitive.has(name) ||
    name.startsWith(".studio-write-") ||
    /^\.(?:env|codex|claude|mcp)/.test(name) ||
    /(?:^|[._-])(?:private[_-]?key|api[_-]?keys?|service[_-]?account|client[_-]?secrets?|id_(?:rsa|dsa|ecdsa|ed25519))(?:$|[._-])/.test(
      name,
    ) ||
    (/(?:^|[._-])(?:env|credentials?|secrets?|tokens?|cookies?|passwords?)(?:$|[._-])/.test(name) &&
      !/\.(?:[mc]?[jt]sx?|py|go|rs|java|cs|cpp|rb|php|swift)$/.test(name)) ||
    /\.(pem|key|pfx|p12|ppk|jks|kdbx|keystore|sqlite3?|db|log|crt|asc|gpg)$/.test(name)
  );
}
// Defense in depth for obvious credentials with a nonstandard filename.
// This is a heuristic, never a guarantee that a project contains no secrets.
function obviousCredential(bytes: Buffer) {
  return /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:sk-[\w-]{24,}|gh[pousr]_[\w]{28,}|github_pat_\w{40,}|AKIA[A-Z0-9]{16}|AIza[\w-]{35})\b/.test(
    bytes.toString(),
  );
}
function legal(name: string) {
  // Portable relative names only. Reject Windows streams, aliases, devices and misleading controls.
  return (
    name.length > 0 &&
    !/[<>:"/\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ufffd]|[. ]$/u.test(name) &&
    !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(name)
  );
}
export function checkPath(path: string) {
  if (
    path.length > 1024 ||
    path.split("/").some((n) => !legal(n) || protectedName(n.toLowerCase()) || outputs.has(n.toLowerCase()))
  ) {
    throw new Error("Unsafe or excluded file path.");
  }
}
function fail(path: string): never {
  throw new Error(`File conflict at ${path}. Check the folder and retry the assignment.`);
}
const missing = (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT";
const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const hidden = (work: string) => work + ".studio";

async function directory(path: string) {
  const stat = await lstat(path, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Choose an existing folder, not a link.");
  return { path: await realpath(path), id: stat.dev + ":" + stat.ino };
}

// Open the checked inode, cap the read even if the file grows and never follow a final symlink.
async function read(path: string, limit = maxFile) {
  const initial = await lstat(path, { bigint: true });
  if (!initial.isFile() || initial.nlink !== 1n || initial.size > limit) fail(basename(path));
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const same = async () => {
      const s = await file.stat({ bigint: true });
      if (
        s.dev !== initial.dev ||
        s.ino !== initial.ino ||
        s.ctimeNs !== initial.ctimeNs ||
        s.size !== initial.size ||
        s.nlink !== 1n
      )
        fail(basename(path));
    };
    await same();
    const bytes = Buffer.allocUnsafe(Number(initial.size));
    for (let offset = 0; offset < bytes.length;) {
      const n = (await file.read(bytes, offset, bytes.length - offset, offset)).bytesRead;
      if (!n) fail(basename(path));
      offset += n;
    }
    await same();
    return { bytes, mode: Number(initial.mode) & 0o777, digest: hash(bytes) };
  } finally {
    await file.close();
  }
}
type File = Awaited<ReturnType<typeof read>>;

// Recheck every destination component even when it did not exist at staging.
async function original(root: string, path: string): Promise<File | null> {
  checkPath(path);
  let target = root;
  const parts = path.split("/");
  try {
    for (const segment of parts.slice(0, -1)) {
      target = join(target, segment);
      if ((await directory(target)).path !== target) fail(path);
    }
    return await read(join(root, path));
  } catch (e) {
    if (missing(e)) return null;
    throw e;
  }
}

async function scan(
  base: string,
  staging: boolean,
  visit: (path: string, file: File) => Promise<void>,
  signal?: AbortSignal,
) {
  let files = 0,
    bytes = 0,
    probed = 0,
    entries = 0;
  const seen = new Set<string>();
  const counts = { excluded: 0, links: 0, binary: 0, oversized: 0, limit: 0 };
  const skip = (why: keyof typeof counts) => {
    if (!staging)
      throw new Error(
        `Cannot review ${why} files. Only ordinary UTF-8 project files up to 2 MiB are supported.`,
      );
    counts[why]++;
  };
  async function walk(dir: string, prefix: string, depth: number) {
    if ((await directory(dir)).path !== dir) throw new Error("Unexpected directory link.");
    const names: string[] = [];
    for await (const item of await opendir(dir)) {
      signal?.throwIfAborted();
      if (++entries > 30000) throw new Error("Too many entries. Open a smaller subfolder.");
      names.push(item.name);
    }
    // Stage regular files first so a large subfolder does not crowd out root documents.
    const folders: [string, string][] = [];
    for (const name of names.sort()) {
      signal?.throwIfAborted();
      const path = prefix + name,
        lower = name.toLowerCase();
      const target = join(dir, name);
      if (!legal(name) || protectedName(lower) || path.length > 1024) {
        skip("excluded");
        continue;
      }
      const info = await lstat(target);
      if (info.isSymbolicLink() || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1))) {
        skip("links");
        continue;
      }
      if (outputs.has(lower)) {
        counts.excluded++;
        continue;
      }
      const key = path.normalize("NFC").toLowerCase();
      if (seen.has(key)) {
        skip("excluded");
        continue;
      }
      seen.add(key);
      if (info.isDirectory()) {
        if (depth >= 40) skip("limit");
        else folders.push([target, path + "/"]);
        continue;
      }
      if (info.size > maxFile) {
        skip("oversized");
        continue;
      }
      // Avoid reading gigabytes of thumbnails to find a few small project documents.
      if (
        /\.(?:avif|png|webp|gif|jpe?g|ico|tiff?|bmp|heic|pdf|mp[34]|mov|mkv|webm|wav|ogg|flac|zip|tgz|gz|tar|7z|bin|exe|dll|dylib|so|wasm|woff2?|ttf|otf)$/i.test(
          name,
        )
      ) {
        skip("binary");
        continue;
      }
      if (
        probed + info.size > 2 * maxBytes ||
        files >= maxFiles + (staging ? 0 : maxChanges) ||
        bytes + info.size > maxBytes + (staging ? 0 : 16 * MiB)
      ) {
        skip("limit");
        continue;
      }
      const file = await read(target);
      probed += file.bytes.length;
      if (file.bytes.includes(0) || !isUtf8(file.bytes)) {
        skip("binary");
        continue;
      }
      if (obviousCredential(file.bytes)) {
        skip("excluded");
        continue;
      }
      files++;
      bytes += file.bytes.length;
      await visit(path, file);
    }
    for (const [child, label] of folders) await walk(child, label, depth + 1);
  }
  await walk(base, "", 0);
  const omissions = Object.entries(counts)
    .filter(([, n]) => n)
    .map(([k, n]) => n + " " + k);
  return (
    `${files} text file${files === 1 ? "" : "s"} staged` +
    (omissions.length ? ". Skipped " + omissions.join(", ") : "")
  );
}

type Manifest = {
  root: { path: string; id: string };
  work: { path: string; id: string };
  notes: string;
  files: [string, string][];
};

export async function stageFolder(root: string, work: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const source = await directory(root);
  work = resolve(work);
  // Check the nearest existing parent before creating anything. Studio must live outside the room.
  let parent = dirname(work);
  while (
    !(await lstat(parent).catch((e) => {
      if (!missing(e)) throw e;
      return null;
    }))
  ) {
    if (dirname(parent) === parent) throw new Error("Staging drive is unavailable.");
    parent = dirname(parent);
  }
  const ancestor = (await directory(parent)).path;
  const rel = relative(source.path, ancestor);
  if (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel)) {
    throw new Error("Choose a project outside the Studio storage directory.");
  }
  await mkdir(dirname(work), { recursive: true, mode: 0o700 });
  work = join(await realpath(dirname(work)), basename(work));
  await mkdir(work, { mode: 0o700 });
  let createdSidecar = false;
  try {
    await mkdir(hidden(work), { mode: 0o700 });
    createdSidecar = true;
    const manifest: Manifest = { root: source, work: await directory(work), notes: "", files: [] };
    const dirs = new Set([work]);
    manifest.notes = await scan(
      source.path,
      true,
      async (path, file) => {
        const target = join(work, path);
        if (!dirs.has(dirname(target))) {
          await mkdir(dirname(target), { recursive: true, mode: 0o700 });
          dirs.add(dirname(target));
        }
        await writeFile(target, file.bytes, { flag: "wx", mode: 0o600 | (file.mode & 0o100) });
        manifest.files.push([path, file.digest]);
      },
      signal,
    );
    signal?.throwIfAborted();
    await writeFile(join(hidden(work), "manifest.json"), JSON.stringify(manifest), {
      flush: true,
      flag: "wx",
      mode: 0o600,
    });
  } catch (e) {
    await rm(work, { recursive: true, force: true });
    if (createdSidecar) await rm(hidden(work), { recursive: true, force: true });
    throw e;
  }
}

async function manifestFor(work: string): Promise<Manifest> {
  const room = await directory(work);
  const sidecar = hidden(room.path);
  if ((await directory(sidecar)).path !== sidecar) throw new Error("Invalid review directory.");
  const raw = await read(join(sidecar, "manifest.json"), 16 * MiB);
  const manifest: Manifest = JSON.parse(raw.bytes.toString());
  if (manifest.work.path !== room.path || manifest.work.id !== room.id)
    throw new Error("Workspace replaced.");
  return manifest;
}

export async function stageNotes(work: string): Promise<string> {
  return (await manifestFor(work)).notes;
}

// Keep the browser payload bounded even for minified files. Match nearby lines to separate hunks.
function diff(before: string, after: string) {
  // Skip common prefix lines without allocating a large line array. The first edit
  // can be far beyond line 24,000 in a generated or data file.
  let row = 1,
    start = 0;
  for (let k = 0; k < Math.min(before.length, after.length) && before[k] === after[k]; k++) {
    if (before[k] === "\n") {
      row++;
      start = k + 1;
    }
  }
  const lines = (s: string) => {
    if (start >= s.length) return [];
    const part = s.slice(start);
    const a = part.split("\n", 24000);
    if (a.length < 24000) {
      if (part.endsWith("\n")) a.pop();
      else a[a.length - 1] += "\n\\ No newline at end of file";
    }
    return a;
  };
  const a = lines(before),
    b = lines(after);
  let i = 0,
    j = 0,
    preview = "";
  while ((i < a.length || j < b.length) && preview.length < 3900) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    const from = i,
      to = j;
    do {
      for (let d = 1; d <= 12; d++) {
        if (a[i + d] !== undefined && a[i + d] === b[j]) {
          i += d;
          break;
        }
        if (b[j + d] !== undefined && a[i] === b[j + d]) {
          j += d;
          break;
        }
      }
      if (a[i] === b[j]) break;
      if (i < a.length) i++;
      if (j < b.length) j++;
    } while (a[i] !== b[j] && i - from < 120 && j - to < 120);
    preview += `@@ -${from + row} +${to + row} @@\n`;
    for (const line of a.slice(from, i)) {
      preview += "-" + line.slice(0, 3900) + "\n";
      if (preview.length >= 3900) break;
    }
    for (const line of b.slice(to, j)) {
      preview += "+" + line.slice(0, 3900) + "\n";
      if (preview.length >= 3900) break;
    }
  }
  if (preview.length >= 3900 || a.length >= 24000 || b.length >= 24000)
    return preview.slice(0, 3900) + "\n… Partial preview. Inspect the staged file before applying.";
  return preview || "(empty file)";
}

type Edit = { change: Change; old: File | null; next: File | null };
async function inspect(work: string, expectedRoot?: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const m = await manifestFor(work);
  const source = await directory(expectedRoot ?? m.root.path);
  if (source.path !== m.root.path || source.id !== m.root.id) throw new Error("Project folder replaced.");
  const pending = new Map(m.files);
  const edits: Edit[] = [];
  let bytes = 0;
  async function include(path: string, next: File | null) {
    signal?.throwIfAborted();
    const before = pending.get(path) ?? null;
    const after = next?.digest ?? null;
    if (before === after) return;
    if (edits.length >= maxChanges) throw new Error("Review limited to 80 changes. Split this assignment.");
    const old = await original(source.path, path);
    if (before !== (old?.digest ?? null)) fail(path);
    bytes += (old?.bytes.length ?? 0) + (next?.bytes.length ?? 0);
    if (bytes > 16 * MiB) throw new Error("Review exceeds 16 MiB. Split this assignment.");
    const kind = !next ? "deleted" : !old ? "added" : "modified";
    const preview = diff(old?.bytes.toString() ?? "", next?.bytes.toString() ?? "");
    edits.push({ change: { path, kind, preview, before, after }, old, next });
  }
  await scan(
    m.work.path,
    false,
    async (path, file) => {
      await include(path, file);
      pending.delete(path);
    },
    signal,
  );
  for (const path of pending.keys()) await include(path, null);
  return { m, edits };
}

export async function changesFor(work: string, signal?: AbortSignal): Promise<Change[]> {
  return (await inspect(work, undefined, signal)).edits.map((e) => e.change);
}

// A provider cannot change a reviewed edit by swapping the file while we wait. The bytes written
// below come from the verified review read, never a second copy from the live staging directory.
async function apply(root: string, work: string, expected: Change[]) {
  const { m, edits } = await inspect(work, root);
  if (
    expected.length !== edits.length ||
    edits.some(({ change: c }, i) => {
      const e = expected[i];
      return (
        !e ||
        e.path !== c.path ||
        e.kind !== c.kind ||
        c.before !== e.before ||
        c.after !== e.after ||
        c.preview !== e.preview
      );
    })
  )
    throw new Error("Staged changes no longer match the review. Run the assignment again.");
  if (edits.some((e) => !e.next))
    throw new Error("Studio cannot delete project files. Request a revision without deletions.");
  if (!edits.length) return;

  const base = m.root.path;
  const backups = await mkdtemp(join(hidden(m.work.path), "backup-"));
  const folders: string[] = [];
  const prepared: { edit: Edit; target: string; temporary: string }[] = [];
  let committed = 0;
  const check = async (edit: Edit) => {
    const info = await directory(base);
    if (info.id !== m.root.id || info.path !== base) throw new Error("Project folder replaced.");
    const previous = await original(base, edit.change.path);
    if ((previous?.digest ?? null) !== edit.change.before || edit.old?.mode !== previous?.mode)
      fail(edit.change.path);
  };
  try {
    for (const edit of edits) {
      const {
        old,
        change: { path },
      } = edit;
      if (old) {
        const dst = join(backups, path);
        await mkdir(dirname(dst), { mode: 0o700, recursive: true });
        await writeFile(dst, old.bytes, { mode: 0o600, flag: "wx", flush: true });
      }
      await check(edit);
      let dir = base;
      for (const segment of path.split("/").slice(0, -1)) {
        dir = join(dir, segment);
        try {
          await mkdir(dir, { mode: 0o700 });
          folders.push(dir);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        }
        if ((await directory(dir)).path !== dir) fail(path);
      }
      const temporary = join(dir, ".studio-write-" + randomUUID());
      const target = join(base, path);
      const file = await open(temporary, "wx", 0o600);
      prepared.push({ edit, target, temporary });
      try {
        await file.writeFile(edit.next!.bytes);
        if (old) await file.chmod(old.mode);
        await file.sync();
      } finally {
        await file.close();
      }
    }
    for (const { edit, target, temporary } of prepared) {
      await check(edit);
      if (edit.old) {
        await rename(temporary, target);
        committed++;
      } else {
        // Prefer atomic no-replace creation. Volumes such as exFAT do not provide hard links.
        // Even on those volumes, do not overwrite an unrelated path created during review.
        try {
          await link(temporary, target);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (!code || !["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM", "EXDEV"].includes(code)) throw error;
          await check(edit);
          await copyFile(temporary, target, constants.COPYFILE_EXCL);
        }
        committed++;
        await unlink(temporary);
      }
    }
  } catch (error) {
    let recovered = true;
    for (const { edit, target, temporary } of prepared.slice(0, committed).reverse()) {
      try {
        if ((await original(base, edit.change.path))?.digest !== edit.change.after) fail(edit.change.path);
        if (edit.old) {
          await writeFile(temporary, edit.old.bytes, { flag: "wx", mode: edit.old.mode });
          await rename(temporary, target);
        } else await unlink(target);
      } catch {
        recovered = false;
      }
    }
    for (const { temporary } of prepared) {
      if ((await realpath(dirname(temporary)).catch(() => "")) === dirname(temporary))
        await unlink(temporary).catch(() => {});
    }
    for (const dir of folders.reverse()) {
      if ((await realpath(dir).catch(() => "")) === dir) await rmdir(dir).catch(() => {});
    }
    if (!recovered)
      throw new Error("Apply interrupted. Review the project and recover originals from " + backups);
    throw error;
  }
}

// Serialize commits in this Studio instance. Separate agents may have staged the same preimage.
let pending = Promise.resolve();
export function applyChanges(root: string, work: string, expected: Change[]): Promise<void> {
  const approved = expected.map((e) => ({ ...e }));
  const next = pending.then(() => apply(root, work, approved));
  pending = next.catch(() => {});
  return next;
}
