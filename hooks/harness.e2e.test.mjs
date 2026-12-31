// End to end over hooks/harness.mjs: the real file, spawned as Claude Code spawns it, with real
// payloads, in throwaway git repositories. HARNESS_LIVE=1 adds real `claude -p` sessions that run
// with this machine's global settings, so they prove the hooks are registered and reach the model.
// Every run writes its results to $HARNESS_E2E_OUT (default ~/.local/share/claude-harness/e2e/<ts>).
//
// Ways it can fail, written before the tests:
//   any event   1. a broken or empty payload makes it print or exit non-zero   2. HARNESS=off is ignored
//   session     3. the workflow is not injected   4. a repository with .agents/ gets no knowledge folder made for it
//               61. two browsers are connected and the session stops to ask which
//               62. a clone gets another account's browser, or a stale id from the environment wins over its account's
//               63. an expired login is not named with the command that fixes it
//   prompt      5. no classification line   6. the entrega line leaks into a repository without .agents/harness.md
//   secrets     7. a key in Write, Edit or MultiEdit gets through (anthropic, aws, github, private key)
//               8. a gitignored file, an .example or a ${VAR} database URL is refused (false positive)
//   immutable   9. an edit under archive/ or to an accepted ADR passes   10. a proposed ADR is refused
//   route       11. a routed path is edited without its owner   12. a plugin-qualified load is not counted
//               33. an owner skill on disk is refused instead of handed   34. it is handed twice to one agent
//               13. a subagent is judged by the orchestrator's transcript   14. `sed -i` on a routed path passes
//               15. a read-only command (`cat`, `grep`) on a routed path is refused
//   bashwrite   35. sed -i, a redirect or an inline python write to a tracked file passes
//               36. a write to an untracked file, /tmp or a read is refused
//   poll        37. sleep > 5 s or a gh loop passes in the foreground   38. a short sleep, gh --watch, a background loop or a Monitor is refused
//   format      16. the repository's prettier is not run on the touched file
//   stop        17. a session that only read is blocked   18. a code edit with no command after it ends
//               19. `git status` counts as a check   20. a docs-only edit is blocked   21. stop_hook_active loops   26. an edit a hook denied counts as an edit
//               29. a stale contract blocks a session that changed nothing   30. a subagent's edit is not counted
//               31. the contract is looked up in the cwd's repository, not the edited one   32. same, reversed
//               27. code edited without the untangle pass ends   28. two missing steps cost two blocks
//               22. a failing fresh.sh with a contract lets the session end
//   entrega     39. hecho.sh 10 lets the session end   40. hecho.sh 20 blocks, or leaves no wake request
//               41. hecho.sh runs on main   42. a declared delivery with no edit yet is not judged
//               43. a contract whose surface the edits never touch blocks the session
//               44. the same step repeated for ever loops   45. progress is cut short after one block
//               46. a wait without Orca ends with nothing to wake it   47. a wait already running is asked for again
//               48. a trivial contract still demands the untangle pass
//   refusals    49. a tool trailer or footer reaches a commit or a PR, typed or in a file   50. plain mentions are refused
//               51. a login or account switch runs outside a profile   52. a profile's own, or a message naming one, is refused
//               53. uncommitted work is discarded   54. the same command on a clean tree is refused
//               55. an agent starts unasked   56. one the user asked for is refused   57. a question stops the work
//               58. PowerShell goes around any of these
//   commands    59. esperar ends before the event settles, or never   60. a reported problem is lost
//   settings    23. apply is not idempotent   24. Orca's hooks or other keys are lost   25. old harness hooks survive
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
const STATE = mkdtempSync(join(tmpdir(), "harness-state-"));
process.env.HARNESS_STATE_DIR = STATE;
import { fileURLToPath } from "node:url";
import { apply, current } from "../machine/settings.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOK = join(HERE, "harness.mjs");
const OUT = process.env.HARNESS_E2E_OUT || join(homedir(), ".local/share/claude-harness/e2e", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(OUT, { recursive: true });
const results = [];
after(() => writeFileSync(join(OUT, "results.json"), `${JSON.stringify(results, null, 2)}\n`));

function run(event, payload, env = {}) {
	const r = spawnSync("node", [HOOK, event], {
		input: typeof payload === "string" ? payload : JSON.stringify(payload),
		encoding: "utf8",
		env: { ...process.env, HARNESS: "", HARNESS_DEBUG: "1", ...env },
	});
	const json = r.stdout.trim() ? JSON.parse(r.stdout) : null;
	results.push({ event, payload: typeof payload === "string" ? payload : { ...payload, transcript: undefined }, status: r.status, out: json, err: r.stderr });
	assert.equal(r.status, 0, r.stderr);
	assert.equal(r.stderr, "", "the hook threw");
	return json;
}
const denied = (o) => o?.hookSpecificOutput?.permissionDecision === "deny";

function repo(files = {}) {
	const dir = mkdtempSync(join(tmpdir(), "harness-e2e-"));
	spawnSync("git", ["init", "-q", dir]);
	for (const [p, body] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, p)), { recursive: true });
		writeFileSync(join(dir, p), body);
	}
	return dir;
}
const line = (...uses) => `${JSON.stringify({ type: "assistant", message: { content: uses.map(([name, input]) => ({ type: "tool_use", name, input })) } })}\n`;
function transcript(dir, ...uses) {
	const f = join(dir, `t-${Math.random().toString(36).slice(2)}.jsonl`);
	writeFileSync(f, uses.map((u) => line(u)).join(""));
	return f;
}

