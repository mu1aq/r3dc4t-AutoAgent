#!/usr/bin/env python3
"""A provider may not write to stdout. The launcher parses that stdout as JSON.

core/run_loop.sh prepares a run with PREP="$(python3 - ...)" and json.loads the
result. The prep block imports the provider and calls resolve() then start(), so
anything either of them prints lands inside the captured text. A single
`[htb] token OK (aud=6, ...)` line made the JSON unparseable: rundir came back empty
and the launcher then failed with `cd: null directory`, a missing /config.json and
`mkdir: cannot create directory '/logs'` — not one of which named the provider or the
token. Progress belongs on stderr, which command substitution does not capture.

Static, so it holds for a provider this suite never calls and needs no network.
"""
import ast
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
rc = 0


def fail(msg: str) -> None:
    global rc
    print("  " + msg)
    rc = 1


n = 0
for p in sorted((ROOT / "providers").glob("*.py")):
    tree = ast.parse(p.read_text(encoding="utf-8"), filename=str(p))
    for node in ast.walk(tree):
        if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
                and node.func.id == "print"):
            continue
        n += 1
        if not any(k.arg == "file" for k in node.keywords):
            fail(f"providers/{p.name}:{node.lineno}: print() with no file= — "
                 f"stdout is the launcher's JSON channel; use file=sys.stderr")

if rc == 0:
    print(f"providers write no stdout ({n} print call(s), every one redirected)")
sys.exit(rc)
