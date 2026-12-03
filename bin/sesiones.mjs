#!/usr/bin/env node
// sesiones: what the last days of Claude Code sessions cost and where the harness let turns go to
// waste, measured from the transcripts, against the targets the harness is held to.
//   sesiones [--dias 7] [--proyecto <regex over the transcript path>] [--out file.md] [--json]
// Reads every transcript of ~/.claude/projects and of each Orca profile, subagents included.
import { createReadStream, existsSync, mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const arg = (k, d) => {
	const i = process.argv.indexOf(k);
	return i > 0 ? process.argv[i + 1] : d;
};
const DIAS = Number(arg("--dias", 7));
const since = Date.now() - DIAS * 86400_000;
const H = homedir();
const orca = join(H, ".config/orca/claude-profiles");
// Most Orca profiles link their projects/ to ~/.claude/projects: each directory is read once.
const projectDirs = [...new Set([join(H, ".claude/projects"), ...(existsSync(orca) ? readdirSync(orca).map((p) => join(orca, p, "home/projects")) : [])].filter(existsSync).map((d) => realpathSync(d)))];

function* jsonl(dir, depth = 0) {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const p = join(dir, e.name);
		if (e.isDirectory() && depth < 4) yield* jsonl(p, depth + 1);
		else if (e.isFile() && e.name.endsWith(".jsonl") && statSync(p).mtimeMs >= since) yield p;
	}
}
const only = arg("--proyecto") && new RegExp(arg("--proyecto"));
const files = [...new Set(projectDirs.flatMap((d) => [...jsonl(d)]))].filter((f) => !only || only.test(f));

const NUDGE = /^\s*(x?continu[aá]|segu[ií]|y\??|dale|mandale|fijate( ahora)?|s[ií]|ok continua)\s*[.!?]*\s*$/i;
const POLL = /\bgh\s+(?:pr\s+(?:checks|view)|run\s+(?:list|view)|api\s+\S*(?:runs|statuses|check))/;
const SLEEP = /(?:^|[;&|\s])sleep\s+\d/;
const BASH_EDIT = /open\([^)]*,\s*['"][wa]['"]\)\.write|write_text\(|\bsed\s+-[a-zA-Z]*i|\bperl\s+-[a-zA-Z]*i|(?:cat|tee)\s*>?\s*\S+\s*<<|\btee\s+\S+\s*<</;
const m = { tokens: 0, ctx: [], prefijo: [], largas: 0, compact: 0, poll: 0, sleep: 0, send: 0, edits: 0, bashEdits: 0, stop: 0, route: 0, nudges: 0, imagenes: 0, sesiones: 0 };

for (const f of files) {
	const sub = f.includes("/subagents/");
	let first = null;
	let last = null;
	let firstCtx = true;
	const rl = createInterface({ input: createReadStream(f), crlfDelay: Infinity });
	for await (const line of rl) {
		let e;
		try {
			e = JSON.parse(line);
		} catch {
			continue;
		}
		if (e.timestamp) (first ??= e.timestamp), (last = e.timestamp);
		if (!e.timestamp || Date.parse(e.timestamp) < since) continue;
		if (e.type === "system" && e.subtype === "compact_boundary") m.compact++;
		const msg = e.message ?? {};
		if (e.type === "assistant") {
			const u = msg.usage ?? {};
			const ctx = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
			if (ctx) {
				m.tokens += ctx + (u.output_tokens ?? 0);
				m.ctx.push(ctx);
				if (firstCtx && !sub) m.prefijo.push(ctx);
				firstCtx = false;
			}
			for (const b of msg.content ?? []) {
				if (b?.type !== "tool_use") continue;
				if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(b.name)) m.edits++;
				if (b.name === "SendMessage") m.send++;
				if (b.name === "Bash") {
					const c = b.input?.command ?? "";
					if (POLL.test(c) && !/--watch|run\s+watch/.test(c)) m.poll++;
					if (SLEEP.test(c)) m.sleep++;
					if (BASH_EDIT.test(c)) m.bashEdits++;
				}
			}
		} else if (e.type === "user" && !sub) {
			const c = msg.content;
			const texts = typeof c === "string" ? [c] : [];
			for (const b of Array.isArray(c) ? c : []) {
				if (b?.type === "text") texts.push(b.text);
				if (b?.type === "tool_result") {
					const body = JSON.stringify(b.content ?? "");
					if (b.is_error && body.includes("route-guard")) m.route++;
					for (const x of Array.isArray(b.content) ? b.content : []) if (x?.type === "image") m.imagenes += (x.source?.data ?? "").length * 0.75;
				}
			}
			for (const t of texts) {
				if (/Stop hook (?:feedback|blocking)/.test(t)) m.stop++;
				else if (!e.isMeta && !t.startsWith("<") && NUDGE.test(t)) m.nudges++;
			}
		}
	}
	if (!sub && first) {
		m.sesiones++;
		if (Date.parse(last) - Date.parse(first) > 86400_000) m.largas++;
	}
}

const pct = (a, p) => {
	if (!a.length) return 0;
	const s = [...a].sort((x, y) => x - y);
	return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const k = (n) => `${Math.round(n / 1000)}k`;
const semana = (n) => (n * 7) / DIAS;
const rows = [
	["Tokens por semana", `${(semana(m.tokens) / 1e6).toFixed(0)} M`, "≤ 2.000 M", semana(m.tokens) <= 2e9],
	["Contexto por turno p50 / p99", `${k(pct(m.ctx, 50))} / ${k(pct(m.ctx, 99))}`, "≤ 60k / ≤ 120k", pct(m.ctx, 50) <= 60e3 && pct(m.ctx, 99) <= 120e3],
	["Prefijo fijo (mediana del primer turno)", k(pct(m.prefijo, 50)), "≤ 25k", pct(m.prefijo, 50) <= 25e3],
	["Sesiones de más de 24 h", `${m.largas} de ${m.sesiones}`, "0", m.largas === 0],
	["Compactaciones", m.compact, "0", m.compact === 0],
	["Polls de CI + sleep", `${m.poll} + ${m.sleep}`, "0", m.poll + m.sleep === 0],
	["SendMessage", m.send, "0", m.send === 0],
	["Ediciones por Bash", `${Math.round((100 * m.bashEdits) / Math.max(1, m.bashEdits + m.edits))} %`, "0 %", m.bashEdits === 0],
	["Re-entradas del Stop", m.stop, "< 20", m.stop < 20],
	["Bloqueos de route-guard", m.route, "0", m.route === 0],
	["Empujones del usuario", m.nudges, "0", m.nudges === 0],
	["Bytes de imágenes leídas", `${(m.imagenes / 1e6).toFixed(1)} MB`, "< 3 MB", m.imagenes < 3e6],
];
if (process.argv.includes("--json")) {
	console.log(JSON.stringify({ dias: DIAS, archivos: files.length, ...m, ctx: undefined, prefijo: undefined, ctxP50: pct(m.ctx, 50), ctxP99: pct(m.ctx, 99), prefijoP50: pct(m.prefijo, 50) }));
} else {
	const md = `# Sesiones, últimos ${DIAS} días (${new Date().toISOString().slice(0, 10)})\n\n${files.length} transcripts, ${m.sesiones} sesiones.\n\n| Métrica | Medido | Meta | |\n|---|---|---|---|\n${rows.map(([a, b, c, ok]) => `| ${a} | ${b} | ${c} | ${ok ? "ok" : "**no**"} |`).join("\n")}\n`;
	const out = arg("--out");
	if (out) {
		mkdirSync(dirname(out), { recursive: true });
		writeFileSync(out, md);
	}
	process.stdout.write(md);
}
