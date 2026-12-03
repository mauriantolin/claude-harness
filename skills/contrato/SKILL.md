---
name: contrato
description: "Write the done criteria of one change before touching code: intent, size class, acceptance items each mapped to an executable observation, what must not change, change surface, non-goals. Writes .agents/verify/contract.md in the worktree so fresh.sh, the Stop hook and hecho.sh can check it. Use at the start of a bug fix, feature or refactor, or when someone asks what done means. Not for reviewing a finished diff (gate)."
---

# Contrato

Done is decided before the work, as commands, not adjectives.

## 1. Read and classify

Read the request (and its issue or PR, if any) and only enough code to test its claims. Pick one intent:

| Intent | Ends at |
|---|---|
| question / investigation | an answer with evidence; no contract, no code |
| unverified bug | a reproduction on the user-visible surface, then a change contract |
| feature / behavior change | a contract |
| mechanical change | a contract whose acceptance is "behavior unchanged" |

Ambiguity defaults to investigation, never to implementation.

## 2. Size class

| Class | Signal |
|---|---|
| `trivial` | one obvious mechanism, one check proves it |
| `normal` | bounded behavior change in one area |
| `heavy` | several valid shapes, shared state, persistence or migration, security, shared infrastructure |

A change that adds reads or writes against shared infrastructure (database, third-party API, queue) is at least `normal` and states its load: requests per hour at expected scale and what bounds them.

## 3. Write `.agents/verify/contract.md` (in the worktree, never the main checkout)

```markdown
# Contract: <request in one line>
source: <issue/PR/request> @ <date or head>
intent: <intent>   class: <trivial|normal|heavy>
rama: <branch>

## Acceptance
- A1: <observable outcome>
  - observe: <feature>
## Must not change
- M1: <behavior that must stay>
  - observe: <feature>
## Change surface
- surface: <glob of paths this work may touch>
## Non-goals
- N1: <out of scope>
## Unknowns
- <open question, or none>
```

Every item names a driver: `observe: check` when `check.sh` proves it, `observe: <feature>` for a driver in `.agents/verify/`, or `observe: none (<reason>)` as a visible gap. `rama:` ties the contract to its branch so it never blocks another checkout.

## 4. Continue or stop

- `trivial` / `normal` with no unknown that changes the shape: continue with `entrega`.
- `heavy`, or an unknown that changes what gets built: show the contract and stop for the human (in a dispatched worker: `orca orchestration ask`).

## Rules

- No acceptance item without an observation or a named gap.
- A non-goal never gets folded in because it is nearby.
- A contract change during the work resets every later step.
