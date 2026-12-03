#!/usr/bin/env node
// Structural check of a gate run report (schema v1, references/run-report.md): it parses, says
// schemaVersion 1, carries every top-level section, and its run names a head and a verdict.
// The repository's own rules judge the content (nomenclator: scripts/gate-rules.mjs reportRules).
//   validate-run-report.mjs <run-report.json> [--structural]
import { readFileSync } from "node:fs";

const SECTIONS = ["run", "execution", "contract", "provenance", "risk", "claim_inventory", "properties",
	"stage_receipts", "assumptions", "lenses", "deterministic", "findings", "exemptions", "issue_candidates"];
const VERDICTS = ["pass", "findings", "incomplete"];

const file = process.argv[2];
if (!file) {
	console.error("usage: validate-run-report.mjs <run-report.json> [--structural]");
	process.exit(2);
}
let report;
try {
	report = JSON.parse(readFileSync(file, "utf8"));
} catch (e) {
	console.log(`report: ${file} is not readable JSON (${e.message})`);
	process.exit(1);
}
const problems = [];
if (report.schemaVersion !== 1) problems.push(`schemaVersion is ${JSON.stringify(report.schemaVersion)}, not 1`);
for (const s of SECTIONS) if (!(s in report)) problems.push(`missing section \`${s}\``);
if (!report.run?.head) problems.push("run.head is missing");
if (!VERDICTS.includes(report.run?.verdict)) problems.push(`run.verdict must be one of ${VERDICTS.join(", ")}`);
for (const p of problems) console.log(`report: ${p}`);
if (problems.length) process.exit(1);
console.log(`report: pass (${report.run.verdict} @ ${String(report.run.head).slice(0, 12)})`);
