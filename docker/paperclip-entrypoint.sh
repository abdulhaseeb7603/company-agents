#!/bin/sh
set -eu
umask 077
secret_file="$PAPERCLIP_HOME/owner-session-key"
if [ ! -s "$secret_file" ]; then
  node -e 'process.stdout.write(require("node:crypto").randomBytes(48).toString("hex"))' > "$secret_file"
fi
BETTER_AUTH_SECRET="$(cat "$secret_file")"
export BETTER_AUTH_SECRET
if [ ! -f "$PAPERCLIP_HOME/instances/default/config.json" ]; then
  exec paperclipai onboard --yes --no-install-service --data-dir "$PAPERCLIP_HOME"
fi
exec paperclipai run --data-dir "$PAPERCLIP_HOME" --no-repair
