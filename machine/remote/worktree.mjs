#!/usr/bin/env node
// WorktreeCreate and WorktreeRemove for the sessions of remote.sh. Claude's own worktree starts from
// the default branch and has no dependencies; a work branch starts from the integration branch and has
// to be able to push. The repository's `scripts/wt.mjs <slug>` does that where it exists; elsewhere this
// does, from WT_BASE (origin/<branch>, default origin/HEAD) on the branch WT_PREFIX<slug>.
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
	const dir = join(process.env.WT_DIR || join(homedir(), "wt"), slug);
	const step = (cmd, args, cwd = main) => {
		const r = run(cmd, args, cwd);
		process.stderr.write(r.stdout ?? "");
		if (r.status !== 0) {
			console.error(`${cmd} ${args.join(" ")} failed in ${cwd}`);
			process.exit(1);
		}
		return r.stdout.trim();
	};
	if (existsSync(join(main, "scripts/wt.mjs"))) step("node", ["scripts/wt.mjs", slug]);
	else {
		const base = process.env.WT_BASE || step("git", ["rev-parse", "--abbrev-ref", "origin/HEAD"]);
		const branch = `${process.env.WT_PREFIX ?? ""}${slug}`;
		if (!existsSync(dir)) {
			step("git", ["fetch", "--quiet", "origin", base.replace(/^origin\//, "")]);
			const exists = run("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).status === 0;
			step("git", ["worktree", "add", "-q", ...(exists ? [dir, branch] : ["--no-track", dir, "-b", branch, base])]);
		} else if (step("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], dir) !== join(main, ".git")) {
			console.error(`${dir} belongs to another repository`);
			process.exit(1);
		}
		if (existsSync(join(dir, "pnpm-lock.yaml"))) step("pnpm", ["install", "--frozen-lockfile", "--prefer-offline"], dir);
	}
	console.log(dir);
} else {
	const dir = input.worktree_path;
	const dirty = run("git", ["status", "--porcelain"], dir).stdout.trim();
	const unpushed = run("git", ["log", "--oneline", "HEAD", "--not", "--remotes"], dir).stdout.trim();
	if (dirty || unpushed) console.error(`kept ${dir}: it has work that is not on the remote`);
	else run("git", ["worktree", "remove", dir]);
}
