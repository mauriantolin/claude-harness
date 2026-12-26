#!/usr/bin/env node
// Registers the harness hooks in every Claude Code settings file of this machine: ~/.claude and
// each Orca account profile (~/.config/orca/claude-profiles/*/home), which keeps its own copy.
// Re-runnable: it replaces what an earlier run registered and leaves every other key and hook
// (Orca's included) as it is. The hooks point at this checkout, so an edit here is live at once.
//
//   node machine/settings.mjs            apply
//   node machine/settings.mjs --check    exit 1 if any settings file lacks the current hooks
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const H = `node "${REPO}/hooks/harness.mjs"`;
const HOOKS = {
	SessionStart: [["", `${H} session`, 120]],
	UserPromptSubmit: [["", `${H} prompt`, 10]],
	PreToolUse: [
		["Write|Edit|MultiEdit|NotebookEdit|Bash|PowerShell|Agent|Task|Workflow|AskUserQuestion", `${H} pre`, 15],
		["Bash", `bash "${REPO}/hooks/heavy-gate/hook.sh"`, 10],
	],
	PostToolUse: [["Write|Edit|MultiEdit", `${H} post`, 30]],
	Stop: [["", `${H} stop`, 90]],
};
// Ours, from this run or any earlier layout (global hooks of v0.1, a checkout elsewhere, this
// checkout under another name such as a worktree).
const OURS = new RegExp(`${REPO.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/hooks/|claude-harness/hooks/|\\.claude/hooks/(?:factory-loop-checkpoints|railly-root-worktree|restore-repo-skills|scan-secrets(?:-pre)?|guard-immutable-docs|format-touched)\\.`);
// Settings the harness owns in every file. Compacting at 200k instead of near the model's full
// window: in Nov-Dec 2026, 78% of the tokens went to turns whose context passed 200k.
// Attribution is turned off where it is generated; the hook only catches what is typed by hand.
const KEYS = { autoCompactWindow: 200_000, attribution: { commit: "", pr: "", sessionUrl: false } };

export function files(home = homedir()) {
	const list = new Set([join(home, ".claude", "settings.json")]);
	if (process.env.CLAUDE_CONFIG_DIR) list.add(join(process.env.CLAUDE_CONFIG_DIR, "settings.json"));
	const orca = join(home, ".config", "orca", "claude-profiles");
	for (const p of existsSync(orca) ? readdirSync(orca) : []) {
		const f = join(orca, p, "home", "settings.json");
		if (existsSync(f)) list.add(f);
	}
	return [...list];
}

export function apply(settings) {
	const hooks = settings.hooks ?? {};
	for (const event of Object.keys(hooks)) {
		hooks[event] = hooks[event]
			.map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !OURS.test(h.command ?? "")) }))
			.filter((g) => g.hooks.length);
		if (!hooks[event].length) delete hooks[event];
	}
	for (const [event, entries] of Object.entries(HOOKS))
		for (const [matcher, command, timeout] of entries)
			(hooks[event] ??= []).push({ ...(matcher && { matcher }), hooks: [{ type: "command", command, timeout }] });
	return { ...settings, ...KEYS, hooks };
}

// Order-blind: Orca rewrites its own profile's settings.json and puts its hook first, which changes
// nothing that runs; comparing the raw text made every --check after that report STALE.
const canon = (settings) =>
	JSON.stringify({
		...settings,
		hooks: Object.fromEntries(Object.entries(settings.hooks ?? {}).map(([event, groups]) => [event, groups.map((g) => JSON.stringify(g)).sort()])),
	});
export const current = (settings) => canon(apply(structuredClone(settings))) === canon(settings);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	let stale = 0;
	for (const f of files()) {
		const s = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
		if (current(s)) {
			console.log(`ok     ${f}`);
			continue;
		}
		if (process.argv.includes("--check")) {
			console.log(`STALE  ${f}`);
			stale++;
			continue;
		}
		writeFileSync(f, `${JSON.stringify(apply(s), null, 2)}\n`);
		console.log(`wrote  ${f}`);
	}
	process.exit(stale ? 1 : 0);
}
