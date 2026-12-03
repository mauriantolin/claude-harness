#!/usr/bin/env node
// despertador: resumes sessions that stopped to wait. The Stop hook leaves one request per session
// in ~/.local/state/claude-harness/despertar/<session>.json when a repository's hecho.sh says
// `esperando: <ci|release|lease|gate> <id>`. Every minute (a systemd --user timer) this looks once
// at each event, centrally, and when it settled types "seguí: …" into that session's Orca terminal.
// No session polls; one process does it for all of them.
//   despertador            one pass
//   despertador --lista    print the pending requests
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ghJson, rollup, sh } from "./lib/repo.mjs";

const DIR = join(process.env.HARNESS_STATE_DIR || join(homedir(), ".local/state/claude-harness"), "despertar");
const DAY = 24 * 3600_000;

// null while the event is still pending; otherwise one line saying how it settled.
function settled(req) {
	const { root, evento, id } = req;
	if (evento === "ci") {
		const pr = /^\d+$/.test(id) && ghJson(root, ["pr", "view", id, "--json", "statusCheckRollup"]);
		const checks = pr ? pr.statusCheckRollup : (ghJson(root, ["run", "list", "--commit", id, "--json", "status,conclusion,name", "-L", "50"]) ?? []).map((r) => ({ name: r.name, status: r.status === "completed" ? r.conclusion : r.status }));
		const c = rollup(checks);
		if (!checks?.length || c.pending) return null;
		return c.fail ? `CI de ${id} falló: ${c.failed.join(", ")}` : `CI de ${id} en verde`;
	}
	if (evento === "release") {
		const run = /^\d+$/.test(id) ? ghJson(root, ["run", "view", id, "--json", "status,conclusion"]) : (ghJson(root, ["run", "list", "--commit", id, "--workflow", "release.yml", "--json", "status,conclusion", "-L", "1"]) ?? [])[0];
		return run?.status === "completed" ? `release ${id}: ${run.conclusion}` : null;
	}
	if (evento === "lease") {
		const lease = join(root, ".agents", "lease");
		return existsSync(lease) && sh(lease, ["estado"], { cwd: root }).status === 0 ? `lease libre` : null;
	}
	if (evento === "gate") {
		const r = sh("orca", ["orchestration", "gate-list", "--json"]);
		const gates = JSON.parse(r.stdout || "{}");
		const g = (gates.gates ?? gates.result ?? gates ?? []).find?.((x) => x.id === id || x.gateId === id);
		return g && g.status !== "pending" ? `gate ${id}: ${g.resolution ?? g.status}` : null;
	}
	return Date.now() - Date.parse(req.ts) > 30 * 60_000 ? `${evento} ${id}: pasaron 30 min, revisalo` : null;
}

const requests = existsSync(DIR) ? readdirSync(DIR).filter((f) => f.endsWith(".json")) : [];
for (const f of requests) {
	const path = join(DIR, f);
	let req;
	try {
		req = JSON.parse(readFileSync(path, "utf8"));
	} catch {
		rmSync(path, { force: true });
		continue;
	}
	if (process.argv.includes("--lista")) {
		console.log(`${req.rama}\t${req.evento} ${req.id}\t${req.terminal ?? "sin terminal"}\t${req.ts}`);
		continue;
	}
	if (Date.now() - Date.parse(req.ts) > DAY) {
		rmSync(path, { force: true });
		console.log(`vencido ${f}`);
		continue;
	}
	let line;
	try {
		line = settled(req);
	} catch {
		line = null;
	}
	if (!line) continue;
	if (req.terminal) {
		const sent = sh("orca", ["terminal", "send", "--terminal", req.terminal, "--text", `seguí: ${line}. Corré .agents/hecho.sh y hacé lo que diga.`, "--enter"]);
		if (sent.status !== 0) {
			console.log(`no pude despertar ${req.terminal}: ${(sent.stderr || sent.stdout).trim()}`);
			continue;
		}
	}
	rmSync(path, { force: true });
	console.log(`${req.terminal ? "desperté" : "resuelto, sin terminal:"} ${req.rama}: ${line}`);
}
