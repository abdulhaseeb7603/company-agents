#!/bin/sh
set -eu
# Keep separate, stable credentials in the private persistent volume.
load_key() {
  file="$PAPERCLIP_HOME/$1"
  if [ ! -s "$file" ]; then
    (umask 077; node -e 'process.stdout.write(require("node:crypto").randomBytes(48).toString("hex"))' > "$file")
  fi
  cat "$file"
}
BETTER_AUTH_SECRET="$(load_key owner-session-key)"
PAPERCLIP_AGENT_JWT_SECRET="$(load_key agent-jwt-key)"
PAPERCLIP_TOOL_ACTION_SIGNING_SECRET="$(load_key tool-signing-key)"
export BETTER_AUTH_SECRET PAPERCLIP_AGENT_JWT_SECRET PAPERCLIP_TOOL_ACTION_SIGNING_SECRET

# The CLI's unattended onboarding forces local_trusted, which cannot identify a
# host process across the container boundary. The pinned server reads Compose's
# private authenticated settings directly and owns embedded PostgreSQL startup.
exec node /opt/company/node_modules/@paperclipai/server/dist/index.js
