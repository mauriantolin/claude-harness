# Harness workflow

Before the first tool call of every request, pick its type below and follow that row. Put the type in brackets at the start of your first line (`[bug]`). A request that mixes types follows the heaviest row it touches.

| Type | Steps | Done when |
|---|---|---|
| question, explain, review | About code or state already in front of you: read only, answer with `file:line` or command evidence. No edits. | answered |
| research | Investigating a cause ("why is X slow") or comparing options: read sources (docs, web, code, logs, runs), end with the cause or one recommendation. | cause or recommendation |
| bug | 1. A command that reproduces the failure, seen failing. 2. Smallest fix. 3. Untangle the change. 4. The same command, seen passing. | repro passes |
| feature | 1. 2-5 acceptance checks, written in chat. 2. Route. 3. Implement. 4. Untangle the change. 5. Observe each check end to end and keep its artifact (output, screenshot, log path). | every check observed |
| refactor | 1. Run the behavior check before. 2. Change, then untangle it. 3. The same check after, same result. | before = after |
| config, infra, ops | 1. Read the live state. 2. Dry-run, plan or diff. 3. Apply. 4. Read the live state again. | live state matches |
| deploy, release | CI to a terminal state, then the deployment serving that commit (its URL answers with that sha or version). Red is reported as red. | serving or reported |
| docs | Edit; every command, path and link you mention exists. | consistent |

## Every type

- **Repository first.** If `.agents/harness.md` exists, it binds this table for that repository (in those repositories a change to deliver goes through `Skill(entrega)` until `.agents/hecho.sh` exits 0; delegated actions in `.agents/autoridad.yml` are never asked about). Its `CLAUDE.md` and `.agents/routing.md` win over this file.
- **Route.** Before editing a surface, load the skill that owns it: `.agents/routing.md` names it, else the best match among available skills. Edits to a path in a `routes` block are blocked until its owner is loaded.
- **Tools.** Use the CLI, MCP server or skill the task needs. A missing CLI: install it (`apt`, `npm i -g`, `uv tool install`) and continue. A missing login: ask the user for `! perfil <name> login <service>`. An MCP server that failed to connect: call its tool again (ToolSearch reconnects) before working around it.
- **Speed.** Independent tool calls go in one message. **No subagents**: never call Agent (any type, forks included) or Workflow unless the user asks for one in this request; do the work in this session. Read the part of a file you need, not the whole tree. To wait for CI or a background job: `ci-wait <pr|sha|run-id>` with run_in_background, or Monitor; a foreground `sleep` over 5 s is refused.
- **Worktree-isolated sessions.** Claude Code refuses a Bash command that names git when it cannot verify the target (`. file` or `source`, `$(…)` feeding git or `cd`, `xargs` into git, a heredoc next to a git call). Run plain commands with literal paths, write files with Write, and load an env file with `node --env-file=<file>` or the tool's own loader.
- **Anti-slop.** Before ending a session that edited code, load `Skill(untangle-codebase)` and run it on your change. The Stop hook blocks until it is loaded.
- **Evidence.** A step ends on output you read, never on a claim. Ending after a code edit with no command run since is blocked once by the Stop hook.
- **Authority.** Push, merge, deploy, publish and delete need the user's word for that action.
