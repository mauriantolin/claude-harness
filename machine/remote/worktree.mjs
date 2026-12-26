#!/usr/bin/env node
// WorktreeCreate and WorktreeRemove for the sessions of remote.sh. Claude's own worktree starts from
// the default branch and has no dependencies; a work branch starts from the integration branch and has
// to be able to push. The repository's `scripts/wt.mjs <slug>` does that where it exists.
//   create: prints the worktree's path, everything else goes to stderr
//   remove: only what is already on the remote; the rest stays for the person
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const input = JSON.parse(readFileSync(0, "utf8"));
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd;
const run = (cmd, args, cwd = root) => spawnSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

if (input.hook_event_name === "WorktreeCreate") {
	const slug = String(input.name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
	const main = run("git", ["worktree", "list", "--porcelain"]).stdout.split("\n")[0].slice("worktree ".length);
	if (!existsSync(join(main, "scripts/wt.mjs"))) {
		console.error(`${main} has no scripts/wt.mjs`);
		process.exit(1);
	}
	const r = run("node", ["scripts/wt.mjs", slug], main);
	process.stderr.write(r.stdout);
	if (r.status !== 0) process.exit(1);
	console.log(join(process.env.WT_DIR || join(homedir(), "wt"), slug));
} else {
	const dir = input.worktree_path;
	const dirty = run("git", ["status", "--porcelain"], dir).stdout.trim();
	const unpushed = run("git", ["log", "--oneline", "HEAD", "--not", "--remotes"], dir).stdout.trim();
	if (dirty || unpushed) console.error(`kept ${dir}: it has work that is not on the remote`);
	else run("git", ["worktree", "remove", dir]);
}
