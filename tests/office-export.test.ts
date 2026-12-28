import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Script } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { Store } from "../src/business/store.js";
import { packageRoot } from "../src/generators/agent-workspace.js";
import { officeHTML, runOffice } from "../src/office-export.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const scriptsBeforeReport = [
  "cast/growth.js",
  "cast/research.js",
  "cast/product.js",
  "cast/sales.js",
  "cast/operations.js",
  "cast/distance.js",
  "people.js",
  "hands.js",
  "movement.js",
  "handoff.js",
  "scene.js",
];
const scriptsAfterReport = ["controls.js", "app.js"];
const sources = [...scriptsBeforeReport, ...scriptsAfterReport];

// Extract the payload as plain JSON. No generated or untrusted script is executed.
function embedded(html: string) {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
  expect(scripts.map((s) => s[1].trim())).toEqual(Array(sources.length + 3).fill(""));
  const [three, ...assets] = scripts.map((s) => s[2]);
  const [payload, practice] = assets.splice(scriptsBeforeReport.length, 2);
  expect(practice).toContain("officePractice");
  expect(() => new Script(practice)).not.toThrow();
  const assignment = "window.OFFICE_RUN=";
  expect(payload.startsWith(assignment)).toBe(true);
  expect(payload).not.toContain("<");
  expect(() => new Script(payload)).not.toThrow();
  return { three, assets, report: JSON.parse(payload.slice(assignment.length)) };
}

it("preserves agent reports and mail verbatim without closing the inline data script", async () => {
  const text = [
    '</ScRiPt><script src="https://invalid.example/escape.js"></script>',
    '<!--<script>--></script ><img src=x onerror="alert(1)">',
    "\" & $& $1 $$ $\x60 $' \u2028 \u2029 \\u003c ✓",
  ].join("\n");
  const report = { tasks: [{ comments: [{ body: text }] }], drafts: [{ subject: text, body: text }] };
  const html = await officeHTML(report);
  expect(html.includes("<img src=x")).toBe(false);
  expect(embedded(html).report).toEqual(report);
});

it("exports a private, standalone copy with bundled scripts, license, styles and only the chosen CRM", async () => {
  const dir = await mkdtemp(join(tmpdir(), "office-export-"));
  const file = join(dir, "office.html");
  const network = vi.fn(() => {
    throw Error("unexpected network access");
  });
  try {
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    vi.stubGlobal("fetch", network);
    const root = join(dir, ".company-agents");
    for (const mode of ["test", "live"] as const) {
      const store = new Store(mode === "test" ? join(root, "test") : root, mode);
      try {
        store.state.review = {
          at: new Date().toISOString(),
          summary: mode + "-only-fixture",
          decisions: [],
        };
        store.save();
      } finally {
        store.close();
      }
    }

    await runOffice({ export: file, test: true });
    const html = await readFile(file, "utf8");
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
    const { three, assets, report } = embedded(html);
    expect(report).toMatchObject({
      mode: "test",
      crm: true,
      board: false,
      review: { summary: "test-only-fixture" },
    });
    expect(html.includes("live-only-fixture")).toBe(false);

    const build = dirname(createRequire(import.meta.url).resolve("three"));
    const asset = (name: string) => readFile(join(packageRoot, "office", name), "utf8");
    const license = await readFile(join(build, "..", "LICENSE"), "utf8");
    const library = await readFile(join(build, "three.min.js"), "utf8");
    expect(three === "/*" + license + "*/\n" + library).toBe(true);
    expect(() => new Script(three)).not.toThrow();
    const tags = [...(await asset("index.html")).matchAll(/<script src="([^"]+)"><\/script>/g)];
    expect(html).not.toMatch(/window\.folderStudio\s*=\s*function/);
    expect(tags.map((tag) => tag[1])).toEqual([
      "three.min.js",
      ...scriptsBeforeReport,
      "studio.js",
      ...scriptsAfterReport,
    ]);
    for (const [i, name] of sources.entries()) {
      // A boolean comparison avoids megabytes of base64 in CI on a mismatch.
      expect(assets[i] === (await asset(name)), "Incorrect embedded " + name).toBe(true);
      expect(() => new Script(assets[i], { filename: name })).not.toThrow();
    }

    const css = await asset("style.css");
    expect(html.includes("<style>" + css + "</style>")).toBe(true);
    expect(css).not.toMatch(/@import/i);
    for (const [, target] of css.matchAll(/url\(\s*["']?([^"')\s]+)/gi))
      expect(target).toMatch(/^(?:data:|#)/i);
    const markup = html.replace(/<script>[\s\S]*?<\/script>/gi, "");
    expect(markup).not.toMatch(/\b(?:src|href|poster)\s*=\s*["'](?!data:|#)/i);
    const policy = markup.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/i)?.[1];
    expect(policy).toContain("default-src 'none'");
    expect(policy).not.toMatch(/https?:|\bconnect-src\s+(?!'none')/i);

    await expect(runOffice({ export: file })).rejects.toMatchObject({ code: "EEXIST" });
    expect((await readFile(file, "utf8")) === html).toBe(true);
    expect(network).not.toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("rejects ambiguous export formats before opening any files", async () => {
  await expect(runOffice({ control: true, export: "office.html" })).rejects.toThrow(/live office/);
  await expect(runOffice({ control: true, snapshot: "office.json" })).rejects.toThrow(/live office/);
  await expect(runOffice({ export: "office.html", snapshot: "office.json" })).rejects.toThrow(/one output/i);
});
