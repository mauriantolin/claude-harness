#!/usr/bin/env node
// juntar: pull requests that are ready, on one branch, so the full verification and the CI run once for
// all of them instead of once each.
//   juntar <pr|branch>...     from a clean worktree on a new branch of the landing branch
// Each one goes in with a merge commit: its own commits reach the landing branch, and GitHub marks its
// pull request as merged. One that conflicts stays out and the rest go on.
// One JSON line; exit 0 all in, 1 something stayed out, 2 it could not start.
import { git, landing, rootOf, sh } from "./lib/repo.mjs";

const refs = process.argv.slice(2);
const root = rootOf(process.cwd());
const refuse = (why) => {
	console.error(`juntar: ${why}`);
	process.exit(2);
};
if (!refs.length) refuse("usage: juntar <pr|branch>...");
if (!root) refuse("not a git repository");
if (sh("git", ["fetch", "-q", "origin"], { cwd: root }).status !== 0) refuse("could not fetch origin");
const base = landing(root);
const rama = git(root, "branch", "--show-current");
if (!rama || [base, "main", "master"].includes(rama)) refuse(`${rama || "a detached HEAD"} is not a branch to join on: make one from origin/${base}`);
if (git(root, "status", "--porcelain", "--untracked-files=no")) refuse("the worktree has uncommitted work");

const out = { rama, base, juntados: [], yaEstaban: [], afuera: [] };
for (const ref of refs) {
	const from = /^\d+$/.test(ref) ? `refs/pull/${ref}/head` : `refs/heads/${ref}`;
	if (sh("git", ["fetch", "-q", "origin", from], { cwd: root }).status !== 0) {
		out.afuera.push({ ref, motivo: "no existe en origin" });
		continue;
	}
	const sha = git(root, "rev-parse", "FETCH_HEAD");
	if (git(root, "merge-base", "--is-ancestor", sha, "HEAD") !== null) {
		out.yaEstaban.push(ref);
		continue;
	}
	const name = /^\d+$/.test(ref) ? `pull request #${ref}` : `branch '${ref}'`;
	const r = sh("git", ["merge", "-q", "--no-ff", "-m", `Merge ${name} into ${rama}`, sha], { cwd: root });
	if (r.status === 0) {
		out.juntados.push(ref);
		continue;
	}
	const archivos = (git(root, "diff", "--name-only", "--diff-filter=U") ?? "").split("\n").filter(Boolean);
	sh("git", ["merge", "--abort"], { cwd: root });
	out.afuera.push(archivos.length ? { ref, motivo: "conflicto", archivos } : { ref, motivo: `${r.stderr || r.stdout}`.trim().slice(-300) });
}
console.log(JSON.stringify(out));
process.exitCode = out.afuera.length ? 1 : 0;