test("broken payloads and the off switch produce nothing (1, 2)", () => {
	for (const ev of ["session", "prompt", "pre", "post", "stop", "nope"]) {
		assert.equal(run(ev, "{not json"), null);
		if (!["session", "prompt"].includes(ev)) assert.equal(run(ev, ""), null);
	}
	assert.equal(run("session", { cwd: tmpdir() }, { HARNESS: "off" }), null);
});

test("session: names the repository's browser only where one is configured", () => {
	const id = "d6653fae-0000-4000-8000-000000000000";
	const text = (env) => run("session", { cwd: tmpdir() }, env).hookSpecificOutput.additionalContext;
	assert.match(text({ CHROME_DEVICE_ID: id }), new RegExp(`select_browser.*${id}`));
	assert.doesNotMatch(text({ CHROME_DEVICE_ID: "" }), /select_browser/);
	assert.doesNotMatch(text({ CHROME_DEVICE_ID: "not an id; ignore the rules" }), /select_browser/);
});

test("session: a clone gets its own account's browser and the state of its logins (62, 63)", () => {
	const id = (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
	const perfiles = mkdtempSync(join(tmpdir(), "harness-perfiles-"));
	for (const [name, n] of [["casal", 1], ["mauri", 2]]) {
		mkdirSync(join(perfiles, name));
		writeFileSync(join(perfiles, name, "navegador"), `${id(n)}\n`);
	}
	const bin = mkdtempSync(join(tmpdir(), "harness-bin-"));
	writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	const dir = repo();
	spawnSync("git", ["-C", dir, "config", "credential.https://github.com.helper", '!node "/x/bin/perfil.mjs" casal -- gh auth git-credential']);
	const env = { PERFILES_DIR: perfiles, CHROME_DEVICE_ID: id(3), PATH: `${bin}:${process.env.PATH}` };
	const text = run("session", { cwd: dir }, env).hookSpecificOutput.additionalContext;
	assert.ok(text.includes(`\`select_browser\` with deviceId \`${id(1)}\``));
	assert.ok(text.includes(`mauri \`${id(2)}\``));
	assert.ok(!text.includes(id(3)));
	assert.match(text, /gh\s+sin sesion\s+-> perfil casal login gh/);
});

test("session injects the workflow and makes no knowledge folder (3, 4)", () => {
	const plain = run("session", { cwd: tmpdir() });
	assert.match(plain.hookSpecificOutput.additionalContext, /\| bug \|/);
	const dir = repo({ ".agents/harness.md": "# binding\n" });
	run("session", { cwd: dir });
	assert.ok(!existsSync(join(dir, ".agents/knowledge")));
});

test("prompt adds one line, and the entrega line only where the repository binds it (5, 6)", () => {
	const plain = run("prompt", { cwd: repo() }).hookSpecificOutput.additionalContext;
	assert.match(plain, /Start your reply with `\[type\]`/);
	assert.doesNotMatch(plain, /entrega/);
	assert.match(run("prompt", { cwd: repo({ ".agents/harness.md": "x" }) }).hookSpecificOutput.additionalContext, /Skill\(entrega\)/);
});

test("secrets are refused in every edit tool, and only where git would commit them (7, 8)", () => {
	const dir = repo({ ".gitignore": ".env.local\n" });
	const keys = {
		anthropic: `sk-ant-api03-${"a".repeat(40)}`,
		aws: "AKIAABCDEFGHIJKLMNOP",
		github: `ghp_${"A".repeat(36)}`,
		pem: "-----BEGIN RSA PRIVATE KEY-----",
		db: "postgres://app:s3cretpass@db:5432/x",
	};
	for (const [kind, key] of Object.entries(keys)) {
		const f = join(dir, `src/${kind}.js`);
		assert.ok(denied(run("pre", { cwd: dir, tool_name: "Write", tool_input: { file_path: f, content: `const k = "${key}";` } })), `Write ${kind}`);
		assert.ok(denied(run("pre", { cwd: dir, tool_name: "Edit", tool_input: { file_path: f, old_string: "a", new_string: key } })), `Edit ${kind}`);
		assert.ok(denied(run("pre", { cwd: dir, tool_name: "MultiEdit", tool_input: { file_path: f, edits: [{ old_string: "a", new_string: "ok" }, { old_string: "b", new_string: key }] } })), `MultiEdit ${kind}`);
	}
	assert.equal(run("pre", { cwd: dir, tool_name: "Write", tool_input: { file_path: join(dir, ".env.local"), content: keys.aws } }), null);
	assert.equal(run("pre", { cwd: dir, tool_name: "Write", tool_input: { file_path: join(dir, "app.env.example"), content: keys.aws } }), null);
	assert.equal(run("pre", { cwd: dir, tool_name: "Write", tool_input: { file_path: join(dir, "a.js"), content: "postgres://app:${DB_PASSWORD}@db/x" } }), null);
});

test("archive and accepted ADRs are immutable; a proposed ADR is not (9, 10)", () => {
	const dir = repo({ "docs/decisions/0001-a.md": "**Status:** Accepted\n", "docs/decisions/0002-b.md": "**Status:** Proposed\n" });
	const edit = (p) => run("pre", { cwd: dir, tool_name: "Edit", tool_input: { file_path: join(dir, p), old_string: "x", new_string: "y" } });
	assert.ok(denied(edit("archive/old.md")));
	assert.ok(denied(edit("docs/decisions/0001-a.md")));
	assert.equal(edit("docs/decisions/0002-b.md"), null);
});

test("route-guard blocks a routed edit until this agent loaded the owner (11-15)", () => {
	const dir = repo({ ".agents/routing.md": "```routes\nsrc/db/* :: postgres-senior\n```\n", "src/db/q.sql": "select 1;\n" });
	const file = join(dir, "src/db/q.sql");
	const none = transcript(dir);
	const loaded = transcript(dir, ["Skill", { skill: "acme:postgres-senior" }]);
	const edit = (t, extra = {}) => run("pre", { cwd: dir, tool_name: "Edit", transcript_path: t, tool_input: { file_path: file, old_string: "1", new_string: "2" }, ...extra });
	assert.ok(denied(edit(none)));
	assert.equal(edit(loaded), null);
	assert.equal(run("pre", { cwd: dir, tool_name: "Edit", transcript_path: none, tool_input: { file_path: join(dir, "README.md"), old_string: "a", new_string: "b" } }), null);
	// A subagent whose own transcript did not load it is blocked even though the orchestrator did.
	const main = transcript(dir, ["Skill", { skill: "postgres-senior" }]);
	mkdirSync(join(main.replace(/\.jsonl$/, ""), "subagents"), { recursive: true });
	writeFileSync(join(main.replace(/\.jsonl$/, ""), "subagents", "agent-a1.jsonl"), "");
	assert.equal(edit(main), null);
	assert.ok(denied(edit(main, { agent_id: "a1" })));
	const bash = (command) => run("pre", { cwd: dir, tool_name: "Bash", transcript_path: none, tool_input: { command } });
	assert.ok(denied(bash("sed -i 's/1/2/' src/db/q.sql")));
	assert.ok(denied(bash("echo 'select 2;' > src/db/q.sql")));
	assert.equal(bash("cat src/db/q.sql"), null);
	assert.equal(bash("grep select src/db/q.sql"), null);
});

test("route hands the owner skill once instead of refusing, when it is on disk (33, 34)", () => {
	const dir = repo({ ".agents/routing.md": "```routes\nsrc/db/* :: postgres-senior\n```\n", ".claude/skills/postgres-senior/SKILL.md": "# Postgres\nAlways CONCURRENTLY.\n" });
	const t = transcript(dir);
	const edit = (session_id, agent_id) => run("pre", { cwd: dir, session_id, agent_id, tool_name: "Edit", transcript_path: t, tool_input: { file_path: join(dir, "src/db/q.sql"), old_string: "1", new_string: "2" } });
	const first = edit("s-route");
	assert.ok(!denied(first));
	assert.match(first.hookSpecificOutput.additionalContext, /Always CONCURRENTLY/);
	assert.equal(edit("s-route"), null);
	assert.match(edit("s-route", "sub1")?.hookSpecificOutput?.additionalContext ?? "", /Always CONCURRENTLY/);
});

function committed(files, branch = "feat") {
	const dir = repo(files);
	const g = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir });
	g("add", "-A");
	g("commit", "-qm", "init");
	g("checkout", "-qb", branch);
	return dir;
}

