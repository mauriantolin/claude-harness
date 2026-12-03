#!/usr/bin/env node
// The harness: one hook for every event, registered globally by machine/settings.mjs.
//   node hooks/harness.mjs <session|prompt|pre|post|stop>   (payload on stdin)
// It never throws at Claude Code: a broken payload or a bug ends in exit 0 with no output.
// HARNESS=off disables all of it (and HARNESS_<PART>=off one part: WORKFLOW, ROUTE, SECRETS,
// IMMUTABLE, BASHWRITE, POLL, FORMAT, VERIFY, ENTREGA, UNTANGLE).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { git, hecho } from "../bin/lib/repo.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const STATE = process.env.HARNESS_STATE_DIR || join(homedir(), ".local/state/claude-harness");
const on = (part) => process.env.HARNESS !== "off" && process.env[`HARNESS_${part}`] !== "off";
const read = (f) => {
	try {
		return f ? readFileSync(f, "utf8") : "";
	} catch {
		return "";
	}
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

// ---- session: the workflow and the repository's locked skills.
function session(input) {
	const root = git(input.cwd || process.cwd(), "rev-parse", "--show-toplevel");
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
		line += " This repository binds it in .agents/harness.md: a change to deliver goes through Skill(entrega) before any edit; a trivial or docs-only change does not.";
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

// The first routed file whose owner skills this agent has neither loaded nor been handed.
export function routeMiss(files, transcript, handed = []) {
	let loaded = null;
	for (const file of files) {
		const root = rootOf(file);
		if (!root || !file.startsWith(`${root}/`)) continue;
		const routes = parseRoutes(read(join(root, ".agents", "routing.md")));
		if (!routes.length) continue;
		const rel = file.slice(root.length + 1);
		loaded ??= [...loadedSkills(transcript), ...handed];
		const missing = [...new Set(routes.filter((r) => globRe(r.glob).test(rel)).flatMap((r) => r.owners))].filter((o) => !loaded.some((n) => n === o || n.endsWith(`:${o}`)));
		if (missing.length) return { root, rel, missing };
	}
	return null;
}

// Where an owner skill's instructions live: the repository's skills, then the user's.
const skillFile = (root, name) => {
	const bare = name.split(":").pop();
	return [join(root, ".claude/skills", bare), join(root, ".agents/skills", bare), join(homedir(), ".claude/skills", bare)].map((d) => join(d, "SKILL.md")).find((f) => existsSync(f)) ?? null;
};

// Skills the route hook already handed this session, so it hands each one once.
const handedFile = (input) => join(STATE, "route", `${basename(input.session_id || "sin-sesion")}-${input.agent_id || "main"}.json`);
const handedSkills = (input) => {
	try {
		return JSON.parse(read(handedFile(input)) || "[]");
	} catch {
		return [];
	}
};

// Instead of refusing a routed edit, hand the agent its owner skill in the same call: one less
// turn per surface. Refused only when the owner skill cannot be found on disk.
function route(input, files) {
	const miss = routeMiss(files, read(ownTranscript(input.transcript_path, input.agent_id)), handedSkills(input));
	if (!miss) return false;
	const found = miss.missing.map((m) => [m, skillFile(miss.root, m)]);
	if (found.some(([, f]) => !f)) {
		const why = `route-guard: ${miss.rel} is owned by ${miss.missing.join(", ")} (.agents/routing.md) and this agent has not loaded it. Load ${miss.missing.map((m) => `Skill(${m})`).join(" and ")}, follow it for this surface, then retry.`;
		deny(input.tool_name === "Bash" ? `${why} (This command writes or runs code that names that path.)` : why);
		return true;
	}
	const budget = Math.floor(9000 / found.length);
	const text = found.map(([m, f]) => `## ${m} (${f})\n${read(f).slice(0, budget)}`).join("\n\n");
	mkdirSync(dirname(handedFile(input)), { recursive: true });
	writeFileSync(handedFile(input), JSON.stringify([...handedSkills(input), ...miss.missing]));
	out("PreToolUse", { additionalContext: `route: ${miss.rel} is owned by ${miss.missing.join(", ")} (.agents/routing.md). Its instructions follow; this change and every later one on that surface follow them.\n\n${text}` });
	return true;
}

function immutable(file) {
	if (/\/\.?archive\//.test(file)) return "archive/ records what was true at the time and is not corrected; write where the current fact lives.";
	if (/\/decisions\/\d{4}-[^/]*\.md$/.test(file) && /^\*\*Status:\*\*\s*Accepted/im.test(read(file)))
		return "An accepted ADR is immutable: write a new ADR with 'Supersedes: NNNN' and change only the old one's Status line to 'Superseded by NNNN'.";
	return null;
}

const incoming = (t, i) => (t === "MultiEdit" ? (i.edits ?? []).map((e) => e.new_string ?? "").join("\n") : (i.content ?? i.new_string ?? i.new_source ?? ""));
const exempt = (file) => /\.(?:example|sample|lock)$|\.env\.(?:example|sample)$/.test(file) || git(nearestDir(file), "check-ignore", "-q", file) !== null;

// Files git tracks that a Bash command rewrites in place: a redirect or tee into them, sed -i /
// perl -pi on them, or an inline script that opens them for writing. Edit and Write are the way to
// change a tracked file: they are formatted, routed and recorded as edits.
const INPLACE = /\bsed\s+(?:-[a-zA-Z]*i|--in-place)|\bperl\s+-[a-zA-Z]*i/;
const SCRIPT_WRITE = /\bopen\([^)]*,\s*f?['"][wax]|\.write_text\(|\.write_bytes\(|writeFileSync\(|\bwriteFile\(/;
export function bashTrackedWrites(command, cwd) {
	if (typeof command !== "string") return [];
	const targets = [...command.matchAll(/(?:^|[^0-9&<>=-])>>?\s*(?![&>])([^\s|;&<>()'"]+)/g), ...command.matchAll(/\btee\s+(?:-a\s+)*([^\s|;&<>]+)/g)].map((m) => m[1]);
	for (const seg of command.split(/&&|\|\||[;|\n]/)) if (INPLACE.test(seg)) targets.push(...seg.split(/\s+/).filter((w) => w && !w.startsWith("-")));
	if (SCRIPT_WRITE.test(command)) targets.push(...[...command.matchAll(/['"]([^'"\s]+)['"]/g)].map((m) => m[1]));
	const paths = [...new Set(targets.map((p) => resolve(cwd, p.replace(/^['"]|['"]$/g, ""))))].filter((p) => !/^\/(?:dev|proc)\//.test(p) && existsSync(p) && statSync(p).isFile());
	return paths.filter((p) => {
		const root = rootOf(p);
		return root && git(root, "ls-files", "--error-unmatch", "--", p) !== null;
	});
}

// Waiting by sleeping or by asking GitHub again and again: every round rereads the whole context.
export function polling(command) {
	if (typeof command !== "string") return null;
	const nap = [...command.matchAll(/\bsleep\s+(\d+(?:\.\d+)?)/g)].find((m) => Number(m[1]) > 5);
	if (nap) return `sleep ${nap[1]}`;
	if (/\b(?:while|until|for)\b[\s\S]*\bgh\s+(?:pr\s+checks|pr\s+view|run\s+(?:list|view)|api\b)/.test(command) && !/--watch|\brun\s+watch\b/.test(command)) return "a gh loop";
	return null;
}

function pre(input) {
	const t = input.tool_name;
	const i = input.tool_input ?? {};
	const cwd = input.cwd || process.cwd();
	const editing = EDIT_TOOLS.has(t);
	// Only a foreground wait rereads the context: a run_in_background command or a Monitor's command
	// (which reaches this hook as Bash, told apart by its timeout_ms) wakes the session once.
	if (t === "Bash" && on("POLL") && !i.run_in_background && i.timeout_ms === undefined) {
		const how = polling(i.command);
		if (how) return deny(`${how}: wait with one blocking command instead, \`ci-wait <pr|sha|run-id>\` with run_in_background (you are woken when it ends), a run_in_background until-loop, or the Monitor tool. Polling in the foreground rereads the whole context every round.`);
	}
	if (t === "Bash" && on("BASHWRITE")) {
		const tracked = bashTrackedWrites(i.command, cwd);
		if (tracked.length) return deny(`${tracked.map((f) => relative(cwd, f) || f).join(", ")}: git tracks it, so change it with Edit or Write (one call per file, MultiEdit-style batches with several Edit calls in one message), not a shell rewrite. A shell rewrite skips the formatter, the route and the edit record.`);
	}
	const files = t === "Bash" ? bashWrites(i.command, cwd) : editing && typeof editPath({ input: i }) === "string" ? [resolve(cwd, editPath({ input: i }))] : [];
	if (!files.length) return;
	if (editing) {
		const f = files[0];
		const why = on("IMMUTABLE") && immutable(f);
		if (why) return deny(`${basename(f)}: ${why}`);
		const kind = on("SECRETS") && findSecret(incoming(t, i));
		if (kind && !exempt(f)) return deny(`A ${kind} was about to be written to ${basename(f)}, a file git would commit. Not written. Read it from an environment variable or a gitignored .env; an example value must look fake.`);
	}
	if (on("ROUTE")) route(input, files);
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

// The branches a delivery lands on; a session sitting on one of them is not delivering a branch.
const LANDING = /^(?:main|master|preprod|preview|develop|HEAD)$/;
const delivering = (transcript) => loadedSkills(transcript).some((n) => n === "entrega" || n.endsWith(":entrega"));

// A contract's `surface:` globs; a contract whose surface the session's edits never touch belongs
// to other work (seen live: a stale contract in nomenclator's main checkout blocked 618 stops).
const surfaces = (contract) => [...read(contract).matchAll(/^[-*\s]*surface:\s*(.+)$/gm)].map((m) => globRe(m[1].trim()));

// A wait the next turn cannot shorten: record it for the despertador, which resumes this terminal
// when the event settles, and let the session stop instead of blocking it in a loop.
function wake(input, root, rama, line) {
	// `esperando: <evento> <id> [anything said for the person]`: the id is one word (a PR, a run, a sha).
	const [, evento = "evento", id = "", nota = ""] = /^esperando:\s*(\S+)\s*(\S*)\s*(.*)$/m.exec(line) ?? [];
	const dir = join(STATE, "despertar");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `${basename(input.session_id || `s-${Date.now()}`)}.json`), `${JSON.stringify({ session_id: input.session_id ?? null, cwd: input.cwd ?? null, root, rama, evento, id, nota, terminal: process.env.ORCA_TERMINAL_HANDLE ?? null, ts: new Date().toISOString() })}\n`);
}

// Every reason the session may not end yet, joined, so one block covers them all.
// `delegated` is the subagents' transcripts: an implementer subagent's edits are this session's change.
// A repository is checked where the session changed code, not where it sits: a session in the main
// checkout edits a worktree under ~/wt/, whose contract is the one that counts. A repository with
// `.agents/hecho.sh` is judged by it (0 done, 10 the next step, 20 waiting); a delivery the session
// declared with Skill(entrega) is judged there even before its first edit.
// `run` is { fresh(kit, root) → spawnSync result, hecho(root, rama) → bin/lib/repo.mjs hecho() }.
export function stopReason(input, transcript, run, delegated = "") {
	if (input.stop_hook_active) return null;
	const why = [];
	const cwd = input.cwd || process.cwd();
	const codeEdits = [...toolUses(transcript), ...toolUses(delegated)].filter(isCodeEdit);
	const touched = codeEdits.map((u) => resolve(cwd, editPath(u)));
	const roots = new Set(touched.map(rootOf));
	if (!touched.length && delivering(transcript)) roots.add(rootOf(cwd));
	roots.delete(null);
	let judged = false;
	for (const root of roots) {
		const rama = git(root, "rev-parse", "--abbrev-ref", "HEAD") ?? "HEAD";
		const verdict = on("ENTREGA") && !LANDING.test(rama) ? run.hecho(root, rama) : null;
		if (verdict) {
			judged = true;
			if (verdict.estado === "esperando") wake(input, root, rama, verdict.linea);
			else if (verdict.estado === "siguiente") why.push(`entrega (${rama}): ${verdict.linea}\nDo that step now; .agents/autoridad.yml says which actions are already yours.`);
			else if (verdict.estado === "error") why.push(`entrega (${rama}): .agents/hecho.sh exited ${verdict.status}: ${verdict.linea}`);
			continue;
		}
		const kit = join(root, ".agents", "verify");
		if (!on("VERIFY") || !existsSync(join(kit, "fresh.sh"))) continue;
		const contract = join(kit, "contract.md");
		if (existsSync(contract)) {
			const globs = surfaces(contract);
			if (globs.length && !touched.some((f) => f.startsWith(`${root}/`) && globs.some((g) => g.test(f.slice(root.length + 1))))) continue;
			judged = true;
			const r = run.fresh(kit, root);
			if (r.status !== 0)
				why.push(`verify-before-done (${root}): ${(r.stderr || r.stdout || "").trim() || `fresh.sh exited ${r.status}`}\nRun \`bash .agents/verify/observe.sh <feature>\` there for each contract feature not observed on this tree, or name the gap and why; do not claim done.`);
		} else if (delivering(transcript) && existsSync(join(root, ".agents", "harness.md"))) {
			judged = true;
			why.push(`verify-before-done (${root}): this session is delivering a change there and ${root}/.agents/verify/contract.md does not exist. Write it with Skill(contrato), observe each item, then gate.`);
		}
	}
	if (on("VERIFY") && !judged && unverifiedEdit(transcript))
		why.push("verify-before-done: code was edited after the last command that could have checked it. Run the check your task type's row names (repro, test, E2E, build, dry-run) and read its output, or say plainly why none applies.");
	if (on("UNTANGLE") && toolUses(transcript).some(isCodeEdit) && !loadedSkills(transcript).some((n) => n === "untangle-codebase" || n.endsWith(":untangle-codebase")))
		why.push("untangle: this session edited code and has not run the anti-slop pass. Load Skill(untangle-codebase) and run it on your change: fix the hidden links, needless links, surplus and special cases it finds, rerun your check, and report each finding.");
	return why.length ? why.join("\n\n") : null;
}

function stop(input) {
	const run = {
		fresh: (kit, root) => spawnSync("bash", [join(kit, "fresh.sh")], { cwd: root, encoding: "utf8", timeout: 80_000 }),
		hecho,
	};
	const why = stopReason(input, read(input.transcript_path), run, subagentFiles(input.transcript_path).map(read).join("\n"));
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
