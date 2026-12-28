// End to end over heavy-gate: the hook spawned as Claude Code spawns it, its rewritten command
// run by bash as the Bash tool runs it, and the real `heavy` queue (machine/heavy-gate/heavy)
// in a throwaway HEAVY_HOME, so the machine's own queue and slots are never touched.
// Each run leaves its queue log in $HEAVY_E2E_OUT (default: a temp dir), the artifact to read back.
//
// Ways it can fail, written before the tests:
//   classifier
//    1. wraps a light command: `grep 'jest' x`, a commit message that mentions vitest, `cat package.json`
//    2. misses a heavy form agents write here: `pnpm --filter web test`, `pnpm vitest run`,
//       `npx tsc --noEmit`, `perfil casal -- pnpm build`, `cd x && pnpm test`, `playwright test`
//    3. drops the tool_input fields it does not own (timeout, description, run_in_background)
//    4. wraps when `heavy` is not installed, so the command dies with "command not found"
//    5. ignores its off switches (HARNESS_HEAVY_GATE=off, HEAVY_BYPASS=1)
//    6. wraps a command that already starts with heavy (double queueing)
//   rewritten command
//    7. runs under /bin/sh (dash on Ubuntu), so `[[`, `source` and pipefail break
//    8. loses the exit code or the output of the original command
//   queue
//    9. lets more than `slots` jobs run at once
//   10. is not first come, first served
//   11. a cancelled job leaves its workers alive (process group not reaped)
//   12. a nested `heavy` inside a job deadlocks waiting for a slot its parent holds
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const HEAVY = join(HERE, "..", "..", "machine", "heavy-gate", "heavy");
const OUT = process.env.HEAVY_E2E_OUT || mkdtempSync(join(tmpdir(), "heavy-gate-e2e-"));
// The suite itself may run inside a `heavy` job (the hook wraps `node --test`): its queue variables
// would make every nested `heavy` pass straight through and the queue tests meaningless.
const BASE = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^HEAVY_(HELD|SLOTS|MIN_FREE|HOME)$/.test(k)));

function home(config) {
	const dir = mkdtempSync(join(tmpdir(), "heavy-home-"));
	writeFileSync(join(dir, "config.json"), JSON.stringify({ slots: 1, min_free: 0, poll_s: 0.1, ...config }));
	return dir;
}

function hook(command, { env = {}, input = {} } = {}) {
	const r = spawnSync("bash", [join(HERE, "hook.sh")], {
		input: JSON.stringify({ tool_name: "Bash", tool_input: { command, ...input } }),
		encoding: "utf8",
		env: { ...BASE, HEAVY_BIN: HEAVY, HARNESS_HEAVY_GATE: "", HEAVY_DISABLE: "", ...env },
	});
	assert.equal(r.status, 0, r.stderr);
	return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.updatedInput : null;
}