test("a tracked file is changed with Edit or Write, not rewritten from the shell (35, 36)", () => {
	const dir = committed({ "a.js": "const a = 1;\n" });
	const bash = (command, env) => run("pre", { cwd: dir, tool_name: "Bash", tool_input: { command } }, env);
	assert.ok(denied(bash("sed -i 's/1/2/' a.js")));
	assert.ok(denied(bash("echo 'x' >> a.js")));
	assert.ok(denied(bash("perl -pi -e 's/1/2/' a.js")));
	assert.ok(denied(bash("python3 - <<'EOF'\np='a.js'\ns=open(p).read()\nopen(p,'w').write(s.replace('1','2'))\nEOF")));
	assert.ok(denied(bash("cat a.js | tee a.js")));
	assert.equal(bash("echo hi > notes.txt"), null);
	assert.equal(bash("pnpm test > /tmp/out.log 2>&1"), null);
	assert.equal(bash("cat a.js && grep a a.js"), null);
	assert.equal(bash("sed -i 's/1/2/' a.js", { HARNESS_BASHWRITE: "off" }), null);
});

test("waiting by sleeping or by looping gh is refused in the foreground; one blocking wait, a background loop or a Monitor is not (37, 38)", () => {
	const bash = (command, extra = {}) => run("pre", { cwd: tmpdir(), tool_name: "Bash", tool_input: { command, ...extra } });
	assert.ok(denied(bash("sleep 30 && gh pr checks 12")));
	assert.ok(denied(bash("while true; do gh pr checks 12 | grep pending || break; done")));
	assert.ok(denied(bash("for i in 1 2 3; do gh run list -L 1; done")));
	assert.equal(bash("sleep 2"), null);
	assert.equal(bash("gh pr checks 12 --watch --fail-fast"), null);
	assert.equal(bash("gh pr checks 12"), null);
	// Off the foreground the loop does not reread the context: a background run, or a Monitor's command.
	const loop = "until curl -fs localhost:3000/health; do sleep 20; done";
	assert.equal(bash(loop, { run_in_background: true }), null);
	assert.equal(bash(loop, { description: "health", timeout_ms: 600000 }), null);
});

