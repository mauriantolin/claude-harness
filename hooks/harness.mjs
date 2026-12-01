#!/usr/bin/env node
// The harness: one hook for every event, registered globally by machine/settings.mjs.
//   node hooks/harness.mjs <session|prompt|pre|post|stop>   (payload on stdin)
// It never throws at Claude Code: a broken payload or a bug ends in exit 0 with no output.
// HARNESS=off disables all of it (and HARNESS_<PART>=off one part: WORKFLOW, ROUTE, SECRETS,
// IMMUTABLE, FORMAT, VERIFY, UNTANGLE).

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const on = (part) => process.env.HARNESS !== "off" && process.env[`HARNESS_${part}`] !== "off";
const read = (f) => {
	try {
		return f ? readFileSync(f, "utf8") : "";
	} catch {
		return "";
	}
};
const git = (cwd, ...args) => {
	const r = spawnSync("git", args, { cwd, encoding: "utf8" });
	return r.status === 0 ? r.stdout.trim() : null;
};
const nearestDir = (p) => {
	let d = p;
	while (d !== "/" && !existsSync(d)) d = dirname(d);
	return statSync(d).isDirectory() ? d : dirname(d);
};
const roots = new Map();
const rootOf = (p) => {
	const d = nearestDir(p);
	if (!roots.has(d)) roots.set(d, git(d, "rev-parse", "--show-toplevel"));
	return roots.get(d);
};
const out = (event, extra) => process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: event, ...extra } })}\n`);
const deny = (reason) => out("PreToolUse", { permissionDecision: "deny", permissionDecisionReason: reason });

// The JSONL transcript as the tool calls that did not fail, in order: { name, input }. A call a hook
// denied (or that errored) changed nothing, so it is neither an edit nor a check.
export function toolUses(transcript) {
	const uses = [];
	const failed = new Set();
	for (const line of (transcript ?? "").split("\n")) {
		if (!line.includes('"tool_use"') && !line.includes('"is_error":true')) continue;
		try {
			for (const b of JSON.parse(line)?.message?.content ?? []) {
				if (b?.type === "tool_use") uses.push({ id: b.id, name: b.name, input: b.input ?? {} });
				if (b?.type === "tool_result" && b.is_error) failed.add(b.tool_use_id);
			}
		} catch {}
	}
	return uses.filter((u) => !failed.has(u.id));
}

const EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const DOC = /\.(?:md|mdx|txt|rst)$/i;
const isEdit = (u) => EDIT_TOOLS.has(u.name);
const editPath = (u) => u.input.file_path ?? u.input.notebook_path;
const isCodeEdit = (u) => isEdit(u) && typeof editPath(u) === "string" && !DOC.test(editPath(u));

// ---- session: the workflow, the repository's binding, Railly's knowledge root, locked skills.
function session(input) {
	const root = git(input.cwd || process.cwd(), "rev-parse", "--show-toplevel");
	if (root && existsSync(join(root, ".agents"))) {
		const k = join(root, ".agents", "knowledge");
		const markers = {
			"foundry/maturity.json": '{\n\t"schema_version": 1,\n\t"skills": {}\n}\n',
			".claude-plugin/marketplace.json": '{\n\t"name": "knowledge",\n\t"owner": { "name": "local" },\n\t"plugins": []\n}\n',
			"cases/.gitkeep": "",
			"foundry/runs/review-gate/.gitkeep": "",
		};
		for (const [p, body] of Object.entries(markers)) {
			const f = join(k, p);
			if (existsSync(f)) continue;
			mkdirSync(dirname(f), { recursive: true });
			writeFileSync(f, body);
		}
		if (process.env.CLAUDE_ENV_FILE) appendFileSync(process.env.CLAUDE_ENV_FILE, `export RAILLY_SKILLS_REPO='${k}'\n`);
	}
	if (root) restoreSkills(root);
	if (on("WORKFLOW")) out("SessionStart", { additionalContext: read(join(HERE, "workflow.md")).trim() });
}

// skills-lock.json declares a repository's external skills; restore the missing ones.
function restoreSkills(root) {
	const lock = read(join(root, "skills-lock.json"));
	if (!lock) return;
	let names = [];
	try {
		names = Object.keys(JSON.parse(lock).skills ?? {});
	} catch {
		return;
	}
	const missing = names.filter((s) => !existsSync(join(root, ".claude/skills", s)) && !existsSync(join(root, ".agents/skills", s, "SKILL.md")));
	if (missing.length) spawnSync("npx", ["--yes", "skills", "experimental_install"], { cwd: root, stdio: "ignore", timeout: 100_000 });
	const agents = join(root, ".agents/skills");
	if (!existsSync(agents)) return;
	mkdirSync(join(root, ".claude/skills"), { recursive: true });
	for (const s of readdirSync(agents)) {
		const dest = join(root, ".claude/skills", s);
		if (existsSync(join(agents, s, "SKILL.md")) && !existsSync(dest)) spawnSync("ln", ["-s", `../../.agents/skills/${s}`, dest]);
	}
}

// ---- prompt: one line per request keeps the classification from drifting in long sessions.
function prompt(input) {
	if (!on("WORKFLOW")) return;
	const root = git(input.cwd || process.cwd(), "rev-parse", "--show-toplevel");
	let line = "[harness] Start your reply with `[type]` from the workflow table, as text before any tool call, then follow that row.";
	if (root && existsSync(join(root, ".agents", "harness.md")))
		line += " This repository binds it in .agents/harness.md: a change to code, docs or config loads Skill(experimental:loop) before any edit.";
	out("UserPromptSubmit", { additionalContext: line });
}

// ---- pre: route-guard, secrets, immutable records.
const SECRETS = [
	["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
	["anthropic key", /sk-ant-[A-Za-z0-9_-]{20,}/],
	["openai-style key", /\bsk-(?:proj-)?[A-Za-z0-9][A-Za-z0-9_-]{31,}/],
	["github token", /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{60,})/],
	["aws access key", /\bAKIA[0-9A-Z]{16}\b/],
	["supabase token", /\bsbp_[a-f0-9]{40}/],
	["stripe key", /\b[rs]k_live_[A-Za-z0-9]{20,}/],
	["slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
	["google api key", /\bAIza[0-9A-Za-z_-]{35}/],
	["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
	["database url with password", /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^:/@\s]+:[^@\s$<{][^@\s]{5,}@/],
];
export const findSecret = (text) => SECRETS.find(([, re]) => re.test(text ?? ""))?.[0] ?? null;

export function parseRoutes(markdown) {
	const block = /^```routes\s*$([\s\S]*?)^```\s*$/m.exec(markdown ?? "")?.[1] ?? "";
	return block
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l && !l.startsWith("#") && l.includes("::"))
		.map((l) => {
			const [glob, owners] = l.split("::");
			return { glob: glob.trim(), owners: owners.split(",").map((s) => s.trim()).filter(Boolean) };
		});
}
const globRe = (glob) => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);

// Skills an agent loaded: Skill calls, or a Read of a SKILL.md (a runtime without the Skill tool).
export function loadedSkills(transcript) {
	const names = new Set();
	for (const u of toolUses(transcript)) {
		if (u.name === "Skill" && typeof u.input.skill === "string") names.add(u.input.skill);
		const m = u.name === "Read" && /\/skills\/([^/]+)\/SKILL\.md$/.exec(u.input.file_path ?? "");
		if (m) names.add(m[1]);
	}
	return [...names];
}

// The files a Bash command may write. Over-matching is the safe side: a path the command only reads
// gets the same "load the owner first" a write would.
const WRITER = /\bsed\s+(?:-[a-zA-Z]*i|--in-place)|\bperl\s+-[a-zA-Z]*i|(?:^|[^0-9&<>=-])>>?\s*(?!&|\/dev\/)[^\s|;&>=]|\btee\b|\b(?:cp|mv|install|rsync|patch)\s|\bgit\s+(?:apply|checkout\s+--|restore)\b/;
const INLINE = /\b(?:python3?|node|ruby|perl|bun|deno)\s+(?:-[ce]\b|-\s|-$)|<<-?\s*['"]?\w/;
const SCRIPT = /\b(?:python3?|node|ruby|perl|bun|deno|tsx)\s+((?:\S+\/)?[\w.-]+\.(?:py|m?js|ts|rb|pl))\b/g;
export function bashWrites(command, cwd) {
	if (typeof command !== "string") return [];
	const texts = WRITER.test(command) || INLINE.test(command) ? [command] : [];
	for (const m of command.matchAll(SCRIPT)) texts.push(read(resolve(cwd, m[1])).slice(0, 256 * 1024));
	const paths = texts
		.flatMap((t) => t.split(/[\s'"`;|&()<>=,[\]{}]+/))
		.filter((t) => /[/.]/.test(t) && /\w/.test(t) && !/^[-~]/.test(t) && !/^[a-z]+:\/\//.test(t));
	return [...new Set(paths.map((t) => resolve(cwd, t)))];
}

