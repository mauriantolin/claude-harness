// The events a delivery waits on (`esperando: <evento> <id>` of a repository's hecho.sh), looked up once.
// Read by `esperar` (one session's own wait) and `despertador` (every Orca session's).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ghJson, rollup, sh } from "./repo.mjs";

// null while the event is still pending; otherwise one line saying how it settled.
export function settled(req) {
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
		return existsSync(lease) && sh(lease, ["status"], { cwd: root }).status === 0 ? `lease libre` : null;
	}
	if (evento === "gate") {
		const r = sh("orca", ["orchestration", "gate-list", "--json"]);
		const gates = JSON.parse(r.stdout || "{}");
		const g = (gates.gates ?? gates.result ?? gates ?? []).find?.((x) => x.id === id || x.gateId === id);
		return g && g.status !== "pending" ? `gate ${id}: ${g.resolution ?? g.status}` : null;
	}
	return Date.now() - Date.parse(req.ts) > 30 * 60_000 ? `${evento} ${id}: pasaron 30 min, revisalo` : null;
}