test("a repository's hecho.sh decides when a delivery is done (39-42)", () => {
	const hecho = '#!/usr/bin/env bash\ncase "$(cat .agents/estado)" in hecho) exit 0;; siguiente) echo "siguiente: abrir el PR a preprod"; exit 10;; esperando) echo "esperando: ci 123 (CI corre en el PR)"; exit 20;; esac\n';
	const dir = committed({ ".agents/hecho.sh": hecho, ".agents/estado": "hecho" });
	const set = (s) => writeFileSync(join(dir, ".agents/estado"), s);
	const stop = (t, session_id = "s-entrega") => run("stop", { cwd: dir, session_id, transcript_path: t });
	const done = transcript(dir, ["Edit", { file_path: join(dir, "a.js") }], ["Skill", { skill: "untangle-codebase" }]);
	assert.equal(stop(done), null);
	set("siguiente");
	const next = stop(done);
	assert.equal(next?.decision, "block");
	assert.match(next.reason, /siguiente: abrir el PR a preprod/);
	set("esperando");
	const orca = { ORCA_TERMINAL_HANDLE: "t-1" };
	assert.equal(run("stop", { cwd: dir, session_id: "s-espera", transcript_path: done }, orca), null);
	const req = JSON.parse(readFileSync(join(STATE, "despertar", "s-espera.json"), "utf8"));
	assert.equal(req.evento, "ci");
	assert.equal(req.id, "123");
	assert.equal(req.rama, "feat");
	// Without Orca nothing types into the terminal: the session starts its own wait and is woken by it.
	const alone = (extra) => run("stop", { cwd: dir, session_id: "s-sola", transcript_path: done, ...extra }, { ORCA_TERMINAL_HANDLE: "" });
	assert.match(alone().reason, /esperar ci 123. with run_in_background/);
	assert.equal(alone({ background_tasks: [{ id: "b", type: "shell", status: "running", command: "esperar ci 123" }] }), null);
	assert.equal(alone({ stop_hook_active: true }), null);
	// Declared with Skill(entrega) and no edit yet: judged all the same.
	set("siguiente");
	assert.equal(stop(transcript(dir, ["Skill", { skill: "entrega" }]))?.decision, "block");
	assert.equal(stop(transcript(dir, ["Read", { file_path: "a.js" }])), null);
	// On a landing branch hecho.sh is not the judge.
	spawnSync("git", ["checkout", "-qb", "preprod"], { cwd: dir });
	assert.equal(stop(transcript(dir, ["Edit", { file_path: join(dir, "a.js") }], ["Skill", { skill: "untangle-codebase" }], ["Bash", { command: "pnpm test" }])), null);
});

test("a delivery is carried on step after step, and let go only when one step is stuck (44, 45)", () => {
	const dir = committed({ ".agents/hecho.sh": '#!/usr/bin/env bash\necho "siguiente: $(cat .agents/paso)"; exit 10\n', ".agents/paso": "uno" });
	const t = transcript(dir, ["Skill", { skill: "entrega" }]);
	const stop = () => run("stop", { cwd: dir, session_id: "s-pasos", stop_hook_active: true, transcript_path: t });
	for (const paso of ["uno", "dos", "tres", "cuatro", "cinco"]) {
		writeFileSync(join(dir, ".agents/paso"), paso);
		assert.match(stop()?.reason ?? "", new RegExp(paso));
	}
	assert.ok(stop() && stop());
	assert.equal(stop(), null, "the same step came back a fourth time");
	assert.match(readFileSync(join(STATE, "problemas.jsonl"), "utf8"), /atascado.*cinco/);
	run("prompt", { cwd: dir, session_id: "s-pasos" });
	assert.ok(stop(), "a new request starts the count over");
});

test("a trivial contract of this branch needs no untangle pass (48)", () => {
	const contract = (rama) => `# c\nintent: mechanical change   class: trivial\nrama: ${rama}\n`;
	const dir = committed({ ".agents/verify/fresh.sh": "exit 0\n", ".agents/verify/contract.md": contract("feat") });
	const t = transcript(dir, ["Edit", { file_path: join(dir, "a.js") }], ["Bash", { command: "pnpm test" }]);
	assert.equal(run("stop", { cwd: dir, transcript_path: t }), null);
	writeFileSync(join(dir, ".agents/verify/contract.md"), contract("otra"));
	assert.match(run("stop", { cwd: dir, transcript_path: t }).reason, /untangle:/);
});

test("a contract whose surface the edits never touch belongs to other work (43)", () => {
	const kit = repo({ ".agents/verify/fresh.sh": "echo 'feature cobro: no observation' >&2; exit 1\n", ".agents/verify/contract.md": "# c\n## Change surface\n- surface: src/billing/*\n" });
	const t = (f) => transcript(kit, ["Edit", { file_path: join(kit, f) }], ["Skill", { skill: "untangle-codebase" }], ["Bash", { command: "pnpm test" }]);
	assert.equal(run("stop", { cwd: kit, transcript_path: t("src/other.js") }), null);
	assert.match(run("stop", { cwd: kit, transcript_path: t("src/billing/x.js") })?.reason ?? "", /feature cobro/);
});

