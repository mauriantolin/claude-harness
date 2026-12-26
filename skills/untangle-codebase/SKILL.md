---
name: untangle-codebase
description: Anti-slop pass. Runs on every code change before its session ends, except one whose contract is trivial (the Stop hook checks it): untangle the change so it adds no hidden links, needless links, surplus or special cases. With the argument `all`, untangle the whole codebase.
argument-hint: "[all | area to focus on]"
---

# Untangle

One question, asked of every piece: **should these pieces change together?** Code that gets it wrong is slop.

With `all` (or when the user asks to untangle the codebase): follow [references/full-pass.md](references/full-pass.md) instead, keeping a decision log as in [the example](references/decision-log-example.md).

## The change (default)

1. Read your diff: `git diff` plus untracked files. Only what this session changed and what it touches.
2. Run the repository's deterministic slop gate first (`pnpm slop-gate` or what its harness names) and fix every new violation; never add a baseline entry to pass. What it already decides (casts, swallowed catches, env defaults, dead exports, duplicates, cycles) is not reviewed again by hand.
3. Check each kind the machine cannot see and fix what you find in the same change:
   - **Hidden links:** a copied value or logic, a global or file another module sets, a feature spread across layer folders, a call order callers must just know.
   - **Needless links:** a caller using internals, stable code importing something more volatile, a general function with one workflow's parameter, a shallow module.
   - **Surplus:** a pass-through wrapper, config or an extension point for something that never varies, dead code, a comment that restates the code, a test that cannot fail.
   - **Special cases:** an `if` for one value, a parameter for one caller, a swallowed exception, a retry or sleep, a disabled test. Remove each one the design makes unnecessary; one that stays needs a reason the code cannot show.
4. Fix the cause, not the instance: one change that removes several findings beats one patch per finding.
5. Rerun the check your task row names, since behavior must stay as intended.
6. Report in one line per finding: what it was, and fixed or kept with its reason. Nothing found is a valid result; say it.
