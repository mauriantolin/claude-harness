#!/usr/bin/env node
// coherencia: one rule, said once, that points at things that exist. Reads this harness and each
// repository given, and prints every contradiction it can decide without a model.
//   node machine/coherencia.mjs [repo...]     exit 1 if anything is inconsistent
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { problemas } from "../bin/lib/state.mjs";
import { parseRoutes } from "../hooks/harness.mjs";

const HARNESS = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");
const list = (d) => (existsSync(d) ? readdirSync(d) : []);
function walk(d, keep, out = []) {
	for (const e of list(d)) {
		if (["node_modules", ".git", "evidence", "artifacts", "knowledge", "untangle"].includes(e)) continue;
		const p = join(d, e);
		if (statSync(p).isDirectory()) walk(p, keep, out);
		else if (keep.test(p)) out.push(p);
	}
	return out;
}
// Prose only: a code block or a code span may quote what it forbids.
const prose = (s) => s.replace(/^```[\s\S]*?^```\s*$/gm, "").replace(/<!--[\s\S]*?-->/g, "");
const skillsOf = (root) => [join(root, ".claude/skills"), join(root, ".agents/skills")].flatMap(list);
const HARNESS_SKILLS = list(join(HARNESS, "skills"));

// What a text may no longer say, with what is true now.
const RETIRED = [
	[/bloquea(?:n)?\s+hasta\s+que[^.]*carg|blocked until its owner is loaded|no\s+deja\s+editar\s+una\s+ruta\s+sin\s+cargar/i, "the route hook hands the owner skill over; it does not block the edit"],
	[/lease`?\s*(?:estado|tomar|soltar)|lease estado\|tomar/i, "the lease commands are status, take and release"],
	[/plugin `?harness`?|harness@mauri-harness/i, "the harness is claude-harness, installed on the machine; the plugin is retired"],
	[/restore-repo-skills/i, "the SessionStart hook restores the locked skills"],
	[/\bhome-worker\b|\/mnt\/win\b/i, "the work machine is server-3 and it has no Windows clone"],
	[/^```comment-guard/m, "no hook reads a comment-guard block"],
	[/orca orchestration ask|stop for the human|par(?:á|ar) y pregunt/i, "work does not stop to ask: decide, write it down, go on"],
];
// An action the repository delegates cannot also ask for a yes.
const YES = /(?:pide[n]?|con|necesita[n]?)\s+(?:un|el|tu)\s+sí(?![\p{L}])|need(?:s)? the user'?s (?:word|yes)/iu;
const ACTION = {
	commit: /\bcommits?\b/i,
	push: /\bpush\b(?!\s+(?:crudo|directo))/i,
	pr: /\bPRs?\b/,
	"promote:preprod": /promote`?\s+(?:a\s+)?`?preprod/i,
	"promote:preview": /promote`?\s+(?:a\s+)?`?preview/i,
	"merge:preview": /merge\w*\s+a\s+`?preview/i,
	"migracion:preprod": /migraci[oó]n(?:es)?[^.;]*preprod|ensayo[^.;]*preprod/i,
};

export function autoridad(text) {
	const out = {};
	let key = null;
	for (const l of text.split("\n")) {
		const k = /^(\w+):\s*$/.exec(l);
		if (k) out[(key = k[1])] = [];
		const v = /^\s+-\s+(\S+)/.exec(l);
		if (v && key) out[key].push(v[1]);
	}
	return out;
}

export function repo(root) {
	const bad = [];
	const say = (f, why) => bad.push(`${relative(root, f) || basename(f)}: ${why}`);
	const docs = [join(root, "AGENTS.md"), join(root, "CLAUDE.md"), join(root, "REVIEW.md"), join(root, "README.md"), ...walk(join(root, ".agents"), /\.md$/).filter((f) => !/referencias|verify\/contract\.md/.test(f)), ...walk(join(root, ".claude/skills"), /\.md$/), ...walk(join(root, "docs/harness"), /\.md$/), ...["docs/deploy.md", "docs/ci.md", "docs/desarrollo.md", "docs/primera-vez.md"].map((f) => join(root, f))].filter(existsSync);
	const who = autoridad(read(join(root, ".agents/autoridad.yml")));
	const delegado = who.delegado ?? [];
	for (const a of delegado.filter((x) => (who.humano ?? []).includes(x))) say(join(root, ".agents/autoridad.yml"), `${a} is both delegado and humano`);

	for (const f of docs) {
		const text = read(f);
		for (const [re, now] of RETIRED) {
			const m = re.exec(text);
			if (m) say(f, `"${m[0].replace(/\s+/g, " ").slice(0, 60)}": ${now}`);
		}
		for (const sentence of prose(text).replace(/\n(?=\s*(?:[-*|]|\d+\.)\s)/g, "\u0000").split(/\u0000|\n\n|(?<=[.;:])\s+(?=[A-ZÁÉÍÓÚ`*¿])|;\s/)) {
			if (!YES.test(sentence) || /\bno pide/i.test(sentence)) continue;
			for (const a of delegado) if (ACTION[a]?.test(sentence)) say(f, `asks for a yes for ${a}, which .agents/autoridad.yml delegates: "${sentence.replace(/\s+/g, " ").trim().slice(0, 110)}"`);
		}
		for (const m of prose(text).matchAll(/\]\((?!https?:|mailto:|#|~|<)([^)\s#]+)(?:#[^)]*)?\)/g)) if (!existsSync(resolve(dirname(f), decodeURIComponent(m[1])))) say(f, `link to ${m[1]}, which does not exist`);
		for (const m of text.matchAll(/`(?:bash |node )?((?:scripts|\.agents|\.claude)\/[\w./-]+\.(?:mjs|sh|yml|json|md))`/g)) if (!existsSync(join(root, m[1])) && !/contract\.md|settings\.local|knowledge|evidence/.test(m[1])) say(f, `names ${m[1]}, which does not exist`);
	}

	const settings = join(root, ".claude/settings.json");
	for (const m of read(settings).matchAll(/\$CLAUDE_PROJECT_DIR\/([^"\\]+)/g)) if (!existsSync(join(root, m[1]))) say(settings, `a hook runs ${m[1]}, which does not exist, so it never checks anything`);

	const routing = join(root, ".agents/routing.md");
	const skills = new Set([...skillsOf(root), ...HARNESS_SKILLS]);
	for (const r of parseRoutes(read(routing))) for (const o of r.owners) if (!skills.has(o.split(":").pop())) say(routing, `${r.glob} is owned by ${o}, a skill that is not in the repository`);
	if (existsSync(join(root, ".agents/harness.md")))
		for (const f of ["autoridad.yml", "hecho.sh", "routing.md", "verify/check.sh", "verify/observe.sh", "verify/fresh.sh", "verify/doctor.sh"]) if (!existsSync(join(root, ".agents", f))) say(join(root, ".agents", f), "missing: the delivery cycle reads it");
	return [...new Set(bad)];
}

export function harness(root = HARNESS) {
	const bad = [];
	const readme = read(join(root, "README.md"));
	const hook = read(join(root, "hooks/harness.mjs"));
	const parts = (s) => [...new Set(s)].sort().join(" ");
	const used = parts([...hook.matchAll(/\bon\("([A-Z]+)"\)/g)].map((m) => m[1]));
	const said = parts((/HARNESS_<([A-Z|]+)>/.exec(readme)?.[1] ?? "").split("|"));
	if (used !== said) bad.push(`README.md: the HARNESS_ switches are ${used}, not ${said}`);
	for (const c of list(join(root, "bin")).filter((f) => /^[\w-]+\.mjs$/.test(f))) if (!readme.includes(`\`${basename(c, ".mjs")}`) && !readme.includes(`## ${basename(c, ".mjs")}`)) bad.push(`README.md: does not list the command ${basename(c, ".mjs")}`);
	const texts = walk(root, /\.(?:md|txt)$/).filter((f) => !/slop\/|ui-design-language|LICENSE/.test(f));
	const owned = list(join(root, "skills"));
	for (const s of owned) if (!readme.includes(`| \`${s}\``)) bad.push(`README.md: does not list the skill ${s}`);
	for (const f of texts) {
		const text = read(f);
		for (const m of text.matchAll(/Skill\(([\w-]+)\)/g)) if (!owned.includes(m[1])) bad.push(`${relative(root, f)}: Skill(${m[1]}) does not exist`);
		for (const [re, now] of RETIRED) {
			const m = re.exec(text);
			if (m) bad.push(`${relative(root, f)}: "${m[0].slice(0, 60)}": ${now}`);
		}
		for (const m of prose(text).matchAll(/\]\((?!https?:|mailto:|#|~|<)([^)\s#]+)(?:#[^)]*)?\)/g)) if (!existsSync(resolve(dirname(f), m[1]))) bad.push(`${relative(root, f)}: link to ${m[1]}, which does not exist`);
	}
	for (const m of read(join(root, "skills/gate/SKILL.md")).matchAll(/gate\.sh (\w+)/g)) if (!new RegExp(`^\\s*${m[1]}\\)|\\b${m[1]}\\b\\s*[|)]|cmd_${m[1]}\\b|^${m[1]}\\(\\)`, "m").test(read(join(root, "skills/gate/scripts/gate.sh")))) bad.push(`skills/gate/SKILL.md: gate.sh has no ${m[1]}`);
	return [...new Set(bad)];
}

// The machine's own instructions: the shared rules come from this harness, once.
export function machine(home = homedir()) {
	const f = join(home, ".claude/CLAUDE.md");
	const text = read(f);
	if (!text || text.includes("claude-harness/machine/CLAUDE.global.md")) return [];
	return [`${f}: does not import machine/CLAUDE.global.md, so its rules can drift from the shared ones`];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const repos = process.argv.slice(2);
	const found = repos.length ? repos.flatMap((r) => repo(resolve(r)).map((b) => `${basename(resolve(r))}/${b}`)) : [...harness(), ...machine()];
	for (const b of found) console.log(`✗ ${b}`);
	const hooks = problemas(7).filter((p) => p.tipo === "hook");
	if (!repos.length && hooks.length) console.log(`! a hook failed ${hooks.length} time(s) in the last 7 days: problema --dias 7`);
	console.log(found.length ? `${found.length} inconsistencies` : "coherent");
	process.exit(found.length ? 1 : 0);
}