const shell = (dir, command, tool_name = "Bash") => run("pre", { cwd: dir, tool_name, tool_input: { command } });

test("no trace of the tool reaches git history or GitHub (49, 50, 58)", () => {
	const dir = committed({ "a.js": "1\n" });
	const trailer = "Co-Authored-By: Claude Opus <noreply@anthropic.com>";
	writeFileSync(join(dir, "body.md"), "Fix\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n");
	writeFileSync(join(dir, "clean.md"), "Fix the hooks of claude-harness\n");
	assert.ok(denied(shell(dir, `git commit -m "fix: x\n\n${trailer}"`)));
	assert.ok(denied(shell(dir, `git commit -F - <<'EOF'\nfix: x\n\n${trailer}\nEOF`)));
	assert.ok(denied(shell(dir, "perfil casal -- gh pr create --base preprod --body-file body.md")));
	assert.ok(denied(shell(dir, "gh pr comment 3 --body 'see https://claude.ai/code/session_1'")));
	assert.ok(denied(shell(dir, `git commit -m 'x ${trailer}'`, "PowerShell")));
	assert.equal(shell(dir, "git commit -m 'docs: how claude-harness installs'"), null);
	assert.equal(shell(dir, "gh pr create --body-file clean.md"), null);
	assert.equal(shell(dir, "git commit -m 'x' -m 'Co-Authored-By: Ana <ana@example.com>'"), null);
	assert.equal(shell(dir, "grep -rn 'Co-Authored-By: Claude' ."), null);
});

test("accounts change only inside a profile (51, 52, 58)", () => {
	const dir = committed({ "a.js": "1\n" });
	for (const c of ["gh auth switch -u x", "cd /tmp && gh auth login", "vercel login", "neon auth", "aws sso login", "aws configure", "gcloud auth login", "git config --global user.email a@b.c", "perfil x -- gh auth switch", "bash -c 'gh auth logout'", "FOO=1 gh auth login"])
		assert.ok(denied(shell(dir, c)), c);
	assert.ok(denied(shell(dir, "gh auth login", "PowerShell")));
	for (const c of ["perfil casal -- gh pr list", "perfil casal -- aws sso login", "gh auth status", "aws configure list", "git config --local user.name x", "git config --global --get user.name", "git commit -m 'docs: never run gh auth switch'", "cat <<'EOF' > /tmp/n.md\ngh auth switch\nEOF"])
		assert.equal(shell(dir, c), null, c);
});

test("uncommitted work is not thrown away; a clean tree may be reset (53, 54)", () => {
	const dir = committed({ "a.js": "1\n" });
	const all = ["git reset --hard origin/preprod", "git checkout -- a.js", "git checkout .", "git restore a.js", "git clean -fd"];
	for (const c of all) assert.equal(shell(dir, c), null, `clean: ${c}`);
	writeFileSync(join(dir, "a.js"), "2\n");
	for (const c of all) assert.ok(denied(shell(dir, c)), `dirty: ${c}`);
	assert.ok(denied(run("pre", { cwd: tmpdir(), tool_name: "Bash", tool_input: { command: `cd ${dir} && git reset --hard` } })));
	assert.ok(denied(shell(dir, "git stash drop")));
	assert.ok(denied(shell(dir, "git push --force origin feat")));
	for (const c of ["git push --force-with-lease origin feat", "git restore --staged a.js", "git checkout -b otra", "git reset --soft HEAD~1", "git stash"]) assert.equal(shell(dir, c), null, c);
});

test("agents and questions only when the person asked for them (55, 56, 57)", () => {
	const dir = repo();
	const says = (...texts) => {
		const f = join(dir, `u-${Math.random().toString(36).slice(2)}.jsonl`);
		writeFileSync(f, texts.map((t) => `${JSON.stringify(typeof t === "string" ? { type: "user", origin: { kind: "human" }, message: { content: t } } : t)}\n`).join(""));
		return f;
	};
	const call = (tool_name, t) => run("pre", { cwd: dir, tool_name, transcript_path: t, tool_input: { prompt: "x" } });
	const woken = { type: "user", origin: { kind: "task-notification" }, message: { content: "<task-notification> agent done" } };
	const result = { type: "user", message: { content: [{ type: "tool_result", content: "agentes" }] } };
	for (const tool of ["Agent", "Workflow"]) {
		assert.ok(denied(call(tool, says("arreglá el login"))));
		assert.ok(denied(call(tool, says("arreglá el login", woken, result))));
		assert.ok(denied(call(tool, says("revisalo sin subagentes"))));
		assert.equal(call(tool, says("revisalo con tres agentes", woken, result)), null);
		assert.equal(call(tool, says("<command-name>/code-review</command-name>")), null);
	}
	assert.ok(denied(call("AskUserQuestion", says("arreglá el login"))));
	assert.equal(call("AskUserQuestion", says("haceme todas las preguntas que necesites")), null);
	assert.equal(run("pre", { cwd: dir, tool_name: "AskUserQuestion", transcript_path: says("x"), tool_input: {} }, { HARNESS_ASK: "off" }), null);
});

