#!/usr/bin/env python3
"""Every registered subcommand must sit in a help group or be explicitly hidden.
Twenty flat entries in one brace-blob was the interface before grouping; this
stops it regrowing silently."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import cli

# introspect the real parser: several commands are registered from a loop
# variable, so scraping the source text misses them.
_sub = next(a for a in cli.build_parser()._actions
            if a.__class__.__name__ == "_SubParsersAction")
registered = set(_sub._name_parser_map)
placed = {c for _, _, cmds in cli.GROUPS for c in cmds}
hidden = set(cli.HIDDEN)

missing = registered - placed - hidden
extra = (placed | hidden) - registered
rc = 0
if missing:
    print(f"ungrouped subcommands: {sorted(missing)}")
    rc = 1
if extra:
    print(f"listed but not registered: {sorted(extra)}")
    rc = 1
for name, _, cmds in cli.GROUPS:
    if len(cmds) > 5:
        print(f"group '{name}' has {len(cmds)} commands — split it")
        rc = 1
if rc == 0:
    print(f"{len(registered)} subcommands: {len(placed)} grouped into "
          f"{len(cli.GROUPS)} groups, {len(hidden)} hidden")
sys.exit(rc)
