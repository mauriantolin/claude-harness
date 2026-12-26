#!/usr/bin/env node
// esperar: one blocking wait for an event hecho.sh names, for a session outside Orca. Run it with
// run_in_background: the session is woken when it ends and reads one line.
//   esperar <ci|release|lease|gate> <id>
// Exit 0 when the event settled (the line says how), 1 after 3 hours, 2 usage.
import { settled } from "./lib/eventos.mjs";
import { rootOf } from "./lib/repo.mjs";

const [evento, id] = process.argv.slice(2);
if (!evento || !id) {
	console.error("usage: esperar <ci|release|lease|gate> <id>");
	process.exit(2);
}
const EVERY = Number(process.env.ESPERAR_MS) || 30_000;
const req = { root: rootOf(process.cwd()), evento, id, ts: new Date().toISOString() };
let line = null;
for (const end = Date.now() + 3 * 3600_000; Date.now() < end && !line; ) {
	try {
		line = settled(req);
	} catch {}
	if (!line) await new Promise((r) => setTimeout(r, EVERY));
}
console.log(line ? `${line}. Run .agents/hecho.sh and do what it says.` : `${evento} ${id}: still pending after 3 hours`);
process.exitCode = line ? 0 : 1;
