#!/usr/bin/env bash
# PreToolUse(Bash): route tests, type-checks and builds through `heavy`, the machine-wide queue
# (machine/heavy-gate). The classifier is Python's shlex, so it is quote-aware; see classify.py.
# Resolves its own path through symlinks: a profile's plugin cache may be one.
here="$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")"
command -v python3 >/dev/null 2>&1 || { cat >/dev/null; exit 0; }
exec python3 -I "$here/classify.py"
