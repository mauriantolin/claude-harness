#!/usr/bin/env node
// ci-wait: one blocking wait for CI, in place of polling. Prints one line and exits with the result.
//   ci-wait <pr-number|branch>    every check of the PR (gh pr checks --watch --fail-fast)
//   ci-wait <sha>                 every workflow run of that commit (gh run watch --exit-status)
// Exit 0 all green, 1 something failed, 2 usage or nothing to wait for. Run it with
// run_in_background: the session is woken when it ends and reads one line, not a stream.
import { ghJson, gh, rollup, rootOf } from "./lib/repo.mjs";

function main() {
	const arg = process.argv[2];
	if (!arg) {
		console.error("usage: ci-wait <pr-number|branch|sha>");
		return 2;
	}
	const root = rootOf(process.cwd());
	const quiet = { stdio: ["ignore", "ignore", "ignore"], timeout: 3 * 3600_000 };

	if (/^[0-9a-f]{7,40}$/.test(arg)) {
		const runs = ghJson(root, ["run", "list", "--commit", arg, "--json", "databaseId,workflowName", "-L", "50"]) ?? [];
		if (!runs.length) {
			console.log(`ci-wait ${arg}: no workflow runs for this commit yet`);
			return 2;
		}
		const failed = runs.filter((r) => gh(root, ["run", "watch", String(r.databaseId), "--exit-status", "--interval", "20"], quiet).status !== 0).map((r) => r.workflowName);
		console.log(`ci-wait ${arg}: ${runs.length - failed.length}/${runs.length} runs green${failed.length ? `; failed: ${failed.join(", ")}` : ""}`);
		return failed.length ? 1 : 0;
	}

	gh(root, ["pr", "checks", arg, "--watch", "--fail-fast", "--interval", "20"], quiet);
	const pr = ghJson(root, ["pr", "view", arg, "--json", "number,headRefOid,statusCheckRollup"]);
	if (!pr) {
		console.log(`ci-wait ${arg}: no PR found`);
		return 2;
	}
	const c = rollup(pr.statusCheckRollup);
	console.log(`ci-wait #${pr.number} @${pr.headRefOid.slice(0, 9)}: ${c.pass} pass${c.fail ? `, failed: ${c.failed.join(", ")}` : ""}${c.pending ? `, still running: ${c.running.join(", ")}` : ""}`);
	return c.fail ? 1 : c.pending ? 2 : 0;
}

// Not process.exit: right after console.log it drops the line when stdout is a pipe (a background run).
process.exitCode = main();
