// Build after npm run build. Copy only the modules used by the portable office.
// Supply a trusted Node 24 Windows x64 runtime and its matching license.
import { copyFile, cp, mkdir, readFile, stat } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const [output, exe, license] = process.argv.slice(2);
if (!license) throw Error("Usage: node scripts/pack-studio.mjs NEW_DIRECTORY NODE_EXE NODE_LICENSE");
const require = createRequire(import.meta.url);
const out = resolve(output);
const lib = join(out, "app", "node_modules"),
  pkg = join(lib, "create-company-agents");
const copy = async (src, dest) => {
  await mkdir(dirname(dest), { recursive: true });
  await copyFile(src, dest);
};
const bin = await readFile(exe);
if (bin.readUInt16LE(0) !== 0x5a4d || bin.readUInt16LE(bin.readUInt32LE(0x3c) + 4) !== 0x8664)
  throw Error("Expected Windows x64 Node.exe");
if (!(await stat(license)).isFile()) throw Error("Provide the Node license");
await mkdir(out);
await cp("scripts/windows", out, { recursive: true });
await copy(exe, join(out, "runtime", "node.exe"));
await copy(license, join(out, "runtime", "LICENSE.txt"));
for (const name of [
  "package.json",
  "examples/cockpit.mjs",
  "docs/office-cast.md",
  ...[
    "studio",
    "studio-deepseek",
    "studio-cli",
    "studio-files",
    "studio-mcp",
    "office",
    "office-actions",
    "generators/agent-workspace",
    "schemas",
    "paperclip/client",
    "paperclip/owner",
  ].map((n) => "dist/" + n + ".js"),
])
  await copy(name, join(pkg, name));
await cp("office", join(pkg, "office"), { recursive: true });
const t = resolve(dirname(require.resolve("three")), "..");
for (const f of ["LICENSE", "package.json", "build/three.cjs", "build/three.min.js"])
  await copy(join(t, f), join(lib, "three", f));
const z = dirname(require.resolve("zod"));
await cp(z, join(lib, "zod"), {
  recursive: true,
  filter: (p) => !/[\\/](?:src|v3)(?:[\\/]|$)|\.(?:cjs|ts|cts)$/.test(p),
});
await import(pathToFileURL(join(pkg, "dist", "studio.js")).href);
console.log("Windows Studio package ready.");
