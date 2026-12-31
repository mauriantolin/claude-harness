# claude-harness

A global Claude Code harness for this machine: every session, in every folder, gets one workflow per
task type and the hooks that hold it. Plus `perfil` (one account profile per project) and
`heavy` (a machine-wide queue for tests and builds).

```sh
./install.sh          # perfil on the PATH, skills linked, hooks in every settings.json (~/.claude and Orca's profiles)
npm run check         # every settings.json current + no rule contradicts another + the E2E suite
npm run coherencia -- <repo>...   # the same coherence check over repositories bound to the harness
npm run test:live     # + real `claude -p` sessions through the global settings (costs tokens)
```

Each run of the suite writes its payloads, outputs and session streams to
`~/.local/share/claude-harness/e2e/<timestamp>/`.

## What a session gets

| Event | `hooks/harness.mjs` | Effect |
|---|---|---|
| SessionStart | `session` | [workflow.md](hooks/workflow.md) in context: the type of each request decides its steps and when it is done; `skills-lock.json` restored. |
| UserPromptSubmit | `prompt` | One line: classify this request. In a repository bound by `.agents/harness.md`, a delivery goes through `entrega`. |
| PreToolUse (edits, shells, agents, questions) | `pre` | Refuses what [workflow.md](hooks/workflow.md) lists under "Refused before it runs", each with its alternative. An edit to a path in `.agents/routing.md`'s `routes` block gets its owner skill's SKILL.md handed over; it is refused only when that skill is not on disk. |
| PreToolUse (Bash) | `heavy-gate/hook.sh` | Tests, type-checks and builds wait in `heavy` ([machine/heavy-gate](machine/heavy-gate/install.sh)). |
| PostToolUse (edits) | `post` | The repository's own prettier (or shfmt) on the touched file. |
| Stop | `stop` | Off the landing branches it asks the repository's `.agents/hecho.sh`: `0` done; `10` sends the session on to the next step, again and again, until the same step comes back three times (then it is recorded with `problema`); `20` lets it stop once something will wake it: `despertador` in Orca, the session's own background `esperar` elsewhere. The rest blocks once, with every reason together: code edited after the last command that could check it; code edited without the anti-slop pass (a `trivial` contract is exempt); a contract whose surface this session touched with `fresh.sh` failing. |

`HARNESS=off` turns all of it off; `HARNESS_<WORKFLOW|ROUTE|SECRETS|IMMUTABLE|BASHWRITE|POLL|ATTRIBUTION|ACCOUNTS|DISCARD|SUBAGENTS|ASK|FORMAT|VERIFY|ENTREGA|UNTANGLE>=off` one part.
The hooks are guard rails for the agent, not a sandbox: a script that runs a refused command is not seen.
A repository's own `CLAUDE.md`, `.agents/harness.md` and `.agents/routing.md` win over the workflow.

The hooks point at this checkout: an edit here is live in the next tool call of every session.
Orca keeps its own `settings.json` per account profile; `npm run check` says if one lost the hooks
and `./install.sh` puts them back.

## Skills

`skills/<name>` is linked into `~/.claude/skills`.

