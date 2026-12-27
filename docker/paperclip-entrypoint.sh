#!/bin/sh
set -eu
if [ ! -f "$PAPERCLIP_HOME/instances/default/config.json" ]; then
  exec paperclipai onboard --yes --no-install-service --data-dir "$PAPERCLIP_HOME"
fi
exec paperclipai run --data-dir "$PAPERCLIP_HOME" --no-repair
