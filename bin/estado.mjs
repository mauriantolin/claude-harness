#!/usr/bin/env node
// estado: where this checkout's delivery stands, as one JSON line, so an agent reads it in one call
// instead of git fetch + git log + gh pr view + gh pr checks every round.
//   estado [dir]
import { existsSync } from "node:fs";
import { join } from "node:path";
import { gh, ghJson, git, hecho, landing, rollup, rootOf, sh } from "./lib/repo.mjs";

const root = rootOf(process.argv[2] ?? process.cwd());
if (!root) {
	console.log(JSON.stringify({ error: "not a git repository" }));
	process.exit(1);
}
git(root, "fetch", "-q", "origin");
const rama = git(root, "rev-parse", "--abbrev-ref", "HEAD");
const base = landing(root);
const pr = ghJson(root, ["pr", "view", "--json", "number,state,isDraft,baseRefName,headRefOid,statusCheckRollup"]);
const checks = pr ? rollup(pr.statusCheckRollup) : null;
const lease = join(root, ".agents", "lease");
const out = {
	repo: (git(root, "remote", "get-url", "origin") ?? "").replace(/^.*github\.com[:/]|\.git$/g, ""),
	rama,
	head: git(root, "rev-parse", "--short", "HEAD"),
	base,
	baseSha: git(root, "rev-parse", "--short", `origin/${base}`),
	detras: Number(git(root, "rev-list", "--count", `HEAD..origin/${base}`) ?? 0),
	adelante: Number(git(root, "rev-list", "--count", `origin/${base}..HEAD`) ?? 0),
	enBase: rama === base || git(root, "merge-base", "--is-ancestor", "HEAD", `origin/${base}`) !== null,
	sucios: (git(root, "status", "--porcelain") ?? "").split("\n").filter(Boolean).length,
	pr: pr && { numero: pr.number, estado: pr.state, borrador: pr.isDraft, contra: pr.baseRefName, alDia: pr.headRefOid?.startsWith(git(root, "rev-parse", "HEAD") ?? "-") ?? false },
	ci: checks && { pasan: checks.pass, fallan: checks.failed, corren: checks.running },
	lease: existsSync(lease) ? (sh(lease, ["estado"], { cwd: root }).stdout || "").trim() || null : null,
	contrato: existsSync(join(root, ".agents", "verify", "contract.md")),
	hecho: rama === base ? null : hecho(root, rama),
};
if (!pr && gh(root, ["auth", "status"]).status !== 0) out.gh = "sin sesión: perfil <nombre> login gh";
console.log(JSON.stringify(out));
