import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { packageRoot } from "./generators/agent-workspace.js";
import { officeCommand, officeReader } from "./office.js";

export async function officeHTML(report: unknown) {
  const asset = (name: string) => readFile(join(packageRoot, "office", name), "utf8");
  const build = dirname(createRequire(import.meta.url).resolve("three"));
  const [html, css, scene, controls, app, three, license, practice] = await Promise.all([
    asset("index.html"),
    asset("style.css"),
    asset("scene.js"),
    asset("controls.js"),
    asset("app.js"),
    readFile(join(build, "three.min.js"), "utf8"),
    readFile(join(build, "..", "LICENSE"), "utf8"),
    asset("practice.js"),
  ]);
  // Keep even untrusted comments inert in the HTML parser. Never interpolate with
  // replacement strings, which would interpret $& and $' in model output.
  const data = JSON.stringify(report).replaceAll("<", "\\u003c");
  const inline = (source: string) => "<script>" + source.replace(/<\/script/gi, "<\\/script") + "</script>";
  let bundled = html;
  for (const script of [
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
  ]) {
    const source = inline(await asset(script));
    bundled = bundled.replace('<script src="' + script + '"></script>', () => source);
  }
  return bundled
    .replace('<script src="studio.js"></script>', "")
    .replace(
      '<link rel="stylesheet" href="style.css">',
      () =>
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'\"><style>" +
        css +
        "</style>",
    )
    .replace('<script src="three.min.js"></script>', () => inline("/*" + license + "*/\n" + three))
    .replace('<script src="scene.js"></script>', () => inline(scene))
    .replace(
      '<script src="controls.js"></script>',
      () => inline("window.OFFICE_RUN=" + data) + inline(practice) + inline(controls),
    )
    .replace('<script src="app.js"></script>', () => inline(app));
}

export async function runOffice(opts: {
  port?: string;
  test?: boolean;
  control?: boolean;
  snapshot?: string;
  export?: string;
}) {
  if (opts.control && (opts.export || opts.snapshot))
    throw Error("Founder controls require the live office server.");
  if (opts.export && opts.snapshot) throw Error("Choose one output format.");
  if (!opts.export) return officeCommand(opts);
  const read = officeReader(resolve(".company-agents"), opts.test ? "test" : "live", true);
  await writeFile(opts.export, await officeHTML(await read()), {
    mode: 0o600,
    flag: "wx",
  });
  console.log("Saved a private office replay. It contains work reports and may contain contact details.");
}
