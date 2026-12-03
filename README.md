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
| SessionStart | `session` | [workflow.md](hooks/workflow.md) in context: the type of each request decides its steps and when it is done; `skills-lock.json` restored. |
| UserPromptSubmit | `prompt` | One line: classify this request. In a repository bound by `.agents/harness.md`, a delivery goes through `entrega`. |
| PreToolUse (edits, Bash) | `pre` | Refuses a secret about to land in a committed file, an edit to `archive/` or an accepted ADR, a shell rewrite of a git-tracked file (Edit/Write instead), `sleep` over 5 s and `gh` polling loops in the foreground (`ci-wait`, a background loop or Monitor instead). An edit to a path in `.agents/routing.md`'s `routes` block gets its owner skill's SKILL.md handed over instead of being refused. |
| PreToolUse (Bash) | `heavy-gate/hook.sh` | Tests, type-checks and builds wait in `heavy` ([machine/heavy-gate](machine/heavy-gate/install.sh)). |
| PostToolUse (edits) | `post` | The repository's own prettier (or shfmt) on the touched file. |
| Stop | `stop` | Blocks once, with every reason together: code edited after the last command that could check it; code edited without the anti-slop pass; a contract whose surface this session touched with `fresh.sh` failing. Off the landing branches it asks the repository's `.agents/hecho.sh`: `0` done, `10` blocks once with the next step, `20` lets the session stop and leaves a wake request for `despertador`. |

`HARNESS=off` turns all of it off; `HARNESS_<WORKFLOW|ROUTE|SECRETS|IMMUTABLE|BASHWRITE|POLL|FORMAT|VERIFY|ENTREGA|UNTANGLE>=off` one part.
A repository's own `CLAUDE.md`, `.agents/harness.md` and `.agents/routing.md` win over the workflow.

The hooks point at this checkout: an edit here is live in the next tool call of every session.
Orca keeps its own `settings.json` per account profile; `npm run check` says if one lost the hooks
and `./install.sh` puts them back.

## Skills

`skills/<name>` is linked into `~/.claude/skills`.

| Skill | What it does |
|---|---|
| `entrega` | One change from request to the landing branch (preprod, preview), ending only when `.agents/hecho.sh` exits 0; never asks for what `.agents/autoridad.yml` delegates |
| `contrato` | The done criteria before any code: `.agents/verify/contract.md`, tied to its branch |
| `gate` | Deterministic checks (`scripts/gate.sh`, the repository's slop gate) then only the triggered lenses. Adapted from Railly/skills (MIT) |
| `tarea` | The tower: each task becomes a supervised Orca worker (`orca orchestration worker-start`) that delivers it; questions answered from `autoridad.yml`, human items as decision gates |
| `untangle-codebase` | The anti-slop pass every code change gets before its session ends, after the repository's slop gate (with `all`, the whole-codebase refactor, from caldoai/skills, MIT) |
| `ui-design-language` | The default look for a project without a design system |

External skills a repository may lock are in [machine/skills.txt](machine/skills.txt).

## Commands and timers

| Command | What it does |
|---|---|
| `estado [dir]` | One JSON line: repo, branch, base, ahead/behind, dirty files, PR, CI, lease, contract, `hecho` |
| `ci-wait <pr\|branch\|sha\|run-id>` | One blocking wait for CI: the newest run of each workflow on the head (an older draft or failed run never decides), waiting up to 3 min for a run that has not started; one line out, exit 0 green / 1 failed |
| `despertador [--lista]` | Resumes sessions waiting on CI, a release, a lease or a gate (timer every 60 s) |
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
