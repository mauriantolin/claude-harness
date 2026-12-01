#!/usr/bin/env bash
# Installs the machine half of heavy-gate: `heavy` (a machine-wide queue for tests, type-checks
# and builds) and `heavy-guard` (a user service that kills the largest test process when free
# memory runs out). The Claude Code half is the harness plugin's heavy-gate hook, which is a no-op
# on a machine without `heavy`.
#
#   machine/heavy-gate/install.sh              install or update (re-runnable)
#   machine/heavy-gate/install.sh --uninstall  remove scripts and service, keep ~/.heavy
#
# Config: ~/.heavy/config.json, re-read on every check (no restart). Written once, never overwritten.
set -euo pipefail

readonly SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly DEST="$HOME/.local/share/heavy-gate"
readonly BIN="$HOME/.local/bin"
readonly STATE="$HOME/.heavy"
readonly UNIT="$HOME/.config/systemd/user/heavy-guard.service"

if [[ "${1:-}" == "--uninstall" ]]; then
	systemctl --user disable --now heavy-guard.service 2>/dev/null || true
	rm -f "$UNIT" "$BIN/heavy" "$BIN/heavy-guard"
	rm -rf "$DEST"
	systemctl --user daemon-reload
	echo "heavy-gate removed (kept $STATE)"
	exit 0
fi

PY="$(command -v python3)"
"$PY" -c 'import sys; sys.exit(sys.version_info < (3, 8))' || { echo "python3 >= 3.8 required" >&2; exit 1; }

mkdir -p "$DEST" "$BIN" "$STATE" "$(dirname "$UNIT")"
for f in heavy heavy-guard; do
	{ echo "#!$PY -I"; tail -n +2 "$SRC/$f"; } >"$DEST/$f.tmp"
	chmod 755 "$DEST/$f.tmp"
	mv "$DEST/$f.tmp" "$DEST/$f"
	ln -sf "$DEST/$f" "$BIN/$f"
done

# 16 GB with ~10 agents: three heavy jobs at a time, none starts below 25% available, the guard
# kills below 10% (systemd-oomd acts later, at 80% memory pressure, on a whole terminal).
[[ -f "$STATE/config.json" ]] || cat >"$STATE/config.json" <<'JSON'
{
  "slots": 3,
  "min_free": 25,
  "poll_s": 1,
  "kill_below": 10,
  "warn_below": 18,
  "guard_poll_s": 2,
  "guard_dry_run": false
}
JSON

cat >"$UNIT" <<UNIT
[Unit]
Description=heavy-gate memory guard (kills the largest test/build process when memory runs out)

[Service]
Environment=HEAVY_HOME=$STATE
ExecStart=$DEST/heavy-guard
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable heavy-guard.service >/dev/null 2>&1
systemctl --user restart heavy-guard.service
echo "heavy-gate installed: $BIN/heavy, $BIN/heavy-guard, heavy-guard.service ($(systemctl --user is-active heavy-guard.service))"
