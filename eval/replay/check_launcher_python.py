#!/usr/bin/env python3
"""The launcher must not compute in one language and reason in another.

core/run_loop.sh assembled argv in bash, called Python for every config read, and
passed the prepared run back as JSON over command substitution. Three defects in one
afternoon came from that seam and none of them named its own cause: a provider's
progress line on stdout made the JSON unparseable, so rundir came back empty and the
run died on `cd: null directory`; the watchdog subshell read an uninitialised counter
and `set -u` killed it on the first pass of every run; and nothing assembling an argv
array in bash could know the CLI refuses stream-json without --verbose.

So the shim stays a shim. If logic grows back into it, this fails.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
rc = 0


def fail(m: str) -> None:
    global rc
    print("  " + m)
    rc = 1


shim = (ROOT / "core/run_loop.sh").read_text()
code = [l for l in shim.splitlines()
        if l.strip() and not l.lstrip().startswith("#")]
if len(code) > 8:
    fail(f"core/run_loop.sh has {len(code)} lines of code; it is meant to exec "
         f"redcat/launch.py and nothing else")
if "redcat.launch" not in shim:
    fail("core/run_loop.sh does not exec redcat.launch")
for bad, why in (("CFG_GET", "config reads belong in the launcher, as dict access"),
                 ("CLAUDE_ARGS", "argv assembly in bash cannot be checked"),
                 ("json.load", "the prepared run must not cross a pipe as JSON")):
    if bad in shim:
        fail(f"core/run_loop.sh contains {bad!r}: {why}")

launch = ROOT / "redcat/launch.py"
if not launch.is_file():
    fail("redcat/launch.py is missing")
else:
    body = launch.read_text()
    # the watchdog is a thread now; a subshell is what died under set -u
    if "threading" not in body:
        fail("redcat/launch.py has no thread: the watchdog must not be a subshell")
    # argv assembly lives with the rest of what the solver is handed
    argv = ROOT / "redcat/kickoff.py"
    if not argv.is_file():
        fail("redcat/kickoff.py is missing")
    elif not re.search(r'output_format.*stream-json.*verbose', argv.read_text(), re.S):
        fail("redcat/kickoff.py does not assert --verbose for stream-json")

if rc == 0:
    print(f"launcher is python; the shim is {len(code)} lines of exec")
sys.exit(rc)
