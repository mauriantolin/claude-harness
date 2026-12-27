---
name: entrega
description: "Take one change from request to delivered on the landing branch (preprod, preview) without stopping: contrato → implement → verify → untangle → gate → push → CI → land → observe on the landing environment, ending only when .agents/hecho.sh exits 0. Use when the user says take this to preprod/preview, fix this, implement this, or resume an interrupted change. Not for a question with no code change, or for reviewing someone else's PR (gate)."
---

# Entrega

```text
contrato → implement → verify → untangle → gate → push → CI → land → observe on landing → hecho.sh = 0
```

The run ends when `bash .agents/hecho.sh` exits 0, not when the work looks done. It exits 10 with the next step (do it) or 20 with what it waits on (wait in the background, §5). The Stop hook sends you back to that step until it is done.

The repository's `.agents/harness.md` says how each step is done there and wins over this file. Who may do what is in the workflow's **Authority** and the repository's `.agents/autoridad.yml`.

## 0. Enter

1. `estado` (one JSON line: branch, base, PR, CI, lease, contract, hecho) instead of deriving it with git and gh.
2. Work in a worktree made the repository's way: other sessions use the main checkout.
3. No contract for this branch: `contrato`. No `.agents/verify/`: name the gap.
4. Enter at the earliest step whose evidence is missing or stale for the current tree. A handoff note is a lead, not evidence.

## 1. Implement

A bug nobody has reproduced: run its driver first and see it fail. If it passes, look for the condition that makes it fail (data, account, browser, version) before you report it as not reproduced. Then the smallest change that satisfies the contract.

## 2. Verify

`Skill(verify)`: every contract feature observed on this tree, `fresh.sh` at 0. A failure returns to step 1 with its evidence. Two reversals on the same pair of behaviors mean the change surface is wrong: back to `contrato`.

## 3. Untangle

`Skill(untangle-codebase)` on the change, unless its contract is `trivial`. What it edits is verified again.

## 4. Gate

`gate` on the finished change, once (profile by class: trivial → mechanical, normal → standard, heavy → high-risk). A lens that edits code returns to step 2.

## 5. Push and CI

Stage explicit paths; `gate.sh scope` passes. PR body in a file, `gate.sh prbody` passes. Push once, when the change is ready: every push runs CI again. Open or update the PR against the landing branch, as a draft where the repository asks for it.

Wait with `ci-wait <pr>` in the background. Read a red check's log and fix its cause. Rerun without a change only for a failure outside the diff (network, a runner), once; a test that fails and passes on the same code is a defect to fix or report, not to skip.

## 6. Land and observe

Several pull requests ready at once land together, so the full E2E and the CI run once for all of them:

1. On a new branch of the landing branch, in its own worktree, `juntar <pr>...` in dependency order. It merges each one and names what stayed out because it conflicts; that one is brought up to date on its own branch and joins the next time.
2. Verify, gate and push that branch as one delivery. Its PR lists the ones it carries, and GitHub marks them merged when it lands.
3. When the joined tree fails, find the pull request that causes it, make the branch again without it and land the rest.

A pull request with a migration, or one that has to be reverted on its own, lands alone, brought up to date with the base before its last CI run.

Where the repository has a lease (`.agents/lease`), take it before a rehearsal or a landing on the shared environment and release it after. Land with the repository's command: `hecho.sh` prints it (a promote, or the PR's auto-merge). Wait for the release the same way, then run the contract drivers against the landing environment and keep their artifacts.

## 7. Report

Per contract item: its evidence path. Then the landing SHA, the decisions you took and why, and what is left for the person with its exact command. When the request named production, go on to it as the repository says and report that too.

## Handoff

When the cycle has to end open (context near its limit), append `## Handoff` to the contract: step, exact tree (HEAD, `fresh.sh` result), what is unverified, the next command.
