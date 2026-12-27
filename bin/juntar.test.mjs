import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * `juntar` runs the real command against a real remote with pull request refs.
 * What has to break if the script is wrong:
 * - a pull request that conflicts stops the ones after it, or leaves the merge half done;
 * - a joined pull request's head is not in the branch, so GitHub never marks it merged;
 * - it joins onto the landing branch itself, or over uncommitted work;
 * - a reference that does not exist passes as joined.
 */
const SCRIPT = fileURLToPath(new URL("./juntar.mjs", import.meta.url));
let base, wt;
const git = (cwd, ...a) => {
	const r = spawnSync("git", a, { cwd, encoding: "utf8" });
	assert.equal(r.status, 0, `git ${a.join(" ")}: ${r.stderr}`);
	return r.stdout.trim();
};
const juntar = (...a) => {
	const r = spawnSync("node", [SCRIPT, ...a], { cwd: wt, encoding: "utf8" });
	return { status: r.status, stderr: r.stderr, out: r.stdout ? JSON.parse(r.stdout) : null };
};

before(() => {
	base = mkdtempSync(join(tmpdir(), "juntar-"));
	const remote = join(base, "remote.git"), author = join(base, "author");
	wt = join(base, "wt");
	git(base, "init", "-q", "--bare", "-b", "main", remote);
	git(base, "clone", "-q", remote, author);
	for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"]]) git(author, "config", k, v);
	const commit = (file, text) => {
		writeFileSync(join(author, file), text);
		git(author, "add", "-A");
		git(author, "commit", "-qm", `change ${file}`);
	};
	git(author, "checkout", "-q", "-B", "main");
	commit("shared.txt", "base\n");
	git(author, "push", "-q", "origin", "main", "main:preview");
	for (const [n, file, text] of [[1, "one.txt", "1\n"], [2, "shared.txt", "two\n"], [3, "shared.txt", "three\n"], [4, "four.txt", "4\n"]]) {
		git(author, "checkout", "-q", "-B", `pr${n}`, "origin/preview");
		commit(file, text);
		git(author, "push", "-q", "origin", `pr${n}:refs/pull/${n}/head`, ...(n === 4 ? ["pr4"] : []));
	}
	git(base, "clone", "-q", "-b", "preview", remote, wt);
	for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"]]) git(wt, "config", k, v);
});
after(() => rmSync(base, { recursive: true, force: true }));

test("refuses the landing branch", () => {
	const r = juntar("1");
	assert.equal(r.status, 2);
	assert.match(r.stderr, /preview/);
});

test("joins what merges, leaves out what conflicts, and goes on with the rest", () => {
	git(wt, "checkout", "-q", "-b", "chore-joined");
	const r = juntar("1", "2", "3", "pr4", "99");
	assert.equal(r.status, 1);
	assert.deepEqual(r.out.juntados, ["1", "2", "pr4"]);
	assert.deepEqual(r.out.afuera, [
		{ ref: "3", motivo: "conflicto", archivos: ["shared.txt"] },
		{ ref: "99", motivo: "no existe en origin" },
	]);
	assert.equal(git(wt, "status", "--porcelain"), "");
	assert.equal(readFileSync(join(wt, "shared.txt"), "utf8"), "two\n");
	for (const n of [1, 2]) {
		git(wt, "fetch", "-q", "origin", `refs/pull/${n}/head`);
		git(wt, "merge-base", "--is-ancestor", "FETCH_HEAD", "HEAD");
	}
});

test("a second run joins nothing again", () => {
	const head = git(wt, "rev-parse", "HEAD");
	const r = juntar("1", "2", "pr4");
	assert.equal(r.status, 0);
	assert.deepEqual(r.out.yaEstaban, ["1", "2", "pr4"]);
	assert.equal(git(wt, "rev-parse", "HEAD"), head);
});

test("refuses uncommitted work", () => {
	writeFileSync(join(wt, "one.txt"), "mine\n");
	const r = juntar("3");
	assert.equal(r.status, 2);
	assert.equal(readFileSync(join(wt, "one.txt"), "utf8"), "mine\n");
});