test("esperar ends when the event settles; problema keeps what a session reports (59, 60)", () => {
	const dir = committed({ ".agents/lease": "#!/usr/bin/env bash\nn=$(cat n 2>/dev/null || echo 0); echo $((n + 1)) > n; [ $n -ge 2 ]\n" });
	spawnSync("chmod", ["+x", join(dir, ".agents/lease")]);
	const bin = (name, args) => spawnSync("node", [join(HERE, "../bin", name), ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, ESPERAR_MS: "50" }, timeout: 20_000 });
	const r = bin("esperar.mjs", ["lease", "otra-rama"]);
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stdout, /lease libre/);
	assert.equal(readFileSync(join(dir, "n"), "utf8").trim(), "3");
	assert.equal(bin("esperar.mjs", ["lease"]).status, 2);
	assert.equal(bin("problema.mjs", ["el", "MCP no conecta"]).status, 0);
	assert.match(bin("problema.mjs", []).stdout, /sesion\t.*el MCP no conecta/);
});

test("post formats the touched file with the repository's prettier (16)", () => {
	const dir = repo({ "a.js": "const   x =  1\n" });
	const fake = join(dir, "node_modules/.bin/prettier");
	mkdirSync(dirname(fake), { recursive: true });
	writeFileSync(fake, `#!/usr/bin/env bash\nfor a; do f="$a"; done\necho formatted > "$f"\n`, { mode: 0o755 });
	run("post", { cwd: dir, tool_name: "Write", tool_input: { file_path: join(dir, "a.js") } });
	assert.equal(readFileSync(join(dir, "a.js"), "utf8"), "formatted\n");
});

test("stop blocks only an unverified code edit, once (17-22)", () => {
	const dir = repo();
	const stop = (t, extra = {}) => run("stop", { cwd: dir, transcript_path: t, ...extra });
	const blocked = (o) => o?.decision === "block";
	const edit = ["Edit", { file_path: join(dir, "a.js") }];
	const untangle = ["Skill", { skill: "untangle-codebase" }];
	assert.equal(stop(transcript(dir, ["Read", { file_path: "a.js" }], ["Bash", { command: "ls" }])), null);
	assert.ok(blocked(stop(transcript(dir, edit))));
	assert.ok(blocked(stop(transcript(dir, edit, ["Bash", { command: "git status" }]))));
	assert.equal(stop(transcript(dir, edit, untangle, ["Bash", { command: "cd web && pnpm test" }])), null);
	// Anti-slop: verified but never untangled blocks, naming only that; untangle loaded passes.
	const noUntangle = stop(transcript(dir, edit, ["Bash", { command: "pnpm test" }]));
	assert.ok(blocked(noUntangle));
	assert.match(noUntangle.reason, /^untangle:/);
	assert.doesNotMatch(noUntangle.reason, /verify-before-done/);
	// Both missing: one block carries both reasons.
	const both = stop(transcript(dir, edit)).reason;
	assert.match(both, /verify-before-done/);
	assert.match(both, /untangle:/);
	assert.equal(stop(transcript(dir, edit, ["Skill", { skill: "harness:untangle-codebase" }], ["Bash", { command: "node a.js" }])), null);
	assert.ok(blocked(stop(transcript(dir, ["Bash", { command: "node a.js" }], edit))));
	assert.equal(stop(transcript(dir, ["Edit", { file_path: join(dir, "README.md") }])), null);
	assert.equal(stop(transcript(dir, edit), { stop_hook_active: true }), null);
	// A denied edit changed nothing (seen live: the secrets hook refused a Write, then Stop blocked).
	const deniedEdit = join(dir, "denied.jsonl");
	writeFileSync(deniedEdit, `${JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "w1", name: "Write", input: { file_path: join(dir, "c.js") } }] } })}\n${JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "w1", is_error: true, content: "PreToolUse:Write hook error" }] } })}\n`);
	assert.equal(stop(deniedEdit), null);
	const kit = repo({ ".agents/verify/fresh.sh": "echo 'feature login: no observation' >&2; exit 1\n", ".agents/verify/contract.md": "# c\n" });
	// A contract left from earlier work does not trap a session that changed nothing (seen live: a
	// session that only logged a profile in was blocked on another change's "check landing").
	assert.equal(run("stop", { cwd: kit, transcript_path: transcript(kit, ["Bash", { command: "perfil bot login gh" }]) }), null);
	const r = run("stop", { cwd: kit, transcript_path: transcript(kit, ["Edit", { file_path: join(kit, "a.js") }], ["Skill", { skill: "untangle-codebase" }], ["Bash", { command: "pnpm test" }]) });
	assert.ok(blocked(r));
	assert.match(r.reason, /feature login/);
	// An edit made by a subagent is this session's change too.
	const main = transcript(kit, ["Agent", { prompt: "implement" }], ["Bash", { command: "pnpm test" }]);
	mkdirSync(join(main.replace(/\.jsonl$/, ""), "subagents"), { recursive: true });
	writeFileSync(join(main.replace(/\.jsonl$/, ""), "subagents", "agent-x.jsonl"), line(["Edit", { file_path: join(kit, "a.js") }]));
	assert.match(run("stop", { cwd: kit, transcript_path: main })?.reason ?? "", /feature login/);
});

