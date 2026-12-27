#!/usr/bin/env bash
# Serves a repository to the Claude app from this machine, with the repository's own accounts.
#   machine/remote/remote.sh <repo in ~/repos> <account directory in ~/.perfiles>
# Only the session directories go in the environment. Keys stay in the account's claves.env, out of
# every process that does not ask for them.
set -euo pipefail
repo="${1:?repo}" account="${2:?account}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir="$HOME/.perfiles/$account"
[[ -d "$HOME/repos/$repo/.git" ]] || { echo "no repository ~/repos/$repo" >&2; exit 1; }
[[ -d "$dir" ]] || { echo "no account $dir" >&2; exit 1; }
units="$HOME/.config/systemd/user" conf="$HOME/.config/claude-remote"
mkdir -p "$units" "$conf" "$HOME/repos/$repo/.claude"
install -m 644 "$here"/*.slice "$here"/*.service "$here"/*.timer "$units/"
cat >"$conf/$repo.env" <<E
GH_CONFIG_DIR=$dir/gh
CLOUDSDK_CONFIG=$dir/gcloud
AWS_PROFILE=$account
AWS_CONFIG_FILE=$dir/aws/config
AWS_SHARED_CREDENTIALS_FILE=$dir/aws/credentials
AWS_LOGIN_CACHE_DIRECTORY=$dir/aws/login
E
# The hook goes in the repository's local settings, which git ignores.
install -m 755 "$here/worktree.mjs" "$conf/worktree.mjs"
node - "$HOME/repos/$repo/.claude/settings.local.json" "$conf/worktree.mjs" <<'J'
const fs = require("node:fs");
const [file, hook] = process.argv.slice(2);
const s = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
const entry = [{ hooks: [{ type: "command", command: `node "${hook}"`, timeout: 600 }] }];
s.hooks = { ...s.hooks, WorktreeCreate: entry, WorktreeRemove: entry };
fs.writeFileSync(file, `${JSON.stringify(s, null, 2)}\n`);
J
systemctl --user daemon-reload
systemctl --user enable --now "claude-repaso@$repo.timer"
systemctl --user enable --now "claude-remote@$repo.service"
# Logging in and trusting the folder are the person's, once. The service retries every 30 s, so it
# comes up on its own after that.
sleep 5
if systemctl --user is-active -q "claude-remote@$repo.service"; then
	echo "serving $repo as $account"
else
	journalctl --user -u "claude-remote@$repo.service" -n 20 --no-pager -o cat | grep -m1 '^Error' >&2 || true
	echo "waiting for the person: cd ~/repos/$repo && claude   (log in, accept the folder, exit), then once: claude remote-control   (answer y, Ctrl+C)" >&2
fi
