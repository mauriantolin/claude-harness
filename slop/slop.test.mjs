// The shared slop rules fire on each pattern they name, in .ts and .tsx, and stay quiet on clean code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const config = join(here, "sgconfig.yml");
const have = spawnSync("ast-grep", ["--version"]).status === 0;

const SLOP = `export function f(x: unknown) {
  try { return JSON.parse(String(x)); } catch { return null; }
}
const u = process.env.API_URL || "http://localhost";
const y = (x as any).z;
const w = x as unknown as number;
export * from "./b";
// eslint-disable-next-line
const z = 1;
// @ts-expect-error
const q: number = "a";
`;
const CLEAN = `export function f(x: string): number {
  return Number.parseInt(x, 10);
}
// eslint-disable-next-line no-console -- the CLI prints its result
console.log(f("1"));
`;

function scan(dir) {
	const r = spawnSync("ast-grep", ["scan", "-c", config, "--json=compact", dir], { encoding: "utf8" });
	return JSON.parse(r.stdout || "[]").map((m) => `${m.ruleId}@${m.file.split("/").pop()}`);
}

test("every shared rule fires on its pattern, in .ts and .tsx", { skip: !have && "ast-grep not installed" }, () => {
	const dir = mkdtempSync(join(tmpdir(), "slop-"));
	writeFileSync(join(dir, "a.ts"), SLOP);
	writeFileSync(join(dir, "a.tsx"), SLOP);
	const hits = new Set(scan(dir));
	const rules = readdirSync(join(here, "ast-grep")).map((f) => f.replace(/\.yml$/, ""));
	for (const rule of rules) for (const file of ["a.ts", "a.tsx"]) assert.ok(hits.has(`${rule}@${file}`), `${rule} did not fire on ${file}`);
});

test("clean code with a justified disable passes", { skip: !have && "ast-grep not installed" }, () => {
	const dir = mkdtempSync(join(tmpdir(), "slop-"));
	writeFileSync(join(dir, "ok.ts"), CLEAN);
	assert.deepEqual(scan(dir), []);
});