// Subagent transcripts sit beside the session's: subagents/agent-<id>.jsonl, or for a Workflow's
// agents subagents/workflows/<run>/agent-<id>.jsonl.
function subagentFiles(main) {
	if (!main) return [];
	const base = join(main.replace(/\.jsonl$/, ""), "subagents");
	const runs = join(base, "workflows");
	const dirs = [base, ...(existsSync(runs) ? readdirSync(runs).map((r) => join(runs, r)) : [])];
	return dirs.flatMap((d) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".jsonl")).map((f) => join(d, f)) : []));
}

// A subagent is judged by its own transcript: a skill the orchestrator loaded is not in its context.
const ownTranscript = (main, agentId) => (agentId && subagentFiles(main).find((f) => basename(f) === `agent-${agentId}.jsonl`)) || main;

export function routeBlock(files, transcript) {
	let loaded = null;
	for (const file of files) {
		const root = rootOf(file);
		if (!root || !file.startsWith(`${root}/`)) continue;
		const routes = parseRoutes(read(join(root, ".agents", "routing.md")));
		if (!routes.length) continue;
		const rel = file.slice(root.length + 1);
		loaded ??= loadedSkills(transcript);
		const missing = [...new Set(routes.filter((r) => globRe(r.glob).test(rel)).flatMap((r) => r.owners))].filter((o) => !loaded.some((n) => n === o || n.endsWith(`:${o}`)));
		if (missing.length) return `route-guard: ${rel} is owned by ${missing.join(", ")} (.agents/routing.md) and this agent has not loaded it. Load ${missing.map((m) => `Skill(${m})`).join(" and ")}, follow it for this surface, then retry.`;
	}
	return null;
}

