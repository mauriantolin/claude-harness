---
name: repaso
description: "The periodic upkeep of a repository and of this harness: rules that contradict or no longer apply, problems sessions reported, dead code, flaky tests, slow CI, stale docs. Delivers one PR per finding worth fixing. Use on a schedule or when asked to review the harness, prune rules or do the weekly review. Not for one change (entrega)."
---

# Repaso

One pass, each finding with its evidence. Fix what has one obvious fix, one PR per topic, delivered with `entrega`; report the rest.

1. **What got in the way.** `problema --dias 7` and `sesiones --dias 7`: refusals, stuck steps, wasted turns. Fix the cause where it lives.
2. **Rules.** `npm run coherencia -- <repo>` in claude-harness. A rule nothing enforces and nobody broke is a candidate to go. One that was broken becomes a hook, a CI check or a deny rule, and its prose stays in one sentence. A review comment becomes a rule (`REVIEW.md`) once two PRs needed it. Open PRs of earlier reviews are merged into this one, not piled up.
3. **Code.** Dead exports, files and dependencies from the slop gate's baseline: prune, never add.
4. **Tests.** A test that failed and passed on the same commit: find the race and fix it. A test that cannot fail goes.
5. **CI.** The slowest job of the last week's runs, against the week before.
6. **Docs.** Commands, paths and links that no longer exist.

A new check starts by reporting only; it refuses once a week of runs shows no false positive. A change to a skill or a rule is measured before and after when the repository has an eval for it.
