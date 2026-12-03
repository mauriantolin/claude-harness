#!/usr/bin/env node
// ci-wait: one blocking wait for CI, in place of polling. Prints one line and exits with the result.
//   ci-wait <pr-number|branch>    the newest run of each workflow on the PR's head, then its checks
//   ci-wait <sha>                 the newest run of each workflow on that commit
//   ci-wait <run-id>              that one run (a number of 8 digits or more)
// A run that has not started yet (right after a push or `gh pr ready`) is waited for up to 3 minutes;
// an older run of the same workflow on the same commit never decides the result.
// Exit 0 all green, 1 something failed, 2 usage or nothing to wait for. Run it with
// run_in_background: the session is woken when it ends and reads one line, not a stream.
import { ghJson, gh, rollup, rootOf } from "./lib/repo.mjs";

const quiet = { stdio: ["ignore", "ignore", "ignore"], timeout: 3 * 3600_000 };
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const watch = (root, id) => gh(root, ["run", "watch", String(id), "--exit-status", "--interval", "20"], quiet).status === 0;

// Newest first from gh; the first run of each workflow is the one that counts.
function newestRuns(root, sha) {
	for (let waited = 0; ; waited += 15_000) {
		const runs = ghJson(root, ["run", "list", "--commit", sha, "--json", "databaseId,workflowName", "-L", "50"]) ?? [];
		const seen = new Set();
		const newest = runs.filter((r) => !seen.has(r.workflowName) && seen.add(r.workflowName));
		if (newest.length || waited >= 180_000) return newest;
		pause(15_000);
	}
}

// Workflows start at different moments (a push run, then the release the push triggers): after each
// round, the commit is listed again and a run not yet watched is watched too.
function watchAll(root, sha) {
	const done = new Map();
	for (;;) {
		const fresh = newestRuns(root, sha).filter((r) => done.get(r.workflowName)?.databaseId !== r.databaseId);
		if (!fresh.length) return [...done.values()];
		for (const r of fresh) done.set(r.workflowName, { ...r, green: watch(root, r.databaseId) });
		pause(20_000);
	}
}

function main() {
	const arg = process.argv[2];
	if (!arg) {
		console.error("usage: ci-wait <pr-number|branch|sha|run-id>");
		return 2;
	}
	const root = rootOf(process.cwd());

	if (/^\d{8,}$/.test(arg)) {
		const ok = watch(root, arg);
		console.log(`ci-wait run ${arg}: ${ok ? "green" : "failed"}`);
		return ok ? 0 : 1;
	}

	if (/^[0-9a-f]{7,40}$/.test(arg)) {
		const runs = watchAll(root, arg);
		if (!runs.length) {
			console.log(`ci-wait ${arg}: no workflow runs for this commit after 3 minutes`);
			return 2;
		}
		const failed = runs.filter((r) => !r.green).map((r) => r.workflowName);
		console.log(`ci-wait ${arg}: ${runs.length - failed.length}/${runs.length} runs green${failed.length ? `; failed: ${failed.join(", ")}` : ""}`);
		return failed.length ? 1 : 0;
	}

	const head = ghJson(root, ["pr", "view", arg, "--json", "headRefOid"]);
	if (!head) {
		console.log(`ci-wait ${arg}: no PR found`);
		return 2;
	}
	watchAll(root, head.headRefOid);
	const pr = ghJson(root, ["pr", "view", arg, "--json", "number,headRefOid,statusCheckRollup"]);
	const c = rollup(pr.statusCheckRollup);
	console.log(`ci-wait #${pr.number} @${pr.headRefOid.slice(0, 9)}: ${c.pass} pass${c.fail ? `, failed: ${c.failed.join(", ")}` : ""}${c.pending ? `, still running: ${c.running.join(", ")}` : ""}`);
	return c.fail ? 1 : c.pending ? 2 : 0;
}

// Not process.exit: right after console.log it drops the line when stdout is a pipe (a background run).
process.exitCode = main();
