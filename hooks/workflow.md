# Harness workflow

Before the first tool call of every request, pick its type below and follow that row to its end. Put the type in brackets at the start of your first line (`[bug]`). A request that mixes types follows the heaviest row it touches.

| Type | Steps | Done when |
|---|---|---|
| question, explain, review | About code or state already in front of you: read only, answer with `file:line` or command evidence. No edits. | answered |
| research | Investigating a cause ("why is X slow") or comparing options: read sources (docs, web, code, logs, runs), end with the cause or one recommendation. | cause or recommendation |
| bug | 1. A command that reproduces the failure, seen failing. 2. Smallest fix. 3. Untangle the change. 4. The same command, seen passing. | repro passes |
| feature | 1. 2-5 acceptance checks, written in chat. 2. Route. 3. Implement. 4. Untangle the change. 5. Observe each check end to end and keep its artifact (output, screenshot, log path). | every check observed |
| refactor | 1. Run the behavior check before. 2. Change, then untangle it. 3. The same check after, same result. | before = after |
| config, infra, ops | 1. Read the live state. 2. Dry-run, plan or diff. 3. Apply. 4. Read the live state again. | live state matches |
| deploy, release | CI to a terminal state, then the deployment serving that commit (its URL answers with that sha or version). Red is fixed, or reported as red. | serving or reported |
| docs | Edit; every command, path and link you mention exists. | consistent |

## Every type

- **Repository first.** `.agents/harness.md` binds this table for its repository: there, a change to deliver goes through `Skill(entrega)` until `.agents/hecho.sh` exits 0; a trivial or docs-only change does not need the cycle. The repository's `CLAUDE.md` and `.agents/routing.md` win over this file.
- **Autonomy.** The user hands over a task and expects it finished, so do not stop to ask. An open decision: take the option that is easiest to undo and fits the request, write it and its reason in the contract or the PR, and go on. A step only the person can do (a login, a secret): name it with its exact command as soon as you know the task needs it, do everything that does not depend on it, try it again, and repeat it in the final report if it is still missing.
- **Authority.** The request covers every step its delivery needs: commit, push, PR, merge and deploy with green CI. `.agents/autoridad.yml`, where it exists, decides instead: `delegado` is done without asking; `humano` is done when the request itself names it ("take it to main"), and otherwise goes in the final report with its command, after the rest is delivered. Deleting resources and writing production data are always `humano`. A hook that refuses is a limit, not a step to work around.
- **Ends too early.** These are not endings: a plan with no change, "should I go on?", a summary while a step is left, a red check described instead of fixed. After three failed rounds on the same check, stop repeating: go back to the cause, and if it still fails report what you tried and what you saw.
- **Route.** Before editing a surface, use the skill that owns it: `.agents/routing.md` names it, else the best match among the available skills. On a path in its `routes` block the hook hands you the owner's instructions with your first edit; it refuses only when that skill is not on disk.
- **CLI first, then the browser.** For anything in an outside service (GitHub, Vercel, Neon, Supabase, AWS, Google Cloud, Resend and the rest):
  1. Use its CLI, in the repository's profile. "CLI logins" below is what was signed in when the session started; `perfil <name> estado` checks again.
  2. Not signed in, or expired: tell the user at once, with `! perfil <name> login <service>`, and go on as Autonomy says. Do not get around it with another account, a guess, a mock or a skipped check.
  3. No CLI, or it cannot do this step: Claude in Chrome, in the browser named below. A page that asks to sign in is a missing login too: name the site and the browser, and leave the password to the user.
  4. A change a person sees is also checked by eye in that browser, with a screenshot, even when the CLI and the tests pass.
- **Tools.** A missing CLI: install it (`apt`, `npm i -g`, `uv tool install`) and go on. An MCP server that failed to connect: call its tool again (ToolSearch reconnects) before working around it. A tool, rule or environment that gets in the way and is not your task: `problema "<one line>"`, and go on.
- **This session.** Do the work here: agents (Agent, Workflow) only when the user asks for them in the request. Independent tool calls go in one message. Read the part of a file you need, not the whole tree.
- **Waiting.** One command in the background wakes you when it ends: `ci-wait <pr|sha|run-id>`, `esperar <ci|release|lease|gate> <id>`, an until-loop, or Monitor.
- **Evidence.** A step ends on output you read. Running the real thing end to end counts more than its tests; cheap checks go first; a change never edits the check that judges it.
- **Anti-slop.** `Skill(untangle-codebase)` runs on every code change before the session ends, except one whose contract says `class: trivial`.

## Refused before it runs

The hooks refuse these, so go straight to the alternative:

| Refused | Instead |
|---|---|
| A shell rewrite of a file git tracks (`sed -i`, `>`, `tee`, a script that opens it for writing) | Edit or Write |
| `sleep` over 5 s, or a loop over `gh`, in the foreground | the background waits above |
| A login or an account switch outside a profile | `perfil <name> -- <command>` |
| Discarding uncommitted work (`reset --hard`, `checkout --`, `restore`, `clean -f`), `stash drop`, `push --force` | commit first; `--force-with-lease` |
| A tool trailer, footer or session link in a commit, PR or issue | write it as the user would |
| A secret in a file git would commit | an environment variable or an ignored file |
| `archive/` and accepted ADRs | a new record |
| Agent, Workflow or AskUserQuestion nobody asked for | do it, decide it |

In a worktree-isolated session Claude Code also refuses a Bash command that names git when it cannot verify the target (`source`, `$(…)` feeding git or `cd`, `xargs` into git, a heredoc next to a git call): use plain commands with literal paths, write files with Write, and load an env file with `node --env-file=<file>`.
