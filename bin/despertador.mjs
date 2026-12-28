#!/usr/bin/env node
// despertador: resumes the Orca sessions that stopped to wait (a session outside Orca runs `esperar`
// in the background instead). The Stop hook leaves one request per session
// in ~/.local/state/claude-harness/despertar/<session>.json when a repository's hecho.sh says
// `esperando: <ci|release|lease|gate> <id>`. Each run (no timer installs it; run it by hand) this looks once
// at each event, centrally, and when it settled types "seguí: …" into that session's Orca terminal.
// No session polls; one process does it for all of them.
//   despertador            one pass
//   despertador --lista    print the pending requests
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { settled } from "./lib/eventos.mjs";
import { sh } from "./lib/repo.mjs";
import { STATE } from "./lib/state.mjs";

const DIR = join(STATE, "despertar");
const DAY = 24 * 3600_000;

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
