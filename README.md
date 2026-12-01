# claude-harness

A global Claude Code harness for this machine: every session, in every folder, gets one workflow per
task type and the hooks that hold it. Plus `perfil` (one account profile per project) and
`heavy` (a machine-wide queue for tests and builds).

```sh
./install.sh          # perfil on the PATH, skills linked, hooks in every settings.json (~/.claude and Orca's profiles)
npm run check         # every settings.json current + the E2E suite
npm run test:live     # + real `claude -p` sessions through the global settings (costs tokens)
```

Each run of the suite writes its payloads, outputs and session streams to
`~/.local/share/claude-harness/e2e/<timestamp>/`.

## What a session gets

| Event | `hooks/harness.mjs` | Effect |
|---|---|---|
| SessionStart | `session` | [workflow.md](hooks/workflow.md) in context: the type of each request decides its steps and when it is done. In a repository with `.agents/`, Railly's knowledge root; `skills-lock.json` restored. |
| UserPromptSubmit | `prompt` | One line: classify this request. In a repository bound by `.agents/harness.md`, the change goes through Railly's `experimental:loop`. |
| PreToolUse (edits, Bash) | `pre` | Refuses a secret about to land in a committed file, an edit to `archive/` or an accepted ADR, and an edit to a path in `.agents/routing.md`'s `routes` block before this agent loaded its owner skill. |
| PreToolUse (Bash) | `heavy-gate/hook.sh` | Tests, type-checks and builds wait in `heavy` ([machine/heavy-gate](machine/heavy-gate/install.sh)). |
| PostToolUse (edits) | `post` | The repository's own prettier (or shfmt) on the touched file. |
| Stop | `stop` | Blocks once, with every reason together: code edited after the last command that could check it; code edited without the anti-slop pass (`untangle-codebase` on the change); with a Railly contract, `fresh.sh` failing. |

`HARNESS=off` turns all of it off; `HARNESS_<WORKFLOW|ROUTE|SECRETS|IMMUTABLE|FORMAT|VERIFY|UNTANGLE>=off` one part.
A repository's own `CLAUDE.md`, `.agents/harness.md` and `.agents/routing.md` win over the workflow.

The hooks point at this checkout: an edit here is live in the next tool call of every session.
Orca keeps its own `settings.json` per account profile; `npm run check` says if one lost the hooks
and `./install.sh` puts them back.

## Skills

`skills/<name>` is linked into `~/.claude/skills`. `untangle-codebase` is the anti-slop pass every
code change gets before its session ends (with `all`, the whole-codebase refactor, from caldoai/skills,
MIT); `ui-design-language` is the default look for a project without a design system. External skills a repository may lock are in
[machine/skills.txt](machine/skills.txt).

## perfil

```sh
perfil                          # list profiles (~/.perfiles/<name>/)
perfil <name> estado            # which service has a session or a key
perfil <name> login <service>   # gh, vercel, neon, aws, gcloud; or where a key goes
perfil <name> -- <command...>   # run with the profile's sessions
perfil <name> git               # this clone authenticates with the profile's gh
```

A key in the profile's `claves.env` (`NEON_API_KEY`, `VERCEL_TOKEN`) counts as the service's session.
For AWS with IAM Identity Center, an `sso-session` named after the profile makes `login aws` run
`aws sso login`. `NOMENCLATOR_PERFILES=~/.perfiles` makes Nomenclator's `pnpm perfil` read the same
profiles.

## A new machine

```sh
git clone https://github.com/mauriantolin/claude-harness ~/repos/claude-harness
~/repos/claude-harness/machine/bootstrap-ubuntu.sh
```

Tailscale, Claude Code, Orca, Chrome, the CLIs, RDP, `install.sh`, `heavy`, and `~/.claude/CLAUDE.md`
from [machine/CLAUDE.global.md](machine/CLAUDE.global.md). Logins are listed at the end, not done for you.

The `harness` plugin of this marketplace is empty on purpose: repositories that still enable
`harness@mauri-harness` load nothing twice.
