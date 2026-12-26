---
name: verify
description: "Observe a change working on its real surface, using the repository's .agents/verify kit when it has one: cheap checks first, then the running app, API, CLI or database, with an artifact anyone can repeat. Use after implementing, before saying something works, or when asked to test, check or prove a change. Not for reviewing a diff (gate)."
---

# Verify

The question is whether the person would see it work. Running the real thing answers it; tests support it.

## With a kit (`.agents/verify/`)

1. `bash .agents/verify/doctor.sh`: what this machine is missing. A missing piece you can install, install.
2. `bash .agents/verify/check.sh`: the cheap, deterministic layer.
3. `bash .agents/verify/observe.sh <feature>` for each `observe:` line of the contract. It keeps the evidence.
4. `bash .agents/verify/fresh.sh` exits 0: every feature observed on this exact tree.

## Without one

Start the app, call the endpoint, run the CLI or query the database, the way its user would, and keep the output or a screenshot (≤1000 px; text such as an ARIA snapshot first).

## What the diff asks for

| The diff touches | Also observe |
|---|---|
| a screen | the flow in the browser, its error and empty states, the console clean |
| an endpoint or action | a valid call, an invalid one, one without permission |
| permissions, tenancy | the same call from another account or organization |
| a migration or a query | it applied to a copy with data, and the old code still running against it |
| a job, queue or webhook | the same event twice |
| money, dates, parsing | edge values, or the old and the new code over the same inputs |

## Limits

- A failure goes back to the code with its evidence. After three rounds on the same failure, question the cause or the contract instead of trying a fourth patch.
- The change never edits the driver, test or baseline that judges it, unless the contract says that behavior changes.
- What could not be observed is a named gap (`observe: none (<reason>)`), never a pass.
