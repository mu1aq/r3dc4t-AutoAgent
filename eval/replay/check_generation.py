#!/usr/bin/env python3
"""The generation number must match the branch that carries it.

promote-main.yml publishes redcat<N> to main only when that branch's own
config/defaults.toml declares generation = N. If the two disagree the branch
silently stops being promotable, so catch it here instead of in CI.
"""
import re
import subprocess
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
meta = tomllib.load(open(ROOT / "config/defaults.toml", "rb"))["meta"]
gen = meta.get("generation")

rc = 0
if not isinstance(gen, int):
    print(f"  [meta].generation is {gen!r}, must be an int")
    rc = 1

branch = subprocess.run(["git", "-C", str(ROOT), "branch", "--show-current"],
                        capture_output=True, text=True).stdout.strip()
if re.fullmatch(r"redcat[0-9]+", branch):
    n = int(branch.removeprefix("redcat"))
    if n != gen:
        print(f"  branch {branch} but [meta].generation = {gen} — "
              f"promotion would skip this branch")
        rc = 1
    else:
        print(f"  branch {branch} declares generation {gen} — promotable")
elif branch:
    print(f"  branch {branch!r} is not a redcat<N> branch "
          f"(generation {gen}); not promotable, which is fine for a wip branch")
else:
    print(f"  detached HEAD; generation {gen}")

if meta.get("lineage") and gen:
    if not meta["lineage"].endswith(str(gen)):
        print(f"  lineage {meta['lineage']!r} does not end at generation {gen}")
        rc = 1
sys.exit(rc)
