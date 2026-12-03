---
name: entrega
description: "Take one change from request to delivered on the landing branch (preprod, preview) without stopping: contrato → implement → observe → gate → push → CI → promote → observe on the landing environment, ending only when .agents/hecho.sh exits 0. Uses .agents/autoridad.yml so delegated actions are never asked about. Use when the user says take this to preprod/preview, fix this, implement this, or resume an interrupted change. Not for a question with no code change, or for reviewing someone else's PR (gate)."
---

# Entrega

```text
contrato → implement → observe → gate → push → ci-wait → promote → observe on landing → hecho.sh = 0
```

The run ends when `bash .agents/hecho.sh` exits 0, not when the work looks done.

## 0. Enter

1. `estado` (one JSON line: branch, base, PR, CI, lease, contract, hecho). Do not re-derive it with git and gh.
2. Work in a worktree (the repository's convention), never in the main checkout.
3. No contract for this branch: run `contrato`. Kit missing (`.agents/verify/`): name the gap.
4. Read `.agents/autoridad.yml`. Every action under `delegado` is already authorized by the user: do it, never ask. Actions under `humano` go to step 7.
5. Enter at the earliest step whose evidence is missing or stale for the current tree. A handoff note is a lead, not evidence.

## 1. Implement

Unverified bug: run its driver first and see it fail; if it passes, the bug is not reproduced, say so and stop. Then the smallest change that satisfies the contract. Edit files with Edit/Write (shell rewrites of tracked files are refused). Load the owner skill of each surface the repository's `routing.md` names before editing it. Do the work in this session: no subagents unless the user asked for them.

## 2. Observe

`bash .agents/verify/check.sh`, then `bash .agents/verify/observe.sh <feature>` for every contract feature, then `fresh.sh` must exit 0. Read each output; prefer text (ARIA snapshot, test output) over screenshots, and screenshots at ≤1000 px. A failure returns to step 1 with the evidence, not a retry of the same thing. Two reversals on the same pair of behaviors: the change surface is wrong, back to `contrato`.

## 3. Gate

Run `gate` (profile by class: trivial → mechanical, normal → standard, heavy → high-risk). It includes the repository's slop gate. A lens that edits code returns to step 2.

## 4. Push and CI

Stage explicit paths (never `git add -A`); `gate.sh scope` passes. PR body in a file, `gate.sh prbody` passes. Push and open or update the PR against the landing branch. If the repository has a lease (`.agents/lease`), take it before any rehearsal or promote against the shared environment and release it after. Then `ci-wait <pr>` with run_in_background; never poll and never sleep. While it runs, the Stop hook lets you stop with `esperando: ci <pr>` and the despertador resumes you.

## 5. Promote and observe on landing

With CI green, promote to the landing branch (the repository's command, e.g. `pnpm promote preprod`). Wait for its release the same way (`esperando: release …`). Then run the contract drivers against the landing environment and keep their artifacts.

## 6. Done

`bash .agents/hecho.sh` exits 0: report per contract item, the evidence paths and the landing SHA. Exit 10 prints the next step: do it. Exit 20 prints what it waits on: stop; you will be resumed.

## 7. Human items

Only what `autoridad.yml` lists under `humano` (main, production data, product decisions). In a dispatched worker: `orca orchestration ask` and continue with anything that does not depend on the answer. In a direct session: one question, with the exact action proposed. Never ask for a `delegado` action.

## Handoff

When the cycle must end open (context near its limit, a human item pending), append `## Handoff` to the contract: step, exact tree (HEAD, `fresh.sh` result), what is unverified, the next command.

## Rules

- A step ends when its command says so.
- Authority for one action never implies another outside `delegado`.
- A finding that something is unused or removable states what was observed and from where; unobserved preconditions make it `needs-human`.
