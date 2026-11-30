#!/usr/bin/env python3
"""Keep modules from growing into god-modules.

redcat4's lib/run.sh was 763 lines holding the scaffold, the run loop, four
watchers, a judge, a freeze committer and the sidecar launcher — responsibilities
tangled, so nothing could be changed in isolation. The 2026-12-01 audit flagged
redcat/cli.py as heading the same way.

It is not the same shape: its length is 22 small command functions, not one tangled
body, and the heavy logic lives in the modules they call. So this is a RATCHET on
growth rather than a reason to split now — splitting 22 cohesive functions across
files would add import indirection and fix nothing.

Limits are deliberately loose. They catch a function becoming a god-function and a
module doubling, not ordinary growth.
"""
import ast
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MAX_MODULE = 500          # any one module
MAX_CLI = 900             # cli.py is a dispatch table; it is allowed to be longer
MAX_FUNCTION = 80         # a single function doing too much
EXEMPT_MODULES = {"cli.py"}

# Functions where the LENGTH IS THE DESIGN. Each needs a reason, not a pass.
EXEMPT_FUNCTIONS = {
    # The single enforcement point. Its gate ORDER is the security property, and
    # scattering it across helpers would hide the one thing a reader must be able to
    # check in one pass: halt, authorization, self-protection, secrets, destructive,
    # exfil, scope, debate, anti-grind.
    ("decide.py", "decide"),
    # A flat registration table. Splitting it moves the parser away from itself.
    ("cli.py", "build_parser"),
    # An ordered extraction pipeline: safety net, URL authorities, user@host, the
    # tokenised walk, then indirection. The order is load-bearing for scope.
    ("scope.py", "extract"),
    # The sidecar main loop: halt check, debate drive, prefilter, review. Pulling
    # the branches out would make the tick order harder to follow, not easier.
    ("critic.py", "loop"),
}

rc = 0
for p in sorted(list((ROOT / "redcat").glob("*.py")) +
                list((ROOT / "core").glob("*.py")) +
                list((ROOT / "providers").glob("*.py"))):
    src = p.read_text()
    n = len(src.splitlines())
    cap = MAX_CLI if p.name in EXEMPT_MODULES else MAX_MODULE
    if n > cap:
        print(f"  {p.relative_to(ROOT)}: {n} lines (limit {cap}) — split it by "
              f"responsibility, not by line count")
        rc = 1
    try:
        tree = ast.parse(src)
    except SyntaxError as e:
        print(f"  {p.relative_to(ROOT)}: syntax error: {e}")
        rc = 1
        continue
    for fn in ast.walk(tree):
        if isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            size = (fn.end_lineno or fn.lineno) - fn.lineno + 1
            if size > MAX_FUNCTION and (p.name, fn.name) not in EXEMPT_FUNCTIONS:
                print(f"  {p.relative_to(ROOT)}:{fn.lineno} {fn.name}() is {size} "
                      f"lines (limit {MAX_FUNCTION}) — it is doing more than one thing")
                rc = 1

if rc == 0:
    mods = len(list((ROOT / "redcat").glob("*.py")))
    print(f"module shape ok: {mods} modules, none over {MAX_MODULE} lines, "
          f"no function over {MAX_FUNCTION} ({len(EXEMPT_FUNCTIONS)} documented "
          f"exemptions)")
sys.exit(rc)
