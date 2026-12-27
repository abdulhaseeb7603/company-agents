import { describe, it, expect } from "vitest";
import YAML from "yaml";
import { generateDockerCompose } from "../src/generators/docker-compose.js";
import fs from "node:fs";

describe("Docker runtime", () => {
  const config = YAML.parse(generateDockerCompose());
  const pc = config.services.paperclip;
  it("uses only the local paperclip loopback and an opt-in search service", () => {
    expect(Object.keys(config.services)).toEqual(["paperclip", "searxng"]);
    expect(pc.environment.HOST).toBe("127.0.0.1");
    expect(pc.environment.PAPERCLIP_BIND).toBe("loopback");
    expect(pc.environment.PAPERCLIP_TELEMETRY_DISABLED).toBe("1");
    expect(pc.network_mode).toBe("host");
    expect(pc.healthcheck.test).toContain("http://127.0.0.1:3100/api/health");
    expect(config.services.searxng.profiles).toEqual(["search"]);
    expect(config.services.searxng.ports).toEqual(["127.0.0.1:8888:8080"]);
  });
  it("only exposes read-only profiles and an aggregate brief to the container", () => {
    expect(pc.volumes).toContain("./agents:/profiles:ro");
    expect(pc.volumes).toContain("./.company-agents/brief.txt:/brief.txt:ro");
    expect(pc.volumes.some((s:string)=>s.startsWith("./.company-agents:"))).toBe(false);
    expect(pc.build.context).toBe("./docker");
  });
  it("bundles all build files, pins the Rust binary and uses a non-root runtime", () => {
    const dockerfile = fs.readFileSync("docker/" + pc.build.dockerfile, "utf8");
    expect(dockerfile).toContain("zeroclaw-labs/zeroclaw/releases/download/v0.9.1");
    expect(dockerfile).toContain("sha256sum -c");
    expect(dockerfile).toContain("USER node");
    for(const name of ["worker.mjs", "process-adapter.mjs", "paperclip-entrypoint.sh", "company-analyze"]) {
      expect(fs.existsSync("docker/" + name)).toBe(true);
      expect(dockerfile).toContain(name);
    }
  });
});
