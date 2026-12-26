// The harness's own state on this machine, and the log of what got in its way.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const STATE = process.env.HARNESS_STATE_DIR || join(homedir(), ".local/state/claude-harness");
const FILE = join(STATE, "problemas.jsonl");

export function problema(p) {
	mkdirSync(STATE, { recursive: true });
	appendFileSync(FILE, `${JSON.stringify({ ts: new Date().toISOString(), ...p })}\n`);
}
export function problemas(dias) {
	const since = Date.now() - dias * 86_400_000;
	if (!existsSync(FILE)) return [];
	return readFileSync(FILE, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((p) => Date.parse(p.ts) >= since);
}
