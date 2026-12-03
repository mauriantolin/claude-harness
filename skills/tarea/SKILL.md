---
name: tarea
description: "The tower: one session per project that turns each task the user types into a supervised Orca worker that delivers it to the landing branch (preprod, preview) without the user in the loop. Creates the Run, starts workers with `orca orchestration worker-start`, answers their questions from .agents/autoridad.yml, raises decision gates for human items, verifies .agents/hecho.sh before accepting worker_done, relays a worker whose context grows past ~100k. Use when the user types /tarea <task>, asks to coordinate or supervise deliveries, or asks for /tarea estado. Not for doing the change in this session (entrega)."
---

# Tarea (torre)

The tower does not write code. It holds tasks, workers and decisions; the state lives in the Orca Run, not in this chat, so the tower can be restarted at any time (`orca orchestration run-current`).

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
Cargá la skill `entrega` y seguila; sos un worker despachado (preguntas con el `ask` de tu preamble).
worker_done: una sola vez, --outcome succeeded solo si `bash .agents/hecho.sh` sale 0, con el SHA de
<landing> y las rutas de evidencia.
```

Start every independent task before waiting. Use `--deps` only for real ordering (two tasks touching the same migration or the same shared component).

## 3. Supervise

```text
orca orchestration check --wait --types "worker_done,escalation,question" --timeout-ms 900000 --json
```

For each message, before the ack:

- **question**: answer from `autoridad.yml`, the repository's harness and the contract. If it is a `humano` item (main, production data, product decision): `orca orchestration gate-create --task <id> --question "<una línea>" --options '["sí","no"]'`, send a PushNotification to the user with the question, and reply to the worker that it is gated and to continue with the rest.
- **escalation**: read the worker's last output (`worker-read`), decide retry or gate; never relaunch without positive proof the worker exited.
- **worker_done**: run `bash .agents/hecho.sh <rama>` in the worker's worktree yourself. Exit 0: accept, `worker-release`. Otherwise reply with the `siguiente:` line and keep it open.

Three empty waits in a row: `orca orchestration worker-list --json` and act on each row's `projection.nextAction`.

## 4. Relay

A worker whose context passes ~100k (its terminal shows the meter, or it reports it): reply "escribí ## Handoff en el contrato y mandá worker_done --outcome failed con 'relevo'", then `worker-start --task <same task> --retry-of <dispatch>` with the same spec plus "Retomá desde ## Handoff del contrato".

## 5. Report (`/tarea estado`)

| Tarea | Worker | Fase (estado → hecho.sh) | Bloqueo | Evidencia |
|---|---|---|---|---|

One row per task, from `orca orchestration task-list --json` and each worktree's `estado`. Gates pending for the user go first.

## Rules

- The tower never edits code and never pushes.
- Never ask the user for a `delegado` action; never answer a `humano` item yourself.
- Absence of a message is not failure; only positive proof of exit authorizes stop or retry.
