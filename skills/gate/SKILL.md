---
name: gate
description: "Gate one exact diff before push or PR: deterministic checks first (scripts/gate.sh verify, scope, prbody, drift, and the repository's slop-gate), then only the review lenses the diff triggers (test strength, resilience, security, simplify), then one verdict. Use before opening or updating a PR, for pre-review, or after an external review round. Not for writing done criteria (contrato) or running the whole change (entrega)."
---

# Gate

Decides whether one exact diff is ready to be delivered. It runs once, over the finished change. Machine checks before judgment: a lens never re-checks what a script already decided.

## 1. Identity

Record the exact tree: `HEAD`, dirty digest (`git diff | sha256sum`), and the reviewed patch-id
(`git diff $(git merge-base <base> HEAD) HEAD | git patch-id --stable`). `<base>` is the repository's
landing branch (preprod, preview) unless its harness says otherwise. A later change voids the verdict.

## 2. Deterministic layer

Run from the repository root, each to its own exit code:

- `bash ~/.claude/skills/gate/scripts/gate.sh verify` when `.agents/verify/` exists (doctor, check, fresh). A repository without a kit is a recorded gap, not a pass.
- The repository's slop gate (`pnpm slop-gate` or what its harness names): 0 new violations. Never add entries to a baseline to pass; only prune.
- `gate.sh scope` on the staged paths against the contract's `surface:` lines.
- `gate.sh prbody <file>` before any `gh pr create|edit --body-file`.

## 3. Lenses, only when triggered

Read [the lens catalog](references/gates.md) after the diff names its risk. Run each triggered lens in this session, one at a time over the frozen tree, and record every catalog lens as run or skipped with a reason:

- [test strength](references/lenses/test-strength.md): a behavior change whose tests could pass with the fix absent.
- [resilience](references/lenses/resilience.md): new failure paths, retries, cleanup, partial writes.
- [security](references/lenses/security.md): auth, tenancy, secrets, injection, origin validation.
- [simplify](references/lenses/simplify.md): only what the slop gate cannot see (wrong abstraction, a special case that should be data).

Standard and high-risk work also carries the [proof obligations](references/proof-obligations.md). A sequential pass is not an independent review: say so as a gap on high-risk work.

## 4. Verdict

One of `pass`, `findings`, `incomplete`. When the repository wants a JSON report ([schema](references/run-report.md), [example](references/run-report-example.json)), `gate.sh report <file>` checks its structure and the repository's own rules judge it (nomenclator: `pnpm gate pass`). Before promotion, `gate.sh drift <patch-id> <base>` must pass.

## Rules

- A finding names `file:line`, what goes wrong and with which input. It is fixed or acknowledged with evidence. At most five nits; generated files and lockfiles are not reviewed.
- The repository's `REVIEW.md`, when it exists, adds what to look for there.
- A missing environment or tool is a named gap, not a pass.
- Freeze the tree while a pass runs; an edit returns to step 1.
