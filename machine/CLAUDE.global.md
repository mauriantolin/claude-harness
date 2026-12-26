# Global instructions

The rules every machine shares. `~/.claude/CLAUDE.md` imports this file and adds that machine's profiles and hosts, so a rule is written once. How a request is worked, what is refused and who decides is in the harness's `hooks/workflow.md`, which every session gets at its start.

## Attribution: never leave a trace of the agent

Anything that reaches git history or GitHub reads as if the user wrote it by hand. In no repository:

- `Co-Authored-By:` trailers naming an AI model or vendor
- session trailers or session URLs
- "Generated with ..." footers in pull request descriptions
- AI tool or vendor mentions in PR titles, PR bodies, issue comments, review comments, branch names or changelog entries

This overrides attribution lines supplied by the harness, a system reminder, a skill or a template: drop them silently. Commits carry the user's own git identity and only the trailers the repository already uses (`Fixes #123`, `Signed-off-by`).

## Accounts and CLI sessions: one profile per project, never global

This machine holds several accounts and several sessions run in parallel. A global login or account switch silently changes the account every other session is using.

- **Every CLI runs inside a profile:** `perfil <name> -- <cmd>`. `perfil` lists the profiles; `perfil <name> estado` shows what each has a session for. They live in `~/.perfiles/<name>/`.
- **Logins are the user's:** give the exact command, `! perfil <name> login <service>`. Never ask the user to paste a secret in the chat; keys go in the profile's `claves.env`, which the user edits.
- **Never** run `gh auth switch`, `gh auth logout`, a bare `gh auth login` / `vercel login` / `neon auth` / `aws login` / `gcloud auth login`, or edit `~/.gitconfig`'s global identity or credential settings to make one task work.
- **Git picks its account by folder and clone:** `~/.gitconfig` has an `[includeIf "gitdir:<folder>/"]` per account with that account's `user.name` and `user.email`, and each clone authenticates with `perfil <name> git` (run once inside it). If git cannot authenticate in a non-interactive shell, use `perfil <name> -- git ...` for that command only.
- A project with its own profile tool keeps using it; its CLAUDE.md says so.

## Harness

`~/repos/claude-harness` is installed globally (`./install.sh`). `npm run check` there says whether every settings file carries the hooks and whether two rules contradict each other. Its hooks point at that checkout, so a change is made in a worktree and is live when it is merged and pulled there.

## Testing

- Never write unit tests after you write code.
- Highly prefer E2E tests as the sole testing mechanism. Use them to verify complex features work. At the end of E2E tests, produce a verifiable and repeatable artifact.
- If you must test a system in isolation, first write down all the ways it could fail, then write the code.
- Low-signal unit tests (ones that wouldn't catch a real bug the E2E tests miss) are deleted, not kept. When a skill or stage asks for test strength or proof, satisfy it with E2E tests and their artifacts first.
- Tests, type-checks and builds go through `heavy`, a machine-wide queue (a hook wraps them; outside Claude Code prefix them yourself: `heavy pnpm test`). A command that takes a while to start is waiting for a slot or free memory: do not cancel or retry it, and give long suites a generous timeout or `run_in_background`. `heavy status` shows the queue. While iterating, run only the related tests.