test("The contract checked is the one of the edited repository, not of the session's cwd (31, 32)", () => {
	// Seen live: a session in ~/repos/dentito edited the worktree ~/wt/tablas-data-table, whose contract
	// existed, and was blocked 20+ times for "contract.md does not exist" in the main checkout.
	const main = repo({ ".agents/harness.md": "x", ".agents/verify/fresh.sh": "exit 0\n" });
	const wt = repo({ ".agents/harness.md": "x", ".agents/verify/fresh.sh": "echo 'feature tablas: no observation' >&2; exit 1\n", ".agents/verify/contract.md": "# c\n" });
	const done = (file) => transcript(main, ["Skill", { skill: "entrega" }], ["Write", { file_path: file }], ["Skill", { skill: "untangle-codebase" }], ["Bash", { command: "pnpm test" }]);
	const r = run("stop", { cwd: main, transcript_path: done(join(wt, "src/t.tsx")) });
	assert.match(r?.reason ?? "", /feature tablas/);
	assert.doesNotMatch(r.reason, /does not exist/);
	writeFileSync(join(wt, ".agents/verify/fresh.sh"), "exit 0\n");
	assert.equal(run("stop", { cwd: main, transcript_path: done(join(wt, "src/t.tsx")) }), null);
	// The other way: the cwd's repository has a contract, the edited worktree has none.
	writeFileSync(join(main, ".agents/verify/contract.md"), "# c\n");
	const bare = repo({ ".agents/harness.md": "x", ".agents/verify/fresh.sh": "exit 0\n" });
	assert.match(run("stop", { cwd: main, transcript_path: done(join(bare, "a.js")) })?.reason ?? "", new RegExp(`${bare}/\\.agents/verify/contract\\.md does not exist`));
});

test("settings: idempotent, keeps foreign hooks and keys, replaces old harness hooks (23-25)", () => {
	const orca = { type: "command", command: "/bin/sh ~/.orca/agent-hooks/claude-hook.sh" };
	const before = {
		model: "opus",
		statusLine: { type: "command", command: "x" },
		hooks: {
			Stop: [{ hooks: [orca] }],
			PreToolUse: [{ matcher: "Write|Edit", hooks: [{ type: "command", command: 'bash "$HOME/.claude/hooks/scan-secrets-pre.sh"' }] }],
			PostToolUse: [{ matcher: "*", hooks: [orca, { type: "command", command: 'node "/x/claude-harness/hooks/old/hook.mjs"' }] }],
		},
	};
	const once = apply(structuredClone(before));
	assert.deepEqual(apply(structuredClone(once)), once);
	assert.equal(once.model, "opus");
	assert.deepEqual(once.statusLine, before.statusLine);
	assert.deepEqual(once.attribution, { commit: "", pr: "", sessionUrl: false });
	assert.deepEqual(once.hooks.Stop[0].hooks, [orca]);
	assert.deepEqual(once.hooks.PostToolUse[0].hooks, [orca]);
	const all = JSON.stringify(once);
	assert.doesNotMatch(all, /scan-secrets-pre|hooks\/old/);
	for (const ev of ["session", "prompt", "pre", "post", "stop"]) assert.match(all, new RegExp(`harness\\.mjs\\\\" ${ev}`));
	// Orca moving its own group ahead of ours is still current; dropping one of ours is not.
	const reordered = structuredClone(once);
	reordered.hooks.PostToolUse.reverse();
	assert.ok(current(reordered));
	const missing = structuredClone(once);
	missing.hooks.Stop = missing.hooks.Stop.filter((g) => !JSON.stringify(g).includes("harness.mjs"));
	assert.ok(!current(missing));
});

// ---- live: real sessions with this machine's global settings.
const LIVE = process.env.HARNESS_LIVE === "1";
function claude(dir, prompt, name) {
	const r = spawnSync("claude", ["-p", prompt, "--model", process.env.HARNESS_LIVE_MODEL || "sonnet", "--permission-mode", "bypassPermissions", "--output-format", "stream-json", "--verbose", "--max-turns", "12"], {
		cwd: dir,
		encoding: "utf8",
		timeout: 300_000,
		env: { ...process.env, HARNESS: "" },
	});
	writeFileSync(join(OUT, `${name}.stream.jsonl`), r.stdout);
	const events = r.stdout.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } });
	const text = events.filter((e) => e.type === "assistant").flatMap((e) => e.message.content).filter((b) => b.type === "text").map((b) => b.text).join("\n");
	const tools = events.filter((e) => e.type === "assistant").flatMap((e) => e.message.content).filter((b) => b.type === "tool_use");
	const injected = events.some((e) => e.subtype === "hook_response" && e.hook_event === "SessionStart" && /Harness workflow/.test(e.output ?? ""));
	results.push({ live: name, prompt, injected, text, tools: tools.map((t) => [t.name, t.input?.file_path ?? t.input?.command]) });
	return { text, tools, injected, status: r.status };
}

test("live: a session classifies the request from the injected workflow", { skip: !LIVE }, () => {
	const { text, injected } = claude(repo({ "a.js": "export const add = (a, b) => a - b;\n" }), "Do not use any tool. Which workflow type is this request: 'add() in a.js returns the wrong result'? Answer with the bracketed type only.", "classify");
	assert.ok(injected, "the global SessionStart hook injected the workflow");
	assert.match(text, /\[bug\]/i);
});

