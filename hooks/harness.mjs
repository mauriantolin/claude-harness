#!/usr/bin/env node
// The harness: one hook for every event, registered globally by machine/settings.mjs.
//   node hooks/harness.mjs <session|prompt|pre|post|stop>   (payload on stdin)
// It never throws at Claude Code: a broken payload ends in exit 0 with no output, and a bug here is
// recorded as a problem (bin/problema.mjs) so `npm run check` shows it.
// HARNESS=off disables all of it (and HARNESS_<PART>=off one part: WORKFLOW, ROUTE, SECRETS,
// IMMUTABLE, BASHWRITE, POLL, ATTRIBUTION, ACCOUNTS, DISCARD, SUBAGENTS, ASK, FORMAT, VERIFY,
// ENTREGA, UNTANGLE).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { git, hecho, perfilOf } from "../bin/lib/repo.mjs";
import { problema, STATE } from "../bin/lib/state.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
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

// ---- session: the workflow, the repository's locked skills, and its account's logins and browser.
function session(input) {
	const root = git(input.cwd || process.cwd(), "rev-parse", "--show-toplevel");
	if (root) restoreSkills(root);
	if (!on("WORKFLOW")) return;
	const account = root && perfilOf(root);
	out("SessionStart", { additionalContext: read(join(HERE, "workflow.md")).trim() + logins(account) + browser(account) });
}

// The logins of the repository's account, tried now, so a session knows what it can use before it needs it.
function logins(account) {
	if (!account) return "";
	const r = spawnSync("node", [join(HERE, "../bin/perfil.mjs"), account, "estado"], { encoding: "utf8", timeout: 30_000 });
	if (r.status !== 0) return "";
	return `\n\n## CLI logins\n\nThis repository's account is \`${account}\`: run its CLIs as \`perfil ${account} -- <command>\`. Checked now:\n\n\`\`\`\n${r.stdout.trim()}\n\`\`\``;
}

// A machine with one browser per account would make every session ask which one to use, or act in the
// wrong one. The account's is in its profile; CHROME_DEVICE_ID is for a folder that has no account.
function browser(account) {
	const profiles = process.env.PERFILES_DIR || join(homedir(), ".perfiles");
	const names = existsSync(profiles) ? readdirSync(profiles) : [];
	const known = new Map(names.map((p) => [p, read(join(profiles, p, "navegador")).trim()]).filter(([, id]) => id));
	const id = known.get(account) ?? process.env.CHROME_DEVICE_ID ?? "";
	if (!/^[0-9a-f-]{36}$/.test(id)) return "";
	const others = [...known].filter(([, other]) => other !== id).map(([p, other]) => `${p} \`${other}\``);
	return `\n\n## Browser\n\nThe person already chose this repository's browser: before the first Claude in Chrome action call \`select_browser\` with deviceId \`${id}\`, without asking. The others are signed in to other accounts${others.length ? ` (${others.join(", ")})` : ""}: use one only when the person's request names that account, then select this one again. If this one is not connected, say so at once and leave only the browser step pending.`;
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
	rmSync(stepFile(input), { force: true });
	if (!on("WORKFLOW")) return;
	const root = git(input.cwd || process.cwd(), "rev-parse", "--show-toplevel");
	let line = "[harness] Start your reply with `[type]` from the workflow table, as text before any tool call, then follow that row to its end without asking.";
	if (root && existsSync(join(root, ".agents", "harness.md")))
		line += " This repository binds it in .agents/harness.md: a change to deliver goes through Skill(entrega) before any edit; a trivial or docs-only change does not.";
	out("UserPromptSubmit", { additionalContext: line });
}

// ---- pre: what a tool call may not do, then the route.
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
	const budget = Math.floor(8600 / found.length);
	const text = found
		.map(([m, f]) => {
			const body = read(f);
			return `## ${m} (${f})\n${body.slice(0, budget)}${body.length > budget ? `\n[cut here: Read ${f} for the rest before you go on]` : ""}`;
		})
		.join("\n\n");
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

