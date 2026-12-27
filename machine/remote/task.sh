#!/usr/bin/env bash
# A prompt on a schedule, run by this machine without the desktop app.
#   machine/remote/task.sh <name> <account in ~/.perfiles> <directory> <OnCalendar>[;<OnCalendar>] [claude flags] < prompt
# It leaves the timer off: turn it on with `systemctl --user enable --now claude-task@<name>.timer`, and
# run it once with `systemctl --user start claude-task@<name>`. The log: `journalctl --user -u claude-task@<name>`.
set -euo pipefail
name="${1:?name}" account="${2:?account}" work="${3:?directory}" when="${4:?OnCalendar}" flags="${5:-}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir="$HOME/.perfiles/$account"
[[ -d "$dir" ]] || { echo "no account $dir" >&2; exit 1; }
[[ -d "$work" ]] || { echo "no directory $work" >&2; exit 1; }
units="$HOME/.config/systemd/user" conf="$HOME/.config/claude-remote/tasks"
drop="$units/claude-task@$name.timer.d"
lines=""
IFS=';' read -ra times <<<"$when"
for t in "${times[@]}"; do
	systemd-analyze calendar "$t" >/dev/null || exit 1
	lines+="OnCalendar=$t"$'\n'
done
mkdir -p "$conf" "$drop"
cat >"$conf/$name.md"
[[ -s "$conf/$name.md" ]] || { echo "the prompt goes on stdin" >&2; exit 1; }
install -m 644 "$here"/claude.slice "$here"/claude-task@.* "$units/"
printf '[Timer]\n%s' "$lines" >"$drop/schedule.conf"
cat >"$conf/$name.env" <<E
TASK_DIR=$work
TASK_FLAGS=$flags
GH_CONFIG_DIR=$dir/gh
CLOUDSDK_CONFIG=$dir/gcloud
AWS_PROFILE=$account
AWS_CONFIG_FILE=$dir/aws/config
AWS_SHARED_CREDENTIALS_FILE=$dir/aws/credentials
AWS_LOGIN_CACHE_DIRECTORY=$dir/aws/login
E
systemctl --user daemon-reload
echo "$name ready, timer off: $when"
