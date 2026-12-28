#!/usr/bin/env bash
# Installs the harness globally. Re-runnable.
#   bin/<name>.mjs  -> ~/.local/bin/<name> (a launcher, so it never goes stale)
#   skills/<name>   -> ~/.claude/skills/<name> (a link)
#   hooks           -> every settings.json of this machine (machine/settings.mjs)
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN="${HARNESS_BIN_DIR:-$HOME/.local/bin}"
SKILLS="$HOME/.claude/skills"
MARK='claude-harness:launcher'
mkdir -p "$BIN" "$SKILLS"

# Launchers from earlier layouts that no longer have a command behind them.
for f in "$BIN"/*; do
	[[ -f "$f" ]] && grep -q "$MARK" "$f" 2>/dev/null && [[ ! -f "$REPO/bin/$(basename "$f").mjs" ]] && rm -f "$f" && echo "removed $f"
done
for cmd in "$REPO"/bin/*.mjs; do
	[[ "$cmd" == *.test.mjs ]] && continue
	dest="$BIN/$(basename "$cmd" .mjs)"
	[[ -e "$dest" ]] && ! grep -q "$MARK" "$dest" 2>/dev/null && {
		echo "REFUSED $dest (not ours)" >&2
		exit 1
	}
	printf '#!/usr/bin/env bash\n# %s\nexec node "%s" "$@"\n' "$MARK" "$cmd" >"$dest"
	chmod +x "$dest"
	echo "bin    $dest"
done

# Links into ~/.claude/skills that point at this checkout but whose skill is gone.
for l in "$SKILLS"/*; do
	[[ -L "$l" && "$(readlink "$l")" == "$REPO"/* && ! -e "$l" ]] && rm -f "$l" && echo "removed $l"
done
for s in "$REPO"/skills/*/; do
	[[ -f "$s/SKILL.md" ]] || continue
	s="${s%/}" dest="$SKILLS/$(basename "$s")"
	[[ -L "$dest" && "$(readlink "$dest")" == "$s" ]] || {
		[[ -e "$dest" && ! -L "$dest" ]] && {
			echo "REFUSED $dest (not ours)" >&2
			exit 1
		}
		ln -sfn "$s" "$dest"
	}
	echo "skill  $dest"
done

node "$REPO/machine/settings.mjs"

# systemd --user timer: sesiones writes the nightly metrics against the harness targets.
UNITS="$HOME/.config/systemd/user"
METRICS="$HOME/.local/share/claude-harness/metricas"
mkdir -p "$UNITS" "$METRICS"
unit() { # name, ExecStart, OnCalendar or OnUnitActiveSec line
	printf '[Unit]\nDescription=claude-harness %s\n\n[Service]\nType=oneshot\nExecStart=%s\n' "$1" "$2" >"$UNITS/harness-$1.service"
	printf '[Unit]\nDescription=claude-harness %s\n\n[Timer]\n%s\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n' "$1" "$3" >"$UNITS/harness-$1.timer"
}
# despertador lost its timer with Orca off; machines installed before that still have the units.
systemctl --user disable --now harness-despertador.timer >/dev/null 2>&1 || true
rm -f "$UNITS"/harness-despertador.{service,timer}
unit sesiones "/bin/bash -c '$BIN/sesiones --dias 7 --out $METRICS/\$(date +%%F).md'" 'OnCalendar=*-*-* 05:30'
if systemctl --user daemon-reload 2>/dev/null; then
	systemctl --user enable --now harness-sesiones.timer >/dev/null
	echo "timer  harness-sesiones (05:30)"
fi