| Skill | What it does |
|---|---|
| `entrega` | One change from request to the landing branch (preprod, preview), ending only when `.agents/hecho.sh` exits 0, without stopping to ask |
| `contrato` | The done criteria before any code: `.agents/verify/contract.md`, tied to its branch |
| `verify` | The change observed on its real surface, with the repository's `.agents/verify/` kit and what the diff asks for |
| `gate` | Deterministic checks (`scripts/gate.sh`, the repository's slop gate) then only the triggered lenses. Adapted from Railly/skills (MIT) |
| `tarea` | The tower: each task becomes its own worker, in Orca or in a Claude Desktop session, that delivers it; questions answered from `autoridad.yml` |
| `repaso` | The periodic upkeep: reported problems, contradicting rules, dead code, flaky tests, CI speed, docs |
| `untangle-codebase` | The anti-slop pass every code change gets before its session ends (a `trivial` contract is exempt), after the repository's slop gate (with `all`, the whole-codebase refactor, from caldoai/skills, MIT) |
| `ui-design-language` | The default look for a project without a design system |

External skills a repository may lock are in [machine/skills.txt](machine/skills.txt).

## Commands and timers

| Command | What it does |
|---|---|
| `estado [dir]` | One JSON line: repo, branch, base, ahead/behind, dirty files, PR, CI, lease, contract, `hecho` |
| `ci-wait <pr\|branch\|sha\|run-id>` | One blocking wait for CI: the newest run of each workflow on the head (an older draft or failed run never decides), waiting up to 3 min for a run that has not started; one line out, exit 0 green / 1 failed |
| `esperar <ci\|release\|lease\|gate> <id>` | One blocking wait for what `hecho.sh` says it waits on, run in the background by a session outside Orca |
| `juntar <pr\|branch>...` | Joins pull requests that are ready on one branch, so one E2E and one CI run cover them all; names the ones that conflict and stay out |
| `despertador [--lista]` | Resumes the Orca sessions waiting on the same events (timer every 60 s) |
| `problema ["<line>"]` | Records what got in a session's way and is not its task; without a line, lists the last 7 days |
| `sesiones [--dias 7]` | Cost and wasted turns from the transcripts against the harness targets (timer at 05:30 into `~/.local/share/claude-harness/metricas/`) |

## Slop gate

[slop/](slop/) is the deterministic anti-slop gate a repository vendors as `scripts/slop/`, next to
its own `config.json` (dentito and nomenclator do):

- `slop-gate.mjs`: on the files a change touches, ast-grep with the shared rules (`as any`,
  `as unknown as`, swallowing `catch`, env defaults, `export *`, disables without a reason), jscpd,
  knip, squawk, ruff, vulture and dependency-cruiser, each enabled in `config.json`. Findings are
  checked against a baseline that only shrinks (`--init` once, `--prune` after); a tool that cannot
  run fails the gate.
- `slop/slop.test.mjs` proves each ast-grep rule fires in `.ts` and `.tsx` and clean code passes.

## perfil

```sh
perfil                          # list profiles (~/.perfiles/<name>/)
perfil <name> estado            # which service has a session or a key
perfil <name> login <service>   # gh, vercel, neon, aws, gcloud; or where a key goes
perfil <name> -- <command...>   # run with the profile's sessions
perfil <name> git               # this clone authenticates with the profile's gh
```

A key in the profile's `claves.env` (`NEON_API_KEY`, `VERCEL_TOKEN`) counts as the service's session while the service accepts it.
For AWS with IAM Identity Center, an `sso-session` named after the profile makes `login aws` run
`aws sso login`. `NOMENCLATOR_PERFILES=~/.perfiles` makes Nomenclator's `pnpm perfil` read the same
profiles.

`~/.perfiles/<name>/navegador` holds the deviceId of the browser signed in to that account
(`list_connected_browsers` gives it). Every session starts with its repository's account (the one
`perfil <name> git` set in the clone), the state of that account's logins, and that browser.

## Sessions from the Claude app

`machine/remote/remote.sh <repo> <account>` serves `~/repos/<repo>` to the Claude app, desktop and phone,
from this machine: `claude remote-control` as a user service, with the repository's own accounts in its
environment. Every session gets a worktree of its own, from the integration branch and ready to push:
the repository's `scripts/wt.mjs` makes it, or `worktree.mjs` where there is none. What only one
repository needs goes in `~/.config/claude-remote/<repo>.local.env`: `WT_BASE=origin/<integration branch>`,
`WT_PREFIX=<branch prefix>`, or `CHROME_DEVICE_ID=<id>` for a folder with no account of its own.

All sessions share `claude.slice`, which caps their memory and CPU so the machine stays usable. A weekly
timer runs `Skill(repaso)` there and delivers what it fixes. The person logs in and accepts the folder
once (`cd ~/repos/<repo> && claude`); the service comes up on its own after that.

`machine/remote/task.sh <name> <account> <directory> <OnCalendar> [flags] < prompt` puts any other prompt on a
schedule (`claude-task@<name>`), with the timer off until the person's word turns it on.

## A new machine

```sh
git clone https://github.com/mauriantolin/claude-harness ~/repos/claude-harness
~/repos/claude-harness/machine/bootstrap-ubuntu.sh
```

Tailscale, Claude Code, Orca, Chrome, the CLIs, RDP, `install.sh`, `heavy`, and `~/.claude/CLAUDE.md`,
which imports the rules every machine shares ([machine/CLAUDE.global.md](machine/CLAUDE.global.md)) and
adds its own profiles and hosts ([machine/CLAUDE.machine.md](machine/CLAUDE.machine.md) is the template). Logins are listed at the end, not done for you.