const logOf = (h) =>
	readFileSync(join(h, "log.jsonl"), "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l));

test("light commands pass untouched", () => {
	for (const c of [
		"grep -rn 'jest' src",
		"cat package.json",
		"git status",
		"git commit -F - <<'EOF'\nfix: make vitest config faster\npnpm test passes\nEOF",
		"echo 'npm run build'",
		"pnpm install",
		"pnpm perfil casal estado",
	])
		assert.equal(hook(c), null, c);
});

test("heavy forms are wrapped in heavy + bash, keeping the other tool_input fields", () => {
	for (const c of [
		"pnpm --filter web test",
		"pnpm vitest run src/a.test.ts",
		"npx tsc --noEmit",
		"perfil casal -- pnpm build",
		"cd apps/web && pnpm test",
		"npx playwright test e2e/",
		"timeout 600 npx vitest run",
		"pnpm -r typecheck",
		"npm run lint",
	]) {
		const out = hook(c, { input: { timeout: 600000, description: "d", run_in_background: true } });
		assert.ok(out, `not wrapped: ${c}`);
		assert.match(out.command, /^\S*heavy \/bin\/bash -c /, c);
		assert.deepEqual({ ...out, command: undefined }, { command: undefined, timeout: 600000, description: "d", run_in_background: true });
	}
});

test("off switches, a missing heavy and an already-queued command pass untouched", () => {
	assert.equal(hook("pnpm test", { env: { HARNESS_HEAVY_GATE: "off" } }), null);
	assert.equal(hook("pnpm test", { env: { HEAVY_DISABLE: "1" } }), null);
	assert.equal(hook("HEAVY_BYPASS=1 pnpm test"), null);
	assert.equal(hook("heavy pnpm test"), null);
	assert.equal(hook("pnpm test", { env: { HEAVY_BIN: "/nonexistent/heavy", PATH: "/usr/bin:/bin" } }), null);
});

test("the rewritten command runs under bash and keeps output and exit code", () => {
	const h = home({ slots: 2 });
	const original = "set -o pipefail; [[ 1 == 1 ]] && echo bash-ok; npx tsc --version >/dev/null 2>&1 || true; exit 7";
	const out = hook(original);
	assert.ok(out);
	const r = spawnSync("bash", ["-c", out.command], { encoding: "utf8", env: { ...BASE, HEAVY_HOME: h } });
	assert.equal(r.stdout.trim(), "bash-ok", r.stderr);
	assert.equal(r.status, 7);
	assert.deepEqual(
		logOf(h).map((e) => e.event),
		["start", "end"],
	);
});

test("the queue runs one job per slot, first come first served, and nested heavy passes through", async () => {
	const h = home({ slots: 1 });
	const jobs = [];
	for (let i = 0; i < 4; i++) {
		// A job that calls heavy again inside: with one slot it would deadlock unless nesting passes through.
		const cmd = `echo start-${i} >> ${h}/order; "${HEAVY}" sleep 0.4; echo end-${i} >> ${h}/order`;
		jobs.push(
			new Promise((res) => spawn(HEAVY, ["bash", "-c", cmd], { env: { ...BASE, HEAVY_HOME: h } }).on("exit", res)),
		);
		// Arrival order: the next job is spawned only once this one is in the queue (running or queued),
		// since a fixed delay loses to a slow interpreter start on a loaded machine.
		while (!existsSync(join(h, "log.jsonl")) || new Set(logOf(h).filter((e) => e.event !== "end").map((e) => e.pid)).size <= i)
			await new Promise((r) => setTimeout(r, 20));
	}
	const codes = await Promise.all(jobs);
	assert.deepEqual(codes, [0, 0, 0, 0]);
	const order = readFileSync(join(h, "order"), "utf8").trim().split("\n");
	assert.deepEqual(order, ["start-0", "end-0", "start-1", "end-1", "start-2", "end-2", "start-3", "end-3"]);
	const log = logOf(h);
	assert.equal(log.filter((e) => e.event === "start").length, 4, "nested calls must not take a slot");
	assert.ok(log.filter((e) => e.event === "queued").length >= 3);
	mkdirSync(OUT, { recursive: true });
	cpSync(join(h, "log.jsonl"), join(OUT, "queue-fifo.log.jsonl"));
	writeFileSync(join(OUT, "queue-fifo.order.txt"), `${order.join("\n")}\n`);
});

test("cancelling a job kills its whole process group", async () => {
	const h = home({ slots: 1 });
	const pidFile = join(h, "worker.pid");
	const p = spawn(HEAVY, ["bash", "-c", `sleep 60 & echo $! > ${pidFile}; wait`], { env: { ...BASE, HEAVY_HOME: h } });
	for (let i = 0; i < 50; i++) {
		try {
			readFileSync(pidFile);
			break;
		} catch {
			await new Promise((r) => setTimeout(r, 100));
		}
	}
	const worker = Number(readFileSync(pidFile, "utf8"));
	p.kill("SIGTERM");
	const alive = () => {
		try {
			process.kill(worker, 0);
			return true;
		} catch {
			return false;
		}
	};
	for (let i = 0; i < 20 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
	const survived = alive();
	if (survived) process.kill(worker, "SIGKILL");
	p.kill("SIGKILL");
	assert.equal(survived, false, "worker survived its cancelled job");
});