function immutable(file) {
	if (/\/\.?archive\//.test(file)) return "archive/ records what was true at the time and is not corrected; write where the current fact lives.";
	if (/\/decisions\/\d{4}-[^/]*\.md$/.test(file) && /^\*\*Status:\*\*\s*Accepted/im.test(read(file)))
		return "An accepted ADR is immutable: write a new ADR with 'Supersedes: NNNN' and change only the old one's Status line to 'Superseded by NNNN'.";
	return null;
}

const incoming = (t, i) => (t === "MultiEdit" ? (i.edits ?? []).map((e) => e.new_string ?? "").join("\n") : (i.content ?? i.new_string ?? i.new_source ?? ""));
const exempt = (file) => /\.(?:example|sample|lock)$|\.env\.(?:example|sample)$/.test(file) || git(nearestDir(file), "check-ignore", "-q", file) !== null;

function pre(input) {
	const t = input.tool_name;
	const i = input.tool_input ?? {};
	const cwd = input.cwd || process.cwd();
	const editing = EDIT_TOOLS.has(t);
	const files = t === "Bash" ? bashWrites(i.command, cwd) : editing && typeof editPath({ input: i }) === "string" ? [resolve(cwd, editPath({ input: i }))] : [];
	if (!files.length) return;
	if (editing) {
		const f = files[0];
		const why = on("IMMUTABLE") && immutable(f);
		if (why) return deny(`${basename(f)}: ${why}`);
		const kind = on("SECRETS") && findSecret(incoming(t, i));
		if (kind && !exempt(f)) return deny(`A ${kind} was about to be written to ${basename(f)}, a file git would commit. Not written. Read it from an environment variable or a gitignored .env; an example value must look fake.`);
	}
	if (on("ROUTE")) {
		const why = routeBlock(files, read(ownTranscript(input.transcript_path, input.agent_id)));
		if (why) return deny(t === "Bash" ? `${why} (This command writes or runs code that names that path.)` : why);
	}
}

// ---- post: format the touched file with the repository's own prettier, or shfmt.
function post(input) {
	const f = input.tool_input?.file_path;
	if (!on("FORMAT") || typeof f !== "string" || !existsSync(f)) return;
	if (/\.(?:sh|bash)$/.test(f)) return void spawnSync("shfmt", ["-w", f], { stdio: "ignore" });
	if (!/\.(?:[cm]?[jt]sx?|json|css|scss|md|mdx|ya?ml|html)$/.test(f)) return;
	const root = rootOf(f);
	const prettier = root && join(root, "node_modules/.bin/prettier");
	if (!prettier || !existsSync(prettier)) return;
	const ignores = [".gitignore", ".prettierignore"].filter((n) => existsSync(join(root, n))).flatMap((n) => ["--ignore-path", join(root, n)]);
	spawnSync(prettier, ["--write", "--ignore-unknown", ...ignores, f], { cwd: root, stdio: "ignore", timeout: 25_000 });
}

// ---- stop: no "done" over an unverified edit.
const LOOK = /^\s*(?:cd\s+\S+\s*&&\s*)?(?:git\s+(?:status|diff|log|show|add|commit|branch|switch|checkout|stash|push|fetch|pull)|ls|cat|head|tail|grep|rg|find|sed\s+-n|echo|pwd|wc|which|tree)\b/;
export function unverifiedEdit(transcript) {
	let edit = -1;
	let check = -1;
	toolUses(transcript).forEach((u, n) => {
		if (isCodeEdit(u)) edit = n;
		else if (u.name === "Bash" && !LOOK.test(u.input.command ?? "")) check = n;
	});
	return edit > check;
}

// Every reason the session may not end yet, joined, so one block covers them all.
// `delegated` is the subagents' transcripts: an implementer subagent's edits are this session's change.
// A Railly contract is checked in the repository of each edited file, not of the session's cwd: a
// session sitting in the main checkout edits a worktree under ~/wt/, whose contract is the one that
// counts. A repository the session did not edit is never checked, so a contract left from earlier
// work does not trap a session that only read.
export function stopReason(input, transcript, runFresh, delegated = "") {
	if (input.stop_hook_active) return null;
	const why = [];
	const edits = [...toolUses(transcript), ...toolUses(delegated)].filter(isEdit);
	const roots = [...new Set(edits.filter((u) => typeof editPath(u) === "string").map((u) => rootOf(resolve(input.cwd || process.cwd(), editPath(u)))).filter(Boolean))];
	let railly = false;
	for (const root of on("VERIFY") ? roots : []) {
		const kit = join(root, ".agents", "verify");
		if (!existsSync(join(kit, "fresh.sh"))) continue;
		railly = true;
		if (existsSync(join(kit, "contract.md"))) {
			const r = runFresh(kit, root);
			if (r.status !== 0)
				why.push(`verify-before-done (${root}): ${(r.stderr || r.stdout || "").trim() || `fresh.sh exited ${r.status}`}\nRun \`bash .agents/verify/observe.sh <feature>\` there for each contract feature not observed on this tree, or name the gap and why; do not claim done.`);
		} else if (existsSync(join(root, ".agents", "harness.md")))
			why.push(`verify-before-done (${root}): this session edited files there and ${root}/.agents/verify/contract.md does not exist. That repository takes changes through Railly's loop: write the contract (Skill(experimental:contract)), observe each item, then gate. If the edit was not a change to deliver, say so plainly instead of claiming done.`);
	}
	if (on("VERIFY") && !railly && unverifiedEdit(transcript))
		why.push("verify-before-done: code was edited after the last command that could have checked it. Run the check your task type's row names (repro, test, E2E, build, dry-run) and read its output, or say plainly why none applies.");
	if (on("UNTANGLE") && toolUses(transcript).some(isCodeEdit) && !loadedSkills(transcript).some((n) => n === "untangle-codebase" || n.endsWith(":untangle-codebase")))
		why.push("untangle: this session edited code and has not run the anti-slop pass. Load Skill(untangle-codebase) and run it on your change: fix the hidden links, needless links, surplus and special cases it finds, rerun your check, and report each finding.");
	return why.length ? why.join("\n\n") : null;
}

function stop(input) {
	const why = stopReason(input, read(input.transcript_path), (kit, root) => spawnSync("bash", [join(kit, "fresh.sh")], { cwd: root, encoding: "utf8", timeout: 80_000 }), subagentFiles(input.transcript_path).map(read).join("\n"));
	if (why) process.stdout.write(`${JSON.stringify({ decision: "block", reason: why })}\n`);
}

const EVENTS = { session, prompt, pre, post, stop };
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	let input = null;
	try {
		input = JSON.parse(readFileSync(0, "utf8") || "{}");
	} catch {}
	try {
		if (input && process.env.HARNESS !== "off") EVENTS[process.argv[2]]?.(input);
	} catch (e) {
		if (process.env.HARNESS_DEBUG) process.stderr.write(`harness: ${e.stack}\n`);
	}
	process.exit(0);
}