// The simple commands of a shell line, without heredoc bodies or quoted prose, so a commit message
// that mentions a command is not that command. `bash -c "…"` is read inside. A guard rail for the
// agent, not a sandbox: an alias or a script that runs the command is not seen.
export function commands(line) {
	if (typeof line !== "string") return [];
	const inner = [...line.matchAll(/\b(?:ba|z)?sh\s+-\w*c\s+(['"])([\s\S]*?)\1/g)].flatMap((m) => commands(m[2]));
	const bare = line
		.replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?^[ \t]*\2[ \t]*$/gm, " ")
		.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (s) => (/\s/.test(s) ? "''" : s.slice(1, -1)));
	return [...bare.split(/&&|\|\||[;|&\n]/).map((s) => s.trim().replace(/^(?:[({]\s*|\w+=\S*\s+|(?:env|sudo|command|exec|time)\s+)+/, "")).filter(Boolean), ...inner];
}

// A login or an account switch outside a profile changes the account of every other session.
const ACCOUNT = /^(?:gh\s+auth\s+(?:login|setup-git)|(?:vercel|vc)\s+(?:login|logout|switch)|neon(?:ctl)?\s+auth|aws\s+(?:login|logout|sso\s+log(?:in|out)|configure(?!\s+(?:list|get|export)))|gcloud\s+auth\s+(?:login|revoke|application-default)|supabase\s+log(?:in|out))\b/;
const SWITCH = /\bgh\s+auth\s+(?:switch|logout)\b/;
const GLOBAL_GIT = /^git\s+config\s+(?:--\S+\s+)*--global\s+(?!--get|--list|-l\b)(?:--\S+\s+)*(?:user\.|credential)/;
export const accountChange = (line) => commands(line).find((c) => ACCOUNT.test(c) || SWITCH.test(c) || GLOBAL_GIT.test(c)) ?? null;

// Commands that throw away work nobody committed, on a tree that has some.
const DISCARD = /^git\s+(?:-C\s+\S+\s+)?(?:reset\s+(?:\S+\s+)*--hard|checkout\s+(?:\S+\s+)*(?:--|\.)(?:\s|$)|restore\s+(?!.*--staged)|clean\s+(?:\S+\s+)*-\w*f)/;
const LOSS = /^git\s+(?:-C\s+\S+\s+)?(?:stash\s+(?:drop|clear)|push\s+(?:\S+\s+)*(?:--force|-f)(?:\s|$))/;
export function discards(line, cwd) {
	let dir = cwd;
	for (const c of commands(line)) {
		const cd = /^cd\s+(\S+)/.exec(c);
		if (cd) dir = resolve(dir, cd[1].replace(/^~(?=\/|$)/, homedir()));
		if (LOSS.test(c)) return c;
		if (DISCARD.test(c) && git(resolve(dir, /^git\s+-C\s+(\S+)/.exec(c)?.[1] ?? "."), "status", "--porcelain")) return c;
	}
	return null;
}

// A trace of the tool in what reaches git history or GitHub, in the command or in the file it sends.
const TRACE = /Co-Authored-By:[^\n]*\b(?:claude|anthropic|openai|codex|copilot|gemini)\b|Claude-Session:|claude\.ai\/(?:code\/)?(?:session|share)|Generated with \[?Claude/i;
export function attribution(line, cwd) {
	if (typeof line !== "string" || !/\bgit\b[^\n]*\b(?:commit|tag|merge|notes)\b|\bgh\b[^\n]*\b(?:pr|issue|release|api)\b/.test(line)) return null;
	const files = [...line.matchAll(/(?:\s-F|--file|--body-file|--notes-file)[=\s]+['"]?([^\s'"]+)/g)].map((m) => resolve(cwd, m[1])).filter((f) => existsSync(f) && statSync(f).isFile());
	return TRACE.exec([line, ...files.map(read)].join("\n"))?.[0] ?? null;
}

// The last thing the person typed: not a tool result, an injected skill, or a turn Claude Code began.
export function lastRequest(transcript) {
	for (const line of (transcript ?? "").split("\n").reverse()) {
		if (!line.includes('"user"')) continue;
		try {
			const e = JSON.parse(line);
			if (e.type !== "user" || e.isMeta || (e.origin && e.origin.kind !== "human")) continue;
			const c = e.message?.content;
			const text = typeof c === "string" ? c : (c ?? []).some((b) => b.type === "tool_result") ? "" : (c ?? []).map((b) => b.text ?? "").join("\n");
			if (text.trim() && !/^\s*<(?:task-notification|system-reminder)/.test(text)) return text;
		} catch {}
	}
	return "";
}
const NO_AGENTS = /\b(?:sin|no|without|never|nunca)\s+(?:\S+\s+){0,2}(?:sub-?)?agent/i;
const WANTS_AGENTS = /\b(?:sub-?)?agent(?:e|es|s)?\b|\bworkflows?\b|\bultracode\b|\bfork\b|<command-name>\/?(?:code-review|simplify|security-review|batch)\b/i;
const WANTS_QUESTIONS = /\bpregunt(?:a|á|ame|as|en|ame|arme)\w*|\bhac[eé]me\b.*\bpreguntas\b|\bask me\b|\binterview me\b|\bentrevist/i;

// One reason to refuse a call before it runs, or null.
function refusal(input) {
	const t = input.tool_name;
	const i = input.tool_input ?? {};
	const cwd = input.cwd || process.cwd();
	if (AGENT_TOOLS.has(t) && on("SUBAGENTS")) {
		const asked = lastRequest(read(input.transcript_path));
		if (!WANTS_AGENTS.test(asked) || NO_AGENTS.test(asked)) return `${t}: the user did not ask for agents in this request. Do the work in this session.`;
	}
	if (t === "AskUserQuestion" && on("ASK") && !WANTS_QUESTIONS.test(lastRequest(read(input.transcript_path))))
		return "The user wants the work finished without questions. Take the option that is easiest to undo and fits the request and the repository's rules, write the decision and its reason where the change is delivered (contract, PR body), and go on. What only the person can do goes in the final report, after everything else is done.";
	if (!SHELLS.has(t)) return null;
	const account = on("ACCOUNTS") && accountChange(i.command);
	if (account) return `${account}: it changes the account every other session on this machine uses. Run the CLI inside a profile, \`perfil <name> -- <command>\`; a missing login is the user's (\`! perfil <name> login <service>\`): list it in the final report and go on with the rest.`;
	const lost = on("DISCARD") && discards(i.command, cwd);
	if (lost) return `${lost}: it destroys work that is not in any commit or on the remote. Commit first (a WIP commit on your branch is fine), restore one file from a copy, or push with --force-with-lease.`;
	const trace = on("ATTRIBUTION") && attribution(i.command, cwd);
	if (trace) return `"${trace}": nothing that reaches git history or GitHub names the tool. Remove that line and run it again.`;
	return null;
}
const SHELLS = new Set(["Bash", "PowerShell"]);
const AGENT_TOOLS = new Set(["Agent", "Task", "Workflow"]);

function pre(input) {
	const t = input.tool_name;
	const i = input.tool_input ?? {};
	const cwd = input.cwd || process.cwd();
	const editing = EDIT_TOOLS.has(t);
	const no = refusal(input);
	if (no) return deny(no);
	// Only a foreground wait rereads the context: a run_in_background command or a Monitor's command
	// (which reaches this hook as Bash, told apart by its timeout_ms) wakes the session once.
	if (t === "Bash" && on("POLL") && !i.run_in_background && i.timeout_ms === undefined) {
		const how = polling(i.command);
		if (how) return deny(`${how}: wait with one blocking command instead, \`ci-wait <pr|sha|run-id>\` or \`esperar <ci|release|lease|gate> <id>\` with run_in_background (you are woken when it ends), a run_in_background until-loop, or the Monitor tool. Polling in the foreground rereads the whole context every round.`);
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

// How many times in a row this session was sent back to the same step. A step that repeats is stuck,
// a new one is progress; the count starts over with every request.
const STUCK = 3;
const stepFile = (input) => join(STATE, "pasos", `${basename(input.session_id || "sin-sesion")}.json`);
function repeated(input, line) {
	let last = {};
	try {
		last = JSON.parse(read(stepFile(input)) || "{}");
	} catch {}
	const n = last.line === line ? last.n + 1 : 1;
	mkdirSync(dirname(stepFile(input)), { recursive: true });
	writeFileSync(stepFile(input), JSON.stringify({ line, n }));
	return n;
}
const waiting = (input) => (input.background_tasks ?? []).some((b) => /\b(?:esperar|ci-wait|despertador)\b/.test(`${b.command ?? ""} ${b.description ?? ""}`));

// The class a contract gives its change, when it is this branch's contract.
function contractClass(root) {
	const text = read(join(root, ".agents", "verify", "contract.md"));
	const rama = /^rama:\s*(\S+)/m.exec(text)?.[1];
	return rama && rama === git(root, "rev-parse", "--abbrev-ref", "HEAD") ? (/\bclass:\s*(\w+)/.exec(text)?.[1] ?? null) : null;
}

// Every reason the session may not end yet, joined, so one block covers them all.
// `delegated` is the subagents' transcripts: an implementer subagent's edits are this session's change.
// A repository is checked where the session changed code, not where it sits: a session in the main
// checkout edits a worktree under ~/wt/, whose contract is the one that counts. A repository with
// `.agents/hecho.sh` is judged by it (0 done, 10 the next step, 20 waiting); a delivery the session
// declared with Skill(entrega) is judged there even before its first edit. A delivery is sent on step
// after step until hecho.sh says 0 or 20, or the same step comes back STUCK times; the other checks
// block once.
// `run` is { fresh(kit, root) → spawnSync result, hecho(root, rama) → bin/lib/repo.mjs hecho() }.
export function stopReason(input, transcript, run, delegated = "") {
	const again = input.stop_hook_active === true;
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
			if (verdict.estado === "esperando") {
				if (process.env.ORCA_TERMINAL_HANDLE) wake(input, root, rama, verdict.linea);
				else if (!waiting(input) && !again)
					why.push(`entrega (${rama}): ${verdict.linea}\nStart \`esperar ${verdict.linea.replace(/^esperando:\s*/, "").split(/\s+/).slice(0, 2).join(" ")}\` with run_in_background, then end the turn: you are woken when it settles.`);
			} else if (verdict.estado === "siguiente") {
				if (repeated(input, verdict.linea) <= STUCK) why.push(`entrega (${rama}): ${verdict.linea}\nDo that step now; .agents/autoridad.yml says which actions are already yours.`);
				else problema({ tipo: "atascado", root, rama, texto: verdict.linea });
			} else if (verdict.estado === "error" && !again) why.push(`entrega (${rama}): .agents/hecho.sh exited ${verdict.status}: ${verdict.linea}`);
			continue;
		}
		if (again) continue;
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
	if (again) return why.length ? why.join("\n\n") : null;
	if (on("VERIFY") && !judged && unverifiedEdit(transcript))
		why.push("verify-before-done: code was edited after the last command that could have checked it. Run the check your task type's row names (repro, test, E2E, build, dry-run) and read its output, or say plainly why none applies.");
	const exempt = roots.size > 0 && [...roots].every((r) => contractClass(r) === "trivial");
	if (on("UNTANGLE") && !exempt && toolUses(transcript).some(isCodeEdit) && !loadedSkills(transcript).some((n) => n === "untangle-codebase" || n.endsWith(":untangle-codebase")))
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
		try {
			problema({ tipo: "hook", texto: `${process.argv[2]}: ${e.message}` });
		} catch {}
	}
	process.exit(0);
}
