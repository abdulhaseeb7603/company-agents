import YAML from "yaml";

export function generateDockerCompose(): string {
  return YAML.stringify({
    services: {
      paperclip: {
        build: { context: "./docker", dockerfile: "Dockerfile.paperclip", args: { LOCAL_UID: String(process.platform === "linux" && process.getuid?.() || 1000) } },
        // Owner sessions authenticate calls across the container boundary.
        network_mode: "host",
        init: true,
        restart: "unless-stopped",
        environment: {
          PAPERCLIP_HOME: "/paperclip",
          PAPERCLIP_TELEMETRY_DISABLED: "1", PAPERCLIP_UPDATE_CHECK: "0", DO_NOT_TRACK: "1",
          PAPERCLIP_DEPLOYMENT_MODE: "authenticated",
          PAPERCLIP_DEPLOYMENT_EXPOSURE: "private",
          PAPERCLIP_PUBLIC_URL: "http://127.0.0.1:3100",
          PAPERCLIP_AUTH_BASE_URL_MODE: "explicit",
          PAPERCLIP_AUTH_PUBLIC_BASE_URL: "http://127.0.0.1:3100",
          PAPERCLIP_BIND: "loopback",
          HOST: "127.0.0.1",
          PORT: "3100",
          PAPERCLIP_OPEN_BROWSER: "false",
        },
        volumes: [
          "paperclip-data:/paperclip",
          "./agents:/profiles:ro",
          "./.company-agents/brief.txt:/brief.txt:ro",
          "./.company-agents/model-key:/run/model-key:ro",
        ],
        healthcheck: {
          test: ["CMD", "curl", "-fsS", "http://127.0.0.1:3100/api/health"],
          interval: "5s", timeout: "4s", retries: 45,
        },
      },
      searxng: {
        image: "searxng/searxng:latest", profiles: ["search"],
        ports: ["127.0.0.1:8888:8080"],
        volumes: ["./.company-agents/search:/etc/searxng"],
      },
    },
    volumes: { "paperclip-data": null },
  });
}
