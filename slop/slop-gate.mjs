#!/usr/bin/env node
/**
 * The deterministic anti-slop gate. No model judges it; it fails only on slop the change adds.
 * A repository vendors this folder as scripts/slop/ (CI has no claude-harness) next to its config.json.
 *
 *   node scripts/slop/slop-gate.mjs [--base <ref>]   new findings in the files the change touches
 *   node scripts/slop/slop-gate.mjs --prune          drop baseline entries that no longer exist
 *   node scripts/slop/slop-gate.mjs --init           first baseline from the whole tree (only when none exists)
 *
 * Tools, each enabled in config.json `tools`:
 *   ast-grep  rules/: `as any`, `as unknown as`, a catch that swallows, env defaults, `export *`,
 *             disables without a reason
 *   jscpd     copied blocks of code or SQL, migrations included
 *   knip      unused files, exports, types and dependencies
 *   squawk    dangerous Postgres in a migration the change adds
 *   ruff      Python: commented-out code, blind excepts, swallowed exceptions, unused arguments,
 *             prints, magic numbers (config.json python.ruffSelect)
 *   vulture   Python dead code at 80 % confidence or more
 *   depcruise import cycles (the repository's .dependency-cruiser config)
 *
 * A finding is keyed by tool, rule, file and its normalized text, so it survives line moves. The
 * baseline is the slop the tree had when the gate was adopted and may only shrink: the gate fails when
 * it holds a key the merge base's baseline did not.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: HERE, encoding: "utf8" }).trim();
const CONFIG = JSON.parse(readFileSync(join(HERE, "config.json"), "utf8"));
const BASELINE = join(HERE, "baseline.json");
const REL_BASELINE = relative(ROOT, BASELINE);
const bin = (name) => join(ROOT, "node_modules", ".bin", name);

const args = process.argv.slice(2);
const at = args.indexOf("--base");
const baseRef = at >= 0 && args[at + 1] ? args[at + 1] : CONFIG.base;

const git = (...a) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8" }).trim();
// A tool that cannot start is a failed gate, never an empty result.
const run = (cmd, a) => {
	const r = spawnSync(cmd, a, { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
	if (r.error) throw new Error(`${cmd} could not run (${r.error.code ?? r.error.message}); install it or drop its tool from config.json`);
	return r;
};
const normalize = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
const keyOf = (f) => `${f.tool}|${f.rule}|${f.file}|${normalize(f.text)}`;
const IGNORE = CONFIG.ignore.map((p) => new RegExp(p));
const inScope = (file) => CONFIG.roots.some((r) => file.startsWith(`${r}/`)) && !IGNORE.some((p) => p.test(file));

function changedFiles() {
	const mergeBase = git("merge-base", baseRef, "HEAD");
	const names = new Set([
		...git("diff", "--name-only", "--diff-filter=AMR", mergeBase).split("\n"),
		...git("ls-files", "--others", "--exclude-standard").split("\n"),
	]);
	return { mergeBase, files: [...names].filter((f) => f && existsSync(join(ROOT, f))) };
}

// `files` null means the whole tree (--init, --prune).
function astGrep(files) {
	const targets = files ? files.filter((f) => /\.[mc]?tsx?$/.test(f) && inScope(f)) : CONFIG.roots;
	if (!targets.length) return [];
	const r = run(bin("ast-grep"), ["scan", "-c", join(HERE, "sgconfig.yml"), "--json=compact", ...targets]);
	return JSON.parse(r.stdout || "[]")
		.filter((m) => inScope(m.file))
		.map((m) => ({ tool: "ast-grep", rule: m.ruleId, file: m.file, line: m.range.start.line + 1, text: m.lines, message: m.message }));
}

function jscpd(files) {
	const out = mkdtempSync(join(tmpdir(), "slop-jscpd-"));
	try {
		run(bin("jscpd"), [".", "--pattern", `{${CONFIG.roots.join(",")}}/**/*.{ts,tsx,mts,mjs,js,sql}`, "--min-tokens", String(CONFIG.jscpd.minTokens),
			"--ignore", CONFIG.jscpd.ignore.join(","), "--reporters", "json", "--output", out, "--silent"]);
		const report = JSON.parse(readFileSync(join(out, "jscpd-report.json"), "utf8"));
		const touched = files && new Set(files);
		return report.duplicates
			.filter((d) => inScope(d.firstFile.name) && inScope(d.secondFile.name))
			.filter((d) => !touched || touched.has(d.firstFile.name) || touched.has(d.secondFile.name))
			.map((d) => {
				const [a, b] = [d.firstFile, d.secondFile].sort((x, y) => x.name.localeCompare(y.name));
				return { tool: "jscpd", rule: "duplicate", file: a.name, line: a.start, text: `${b.name} ${d.fragment}`, message: `${d.lines} lines identical to ${b.name}:${b.start}` };
			});
	} finally {
		rmSync(out, { recursive: true, force: true });
	}
}

const KNIP_KINDS = ["files", "exports", "types", "dependencies", "devDependencies", "unlisted", "binaries", "duplicates", "enumMembers"];
function knip(files) {
	const r = run(bin("knip"), ["--reporter", "json", "--no-progress", "--no-exit-code"]);
	const touched = files && new Set(files);
	const found = [];
	for (const issue of JSON.parse(r.stdout || '{"issues":[]}').issues) {
		if (!inScope(issue.file) && !issue.file.endsWith("package.json")) continue;
		if (touched && !touched.has(issue.file)) continue;
		for (const kind of KNIP_KINDS)
			for (const item of issue[kind] ?? []) {
				const name = Array.isArray(item) ? item.map((i) => i.name).join(",") : item.name;
				found.push({ tool: "knip", rule: kind, file: issue.file, line: item.line ?? 1, text: name, message: `unused ${kind}: ${name}` });
			}
	}
	return found;
}

function squawk(files) {
	const migrations = (files ?? []).filter((f) => new RegExp(CONFIG.migrations).test(f));
	if (!migrations.length) return [];
	const r = run(bin("squawk"), ["--reporter", "json", ...(CONFIG.squawk.exclude.length ? ["--exclude", CONFIG.squawk.exclude.join(",")] : []), ...migrations]);
	return JSON.parse(r.stdout || "[]").map((v) => ({ tool: "squawk", rule: v.rule_name, file: relative(ROOT, v.file), line: v.line, text: v.message, message: v.message }));
}

// Python, through uvx so no project needs them installed: config.json `python` { roots, ruffSelect }.
const pythonTargets = (files) =>
	files ? files.filter((f) => f.endsWith(".py") && CONFIG.python.roots.some((r) => f.startsWith(`${r}/`)) && !IGNORE.some((p) => p.test(f))) : CONFIG.python.roots;
const sourceLine = (file, line) => readFileSync(join(ROOT, file), "utf8").split("\n")[line - 1] ?? "";

function ruff(files) {
	const targets = pythonTargets(files);
	if (!targets.length) return [];
	const r = run("uvx", ["ruff", "check", "--no-cache", "--exit-zero", "--output-format", "json", "--select", CONFIG.python.ruffSelect.join(","), ...targets]);
	return JSON.parse(r.stdout || "[]").map((v) => {
		const file = relative(ROOT, v.filename);
		return { tool: "ruff", rule: v.code, file, line: v.location.row, text: sourceLine(file, v.location.row), message: v.message };
	});
}

function vulture(files) {
	const targets = pythonTargets(files);
	if (!targets.length) return [];
	const r = run("uvx", ["vulture", "--min-confidence", "80", ...targets]);
	return r.stdout
		.split("\n")
		.map((l) => /^(.+?):(\d+): (.+?) \(\d+% confidence\)$/.exec(l))
		.filter(Boolean)
		.map(([, file, line, message]) => ({ tool: "vulture", rule: "dead-code", file, line: Number(line), text: message, message }));
}

// Import cycles, with the repository's .dependency-cruiser.{js,cjs,mjs,json} (depcruise finds it).
function depcruise(files) {
	const r = run(bin("depcruise"), ["--config", "--output-type", "json", ...CONFIG.roots]);
	const touched = files && new Set(files);
	return (JSON.parse(r.stdout || '{"summary":{"violations":[]}}').summary.violations ?? [])
		.filter((v) => !touched || touched.has(v.from) || touched.has(v.to))
		.map((v) => ({ tool: "depcruise", rule: v.rule.name, file: v.from, line: 1, text: (v.cycle ?? [v.to]).map((c) => c.name ?? c).join(" > "), message: `${v.rule.name}: ${v.from} → ${v.to}` }));
}

const TOOLS = { "ast-grep": astGrep, jscpd, knip, squawk, ruff, vulture, depcruise };
const findings = (files) => CONFIG.tools.flatMap((name) => TOOLS[name](files));
const parseBaseline = (text) => new Set(JSON.parse(text).keys);
const writeBaseline = (keys) =>
	writeFileSync(BASELINE, `${JSON.stringify({ note: "Slop the tree had when the gate was adopted. It only shrinks (--prune).", keys: [...keys].sort() }, null, 2)}\n`);

function main() {
	if (args.includes("--init")) {
		if (existsSync(BASELINE)) return console.error(`slop-gate: ${REL_BASELINE} exists; --init only writes the first one`), 2;
		const keys = new Set(findings(null).map(keyOf));
		writeBaseline(keys);
		console.log(`slop-gate: baseline with ${keys.size} findings`);
		return 0;
	}
	const baseline = existsSync(BASELINE) ? parseBaseline(readFileSync(BASELINE, "utf8")) : new Set();
	if (args.includes("--prune")) {
		const live = new Set(findings(null).map(keyOf));
		const kept = [...baseline].filter((k) => live.has(k));
		writeBaseline(kept);
		console.log(`slop-gate: baseline ${baseline.size} → ${kept.length}`);
		return 0;
	}
	const { mergeBase, files } = changedFiles();
	const problems = [];
	const before = run("git", ["show", `${mergeBase}:${REL_BASELINE}`]);
	if (before.status === 0) {
		const old = parseBaseline(before.stdout);
		const grown = [...baseline].filter((k) => !old.has(k));
		if (grown.length) problems.push(`${REL_BASELINE} grew by ${grown.length} (it only shrinks; fix the slop instead): ${grown.slice(0, 3).join(" ; ")}`);
	}
	for (const f of findings(files)) if (!baseline.has(keyOf(f))) problems.push(`${f.file}:${f.line} [${f.tool}/${f.rule}] ${f.message}`);
	const summary = `against ${baseRef} (${files.length} files touched, baseline ${baseline.size})`;
	if (!problems.length) return console.log(`slop-gate: 0 new ${summary}`), 0;
	console.log(`slop-gate: ${problems.length} new ${summary}`);
	for (const p of problems) console.log(`  ${p}`);
	return 1;
}

try {
	process.exit(main());
} catch (e) {
	console.error(`slop-gate: ${e.message}`);
	process.exit(2);
}
