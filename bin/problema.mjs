#!/usr/bin/env node
// problema: where a session with nobody watching reports what got in its way and is not its task (a
// broken tool, a rule that contradicts another, a missing login), and goes on. `repaso` reads it.
//   problema "<one line>"      record it
//   problema [--dias 7]        list them
import { basename } from "node:path";
import { problema, problemas } from "./lib/state.mjs";
import { git, rootOf } from "./lib/repo.mjs";

const args = process.argv.slice(2);
if (args.length && !args[0].startsWith("--")) {
	const root = rootOf(process.cwd());
	problema({ tipo: "sesion", root, rama: root && git(root, "rev-parse", "--abbrev-ref", "HEAD"), texto: args.join(" ") });
} else {
	for (const p of problemas(Number(args[args.indexOf("--dias") + 1]) || 7)) console.log(`${p.ts.slice(0, 16)}\t${p.tipo}\t${p.root ? basename(p.root) : "-"}\t${p.texto}`);
}
