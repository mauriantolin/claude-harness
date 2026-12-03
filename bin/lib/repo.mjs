// What the harness commands share about a git repository: its root, the perfil that authenticates
// its gh (read from the clone's credential helper, which `perfil <name> git` writes), and gh run
// through that perfil.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: "utf8", ...opts });
export const git = (cwd, ...args) => {
	const r = sh("git", args, { cwd });
	return r.status === 0 ? r.stdout.trim() : null;
};
export const rootOf = (cwd) => git(cwd, "rev-parse", "--show-toplevel");

// A repository's own verdict on a delivery (.agents/hecho.sh): exit 0 hecho, 10 `siguiente: …`,
// 20 `esperando: <evento> <id>`, anything else an error. null when the repository has none.
export function hecho(root, rama) {
	const script = join(root, ".agents", "hecho.sh");
	if (!existsSync(script)) return null;
	const r = sh("bash", [script, rama], { cwd: root, timeout: 80_000 });
	const said = `${r.stdout ?? ""}`.trim();
	const estado = { 0: "hecho", 10: "siguiente", 20: "esperando" }[r.status] ?? "error";
	const linea = estado === "error" ? (r.stderr || said || `exit ${r.status}`).trim() : (new RegExp(`^${estado}:.*$`, "m").exec(said)?.[0] ?? said);
	return { estado, linea, status: r.status };
}

export function perfilOf(root) {
	const helper = git(root, "config", "--get-all", "credential.https://github.com.helper") ?? "";
	return /perfil(?:\.mjs")?\s+(\S+)\s+--/.exec(helper)?.[1] ?? null;
}

// gh in the repository's perfil; { status, stdout, stderr }.
export function gh(root, args, opts = {}) {
	const p = root && perfilOf(root);
	return p ? sh("perfil", [p, "--", "gh", ...args], { cwd: root, ...opts }) : sh("gh", args, { cwd: root ?? process.cwd(), ...opts });
}
export const ghJson = (root, args) => {
	const r = gh(root, args);
	try {
		return r.status === 0 ? JSON.parse(r.stdout) : null;
	} catch {
		return null;
	}
};

// The branch deliveries land on before main: preprod, else preview, else the remote's default.
export function landing(root) {
	for (const b of ["preprod", "preview"]) if (git(root, "rev-parse", "--verify", "-q", `origin/${b}`)) return b;
	return (git(root, "symbolic-ref", "--short", "refs/remotes/origin/HEAD") ?? "origin/main").replace(/^origin\//, "");
}

// A PR's checks reduced to counts and the names of the ones that failed or are still running. A check
// that ran more than once on the head (a rerun, a draft run then a ready run) counts by its latest run.
export function rollup(checks) {
	const c = { pass: 0, fail: 0, pending: 0, skip: 0, failed: [], running: [] };
	const latest = new Map();
	const at = (k) => k.startedAt ?? k.createdAt ?? "";
	for (const k of checks ?? []) {
		const name = k.name ?? k.context;
		if (!latest.has(name) || at(k) >= at(latest.get(name))) latest.set(name, k);
	}
	for (const k of latest.values()) {
		const s = (k.bucket ?? k.conclusion ?? k.state ?? k.status ?? "").toLowerCase();
		if (/pass|success|neutral/.test(s)) c.pass++;
		else if (/skip/.test(s)) c.skip++;
		else if (/fail|error|cancel|timed_out|action_required/.test(s)) (c.fail++, c.failed.push(k.name ?? k.context));
		else (c.pending++, c.running.push(k.name ?? k.context));
	}
	return c;
}
