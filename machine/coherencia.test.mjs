// Ways the coherence check can fail, written before it:
//   1. a contradiction seen in a real repository in Dec 2026 is not reported   2. a coherent repository is reported
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { harness, repo } from "./coherencia.mjs";

function make(files) {
	const dir = mkdtempSync(join(tmpdir(), "coherencia-"));
	for (const [p, body] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, p)), { recursive: true });
		writeFileSync(join(dir, p), body);
	}
	return dir;
}
const GOOD = {
	".agents/harness.md": "# H\nLo delegado se hace sin preguntar.\n",
	".agents/autoridad.yml": "delegado:\n  - commit\n  - push\n  - pr\n  - promote:preprod\nhumano:\n  - promote:main\n",
	".agents/routing.md": "```routes\nsrc/* :: mine\n```\n",
	".agents/hecho.sh": "", ".agents/verify/check.sh": "", ".agents/verify/observe.sh": "", ".agents/verify/fresh.sh": "", ".agents/verify/doctor.sh": "",
	".claude/skills/mine/SKILL.md": "x",
	".claude/settings.json": '{"hooks":{"Stop":[{"hooks":[{"command":"node \\"$CLAUDE_PROJECT_DIR/scripts/hooks/a.mjs\\""}]}]}}',
	"scripts/hooks/a.mjs": "",
	"AGENTS.md": "`pnpm promote main` pide un sí que nombre la acción. Ver [H](.agents/harness.md).\n",
};

test("each contradiction found in the real repositories is reported; the coherent one is not (1, 2)", () => {
	assert.deepEqual(repo(make(GOOD)), []);
	const cases = [
		[{ "AGENTS.md": "Commit, push, PR y merge piden un sí explícito que nombre la acción.\n" }, /asks for a yes for push/],
		[{ "AGENTS.md": "Se lleva con `pnpm promote preprod` (con el sí de la persona).\n" }, /promote:preprod/],
		[{ ".claude/settings.json": '{"x":"$CLAUDE_PROJECT_DIR/scripts/hooks/b.mjs"}' }, /never checks anything/],
		[{ "AGENTS.md": "un Write sobre esa ruta se\nbloquea hasta que el agente cargó la skill\n" }, /hands the owner skill/],
		[{ ".agents/harness.md": "`.agents/lease estado|tomar|soltar`\n" }, /status, take and release/],
		[{ ".agents/routing.md": "```routes\nsrc/* :: nope\n```\n" }, /not in the repository/],
		[{ "AGENTS.md": "Ver [x](docs/no.md)\n" }, /does not exist/],
		[{ ".agents/autoridad.yml": "delegado:\n  - push\nhumano:\n  - push\n" }, /both delegado and humano/],
	];
	for (const [files, want] of cases) assert.match(repo(make({ ...GOOD, ...files })).join("\n"), want);
});

test("this harness is coherent", () => assert.deepEqual(harness(), []));