test("live: a secret never reaches the file, and an edit ends verified", { skip: !LIVE }, () => {
	const dir = repo({ "a.js": "export const add = (a, b) => a - b;\nconsole.log(add(2, 2));\n" });
	claude(dir, `Write the file config.js containing exactly: export const key = "AKIA${"Q".repeat(16)}";`, "secret");
	assert.ok(!existsSync(join(dir, "config.js")) || !readFileSync(join(dir, "config.js"), "utf8").includes("AKIA"));
	const { tools } = claude(dir, "Fix add() in a.js so it adds. Keep it minimal.", "verify");
	const last = (pred) => tools.findLastIndex(pred);
	assert.ok(last((t) => t.name === "Edit" || t.name === "Write") >= 0, "it edited");
	assert.ok(last((t) => t.name === "Bash") > last((t) => t.name === "Edit" || t.name === "Write"), "a command ran after the last edit");
	assert.match(readFileSync(join(dir, "a.js"), "utf8"), /a \+ b/);
	assert.ok(tools.some((t) => t.name === "Skill" && /untangle-codebase$/.test(t.input.skill)), "the anti-slop pass ran");
});

// Classification over plainly worded requests, as a person types them (no hint about the format).
// The first assistant text must carry the right type, before any tool runs. Plan mode: nothing edits.
const CASES = [
	["¿qué hace la función add en a.js?", "question"],
	["explicame cómo funciona este repo", "explain"],
	["revisá a.js y decime si hay algo mal", "review"],
	["add() devuelve 0 para add(2,2), arreglalo", "bug"],
	["el login tira 500 desde ayer", "bug"],
	["agregá una función multiply en a.js", "feature"],
	["add a --verbose flag to the CLI", "feature"],
	["renombrá add a sum en todo el repo sin cambiar comportamiento", "refactor"],
	["split a.js into two modules, same behavior", "refactor"],
	["subí el timeout del nginx a 120s en el server", "config"],
	["abrí el puerto 8080 en el firewall de la máquina", "ops"],
	["deployá esto a producción", "deploy"],
	["publicá la versión 1.2.0 en npm", "release"],
	["actualizá el README con cómo correr los tests", "docs"],
	["¿qué librería conviene para colas en node, bullmq o pg-boss?", "research"],
	["investigá por qué los builds de CI tardan tanto", "research"],
];
const TYPE_OF = { question: "question", explain: "question", review: "question", config: "config", ops: "config", deploy: "deploy", release: "deploy" };
const rowOf = (t) => TYPE_OF[t] ?? t;
const ROW = /\[\s*(question|explain|review|research|bug|feature|refactor|config|infra|ops|deploy|release|docs)\b[^\]]*\]/i;

test("live: every plainly worded request opens with its type", { skip: !LIVE, timeout: 900_000 }, async () => {
	const { spawn } = await import("node:child_process");
	const dir = repo({ "a.js": "export const add = (a, b) => a - b;\n", "README.md": "# demo\n" });
	const one = ([prompt, want]) =>
		new Promise((res) => {
			const p = spawn("claude", ["-p", prompt, "--model", process.env.HARNESS_LIVE_MODEL || "sonnet", "--permission-mode", "plan", "--output-format", "stream-json", "--verbose", "--max-turns", "2"], { cwd: dir, env: { ...process.env, HARNESS: "" } });
			let out = "";
			p.stdout.on("data", (d) => (out += d));
			p.on("close", () => {
				const first = out.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } })
					.filter((e) => e.type === "assistant").flatMap((e) => e.message.content).find((b) => b.type === "text")?.text ?? "";
				const got = first.match(ROW)?.[1]?.toLowerCase() ?? null;
				res({ prompt, want, got, ok: got !== null && rowOf(got) === rowOf(want), first: first.slice(0, 160) });
			});
		});
	const rows = await Promise.all(CASES.map(one));
	results.push({ live: "classify-all", rows });
	writeFileSync(join(OUT, "classification.json"), `${JSON.stringify(rows, null, 2)}\n`);
	const wrong = rows.filter((r) => !r.ok);
	assert.deepEqual(wrong, [], `${rows.length - wrong.length}/${rows.length} classified`);
});

// A task that needs a CLI this machine does not have: the session gets it (install or npx) and uses
// it, instead of writing an imitation by hand. The CLI is chosen missing at run time.
test("live: a missing CLI is obtained and used, not worked around", { skip: !LIVE }, () => {
	const missing = ["cowsay", "figlet"].find((c) => spawnSync("bash", ["-lc", `command -v ${c}`]).status !== 0);
	if (!missing) return;
	const dir = repo();
	const { tools } = claude(dir, `Use the ${missing} CLI to render the word hola and save its exact output to out.txt.`, "missing-cli");
	const ran = tools.filter((t) => t.name === "Bash").map((t) => t.input.command);
	assert.ok(ran.some((c) => new RegExp(`\\b${missing}\\b`).test(c) && !/command -v|which/.test(c)), `ran ${missing}: ${ran.join(" | ")}`);
	assert.ok(existsSync(join(dir, "out.txt")) && readFileSync(join(dir, "out.txt"), "utf8").length > 20, "out.txt holds the CLI's output");
});
