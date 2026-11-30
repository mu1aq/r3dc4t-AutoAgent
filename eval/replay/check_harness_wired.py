#!/usr/bin/env python3
"""The launcher branch harness must exist, be executable, and be run by something.

core/run_loop.sh and core/critic.sh were the audit's last untested surface: syntax
checks and --dry-run only, so relaunch, the usage-limit backoff, the dead-attempt
stop, the hook-alive abort, journal rotation and the surrender audit had never
executed. eval/replay/test_run_loop.sh drives them with a stub `claude`.

It takes minutes, so eval/selftest.sh does not run it — `redcat eval` does, via
tier 0. This check makes sure that wiring cannot quietly disappear, which would
leave the harness present and never executed.
"""
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
rc = 0


def fail(m: str) -> None:
    global rc
    print("  " + m)
    rc = 1


h = ROOT / "eval/replay/test_run_loop.sh"
if not h.is_file():
    fail(f"{h.relative_to(ROOT)} is missing")
    sys.exit(rc)
if not os.access(h, os.X_OK):
    fail("the harness is not executable")

stub = ROOT / "eval/replay/stub/claude"
if not (stub.is_file() and os.access(stub, os.X_OK)):
    fail("eval/replay/stub/claude is missing or not executable — the harness needs "
         "a stub model to drive the branches")

goal = (ROOT / "redcat/goal.py").read_text()
if not re.search(r"glob\(\s*[\"']test_\*\.sh[\"']\s*\)", goal):
    fail("redcat/goal.py tier0 does not run .sh suites, so the harness would never "
         "execute")

body = h.read_text()
BRANCHES = {
    "hook-alive abort": "hook-alive abort",
    "surrender STAND": "surrender audit STANDS",
    "surrender REOPEN": "REOPENS",
    "usage-limit backoff": "usage limit",
    "dead attempt": "no tool calls",
    "objective met": "objective met",
    "journal rotation": "journal rotation",
    "critic.sh": "core/critic.sh",
}
for label, marker in BRANCHES.items():
    if marker not in body:
        fail(f"the harness no longer covers: {label}")

# the harness must not reach the network or a real model
if "PATH=\"$ROOT/eval/replay/stub:$PATH\"" not in body and \
        'PATH="$ROOT/eval/replay/stub:$PATH"' not in body:
    fail("the harness does not put the stub ahead of PATH — it could call a real model")

if rc == 0:
    print(f"harness wired: {len(BRANCHES)} launcher branches, stub-driven, run by "
          f"redcat eval tier 0")
sys.exit(rc)
