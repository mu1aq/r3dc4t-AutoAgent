#!/usr/bin/env python3
"""Every declared knob must be read by code.

"Configuration is the schema" was 84% true at the 2026-12-01 audit: 15 of 88 keys
were declared and never read, each either a dropped feature or an unfinished one.
A knob nothing reads is a lie in the documentation, because docs/knobs.md is
generated from this file and presents it as settable.
"""
import pathlib
import re
import sys
import tomllib

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = tomllib.load(open(ROOT / "config/defaults.toml", "rb"))
src = "\n".join(
    p.read_text(errors="replace")
    for ext in ("*.py", "*.sh")
    for p in ROOT.rglob(ext)
    if "var/" not in str(p) and ".git" not in str(p))

unread = [f"{sec}.{k}" for sec, body in spec.items() if isinstance(body, dict)
          for k in body if not re.search(rf'["\']{re.escape(k)}["\']', src)]
total = sum(len(v) for v in spec.values() if isinstance(v, dict))

if unread:
    print(f"  {len(unread)} of {total} knobs are declared but never read:")
    for u in unread:
        print(f"    {u}")
    print("  Implement it, or remove it — docs/knobs.md presents it as settable.")
    sys.exit(1)
print(f"all {total} knobs are read by code")
