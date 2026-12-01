#!/usr/bin/env python3
"""PreToolUse(Bash): route heavy commands (tests, type-checks, builds) through `heavy`.

Adapted from heavy-gate (MIT, github.com/LautaroAcosta/heavy-gate @ 0bdcf4d). `heavy` and
`heavy-guard` are machine pieces, installed by machine/heavy-gate/install.sh; this is the half
that makes agents use them without remembering to.

Reads the hook JSON on stdin. If the command runs jest/vitest/tsc/eslint/playwright/lerna/nx/
turbo or an npm/pnpm/yarn/bun test/build/lint script, it returns `updatedInput` with the command
wrapped as `heavy /bin/bash -c '<original>'`. bash, not /bin/sh: on Ubuntu sh is dash, and the
Bash tool's commands are written for bash (`[[`, `source`, `set -o pipefail`).
Otherwise it prints nothing. It never blocks: on any error, or when `heavy` is not installed on
this machine, the command goes through untouched.

Off: HARNESS_HEAVY_GATE=off (or HEAVY_DISABLE=1) in Claude's environment, or HEAVY_BYPASS=1 in
the command itself.
"""
import json
import os
import re
import shlex
import shutil
import sys

BASH = "/bin/bash"

# Binaries that are always heavy.
HEAVY_BINS = {"jest", "vitest", "tsc", "eslint", "mocha", "stryker", "vue-tsc"}
# Script names that usually mean tests or builds.
SCRIPT_RE = re.compile(r"^(test|build|lint|typecheck|type-check|tsc|check|e2e|ci|mutation|stryker|verify)([:\-].*)?$")
ENV_ASSIGN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
SPLIT_RE = re.compile(r"&&|\|\||;|\||\n|\(|\)|`|\$\(")
SEPARATORS = {";", "&&", "||", "|", "&", "(", ")", ";;", "|&"}
HEREDOC_RE = re.compile(r"<<-?\s*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1")
# Package-manager options that take a value as the next word: `pnpm --filter web test`.
PM_VALUE_FLAGS = {"--filter", "-F", "-C", "--dir", "--prefix", "--workspace", "-w", "--cwd"}
PREFIXES = ("env", "time", "exec", "nice", "command", "nohup", "timeout", "perfil")


def heavy_bin():
    found = os.environ.get("HEAVY_BIN") or shutil.which("heavy") or os.path.expanduser("~/.local/bin/heavy")
    return found if os.path.isfile(found) and os.access(found, os.X_OK) else None


def segments(command):
    """Split a shell command into simple commands, respecting quotes.

    `grep 'a|jest' x` is one command (grep), not two.
    """
    out = []
    heredoc_end = None
    for line in command.splitlines():
        # Heredoc bodies are data (commit messages, scripts), not commands.
        if heredoc_end is not None:
            if line.strip() == heredoc_end:
                heredoc_end = None
            continue
        m = HEREDOC_RE.search(line)
        if m:
            heredoc_end = m.group(2)
            line = line[:m.start()]
        try:
            lex = shlex.shlex(line, posix=True, punctuation_chars=";&|()")
            lex.whitespace_split = True
            lex.commenters = "#"
            cur = []
            for tok in lex:
                if tok in SEPARATORS:
                    if cur:
                        out.append(" ".join(shlex.quote(t) for t in cur))
                    cur = []
                else:
                    cur.append(tok)
            if cur:
                out.append(" ".join(shlex.quote(t) for t in cur))
        except ValueError:  # unbalanced quotes: fall back to a naive split
            out.extend(s for s in SPLIT_RE.split(line) if s.strip())
    return out


def words_of(segment):
    try:
        return shlex.split(segment, comments=True)
    except ValueError:
        return segment.split()


def pm_args(rest):
    """A package manager's words without its leading options (and their values)."""
    out, skip = [], False
    for a in rest:
        if skip:
            skip = False
            continue
        if a.startswith("-"):
            skip = a in PM_VALUE_FLAGS
            continue
        out.append(a)
    return out


def again(words):
    return bool(words) and is_heavy_segment(" ".join(shlex.quote(a) for a in words))


def is_heavy_segment(segment):
    w = words_of(segment)
    while w and (ENV_ASSIGN.match(w[0]) or w[0] in PREFIXES or w[0] == "--"):
        # `timeout 600 vitest`, `perfil casal -- pnpm test`: drop the prefix and its argument.
        if w[0] in ("timeout", "perfil") and len(w) > 1:
            w = w[2:]
        else:
            w = w[1:]
    if not w:
        return False
    prog = os.path.basename(w[0])
    rest = w[1:]
    if prog in ("npx", "bunx", "pnpx"):
        return again([a for a in rest if not a.startswith("-")])
    if prog == "node":
        script = next((a for a in rest if not a.startswith("-")), "")
        return bool(re.search(r"(^|/)(jest|vitest|tsc|lerna|nx|eslint)(\.js)?$|jest-cli|/bin/jest", script))
    if prog in HEAVY_BINS:
        return True
    if prog == "playwright":
        return bool(rest) and rest[0] == "test"
    if prog in ("next", "vite", "nest", "astro"):
        return bool(rest) and rest[0] == "build"
    if prog == "turbo":
        return bool(rest) and (rest[0] == "run" or bool(SCRIPT_RE.match(rest[0])))
    if prog == "lerna":
        return bool(rest) and rest[0] in ("run", "exec")
    if prog == "nx":
        return bool(rest) and rest[0] not in ("graph", "show", "report", "list", "reset", "daemon", "--version", "--help")
    if prog in ("npm", "pnpm", "yarn", "bun"):
        args = pm_args(rest)
        if not args:
            return False
        if args[0] in ("exec", "dlx", "x"):
            return again(args[1:])
        if args[0] in ("test", "t", "tst"):
            return True
        if args[0] in ("run", "run-script"):
            return bool(args[1:]) and bool(SCRIPT_RE.match(args[1]))
        if prog in ("yarn", "pnpm", "bun"):
            # `pnpm vitest run` runs the local binary; `pnpm typecheck` runs a script.
            return bool(SCRIPT_RE.match(args[0])) or again(args)
    return False


def is_heavy(command):
    return any(is_heavy_segment(seg) for seg in segments(command))


def main():
    if os.environ.get("HARNESS_HEAVY_GATE") == "off" or os.environ.get("HEAVY_DISABLE"):
        return 0
    try:
        data = json.load(sys.stdin)
    except ValueError:
        return 0
    if data.get("tool_name") != "Bash":
        return 0
    heavy = heavy_bin()
    if not heavy:
        return 0
    tool_input = data.get("tool_input") or {}
    cmd = tool_input.get("command") or ""
    first = cmd.lstrip().split(None, 1)[0] if cmd.strip() else ""
    if not cmd or os.path.basename(first) == "heavy" or "HEAVY_BYPASS=1" in cmd:
        return 0
    if not is_heavy(cmd):
        return 0
    new_input = dict(tool_input)
    new_input["command"] = f"{shlex.quote(heavy)} {BASH} -c {shlex.quote(cmd)}"
    print(json.dumps({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "updatedInput": new_input,
            "additionalContext": "This heavy command ran through the machine-wide `heavy` queue. If it "
                                 "took a while to start, it was waiting for a free slot or free memory; "
                                 "do not cancel or retry it, and give long suites a generous timeout or "
                                 "run_in_background. `heavy status` shows the queue.",
        }
    }))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(0)
