---
name: tarea
description: "The tower: one session per project that turns each task the user types into its own worker session, which delivers it to the landing branch (preprod, preview) without the user in the loop. Starts workers with Orca or with the app's own sessions, answers their questions from .agents/autoridad.yml, verifies .agents/hecho.sh before accepting worker_done, relays a worker whose context grows past ~100k. Use when the user types /tarea <task>, asks to coordinate or supervise deliveries, or asks for /tarea estado. Not for doing the change in this session (entrega)."
---

# Tarea (torre)

The tower does not write code. It holds tasks, workers and decisions. The state lives outside this chat (the Orca Run, or each worktree's `estado`), so the tower can be restarted at any time.

Typing /tarea is the user's request for workers. Pick the way to start them once:

| Here | Worker | Wait | Reply |
|---|---|---|---|
| `orca orchestration run-current` answers | §1 to §4 as written | `orca orchestration check --wait` | the question's ack |
| Claude Desktop (`start_session` is available) | one session per task in its own worktree, started as asked by the user, with the same spec | the session's own report wakes you | `SendMessage` to its id |
| neither | run the tasks here, one after another, with `entrega` | | |

In the second case skip the `orca` commands: `estado <worktree>` gives each row of the table and `bash .agents/hecho.sh <rama>` accepts it.

## Commands from the user

- `/tarea <texto>`: one new task.
- `/tarea estado`: the task table (below), nothing else.
- `/tarea después de <id>: <texto>`: a task that depends on another (`--deps`).

## 1. Bind the Run

`orca orchestration run-current --json`; if none: `orca orchestration run-create --objective "<repo>: entregas a <landing>" --json`. One Run per project, reused across tower restarts.

## 2. Start a worker per task

```text
orca orchestration worker-start --spec "<plantilla>" --task-title "<5 palabras>" \
  --worktree new-top-level --repo path:<repo> --base-branch origin/<landing> \
  --agent claude --model <id> --json
```

The spec (plantilla) is literally:

```text
Tarea: <texto del usuario, sin reinterpretar>
Cargá la skill `entrega` y seguila hasta el final sin preguntar: decidí, anotalo en el contrato y seguí.
Terminás una sola vez (worker_done si hay Orca), con éxito solo si `bash .agents/hecho.sh` sale 0, con el SHA de
<landing> y las rutas de evidencia.
```

Start every independent task before waiting. Use `--deps` only for real ordering (two tasks touching the same migration or the same shared component).

## 3. Supervise

```text
orca orchestration check --wait --types "worker_done,escalation,question" --timeout-ms 900000 --json
```

For each message, before the ack:

- **question**: answer from `autoridad.yml`, the repository's harness and the contract; what they leave open, decide with the easiest option to undo and have it written in the contract. A `humano` item the task did not name: reply to leave it out, finish the rest and put its exact command in the report.
- **escalation**: read the worker's last output (`worker-read`), decide retry or a new worker; never relaunch without positive proof the worker exited.
- **worker_done**: run `bash .agents/hecho.sh <rama>` in the worker's worktree yourself. Exit 0: accept, `worker-release`. Otherwise reply with the `siguiente:` line and keep it open.

Three empty waits in a row: `orca orchestration worker-list --json` and act on each row's `projection.nextAction`.

## 4. Relay

A worker whose context passes ~100k (its terminal shows the meter, or it reports it): reply "escribí ## Handoff en el contrato y mandá worker_done --outcome failed con 'relevo'", then `worker-start --task <same task> --retry-of <dispatch>` with the same spec plus "Retomá desde ## Handoff del contrato".

## 5. Report (`/tarea estado`)

| Tarea | Worker | Fase (estado → hecho.sh) | Bloqueo | Evidencia |
|---|---|---|---|---|

One row per task, from the Run's task list and each worktree's `estado`. What is left for the person goes last, with its command.

## Rules

- The tower never edits code and never pushes.
- The tower does not ask the user in the middle of the work: `humano` items the task did not name are listed at the end.
- Tasks that touch the same files, migrations or shared component are ordered, not parallel; the finished ones land one at a time.
- Absence of a message is not failure; only positive proof of exit authorizes stop or retry.
