#!/usr/bin/env python3
"""Rewrite docs.kr provenance hashes after a translation pass.

Run it only when you have ACTUALLY re-translated. Running it to silence the drift
check would make the check useless, which is the one way this tool can do harm.
"""
import hashlib
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
KR = ROOT / "docs.kr"
HDR = re.compile(r"<!--\s*translated-from:\s*(.+?)\s*-->")
PAIR = re.compile(r"([\w./-]+\.md)@([0-9a-f]{8,64})")

changed = 0
for p in sorted(KR.glob("*.md")):
    body = p.read_text()
    m = HDR.search(body[:400])
    if not m:
        print(f"  {p.name}: no header, skipped")
        continue
    new_pairs = []
    for src, old in PAIR.findall(m.group(1)):
        sp = ROOT / src
        if not sp.is_file():
            print(f"  {p.name}: source {src} missing")
            new_pairs.append(f"{src}@{old}")
            continue
        now = hashlib.sha256(sp.read_bytes()).hexdigest()[:12]
        if now != old:
            print(f"  {p.name}: {src} {old} -> {now}")
            changed += 1
        new_pairs.append(f"{src}@{now}")
    body = body.replace(m.group(0),
                        "<!-- translated-from: " + " · ".join(new_pairs) + " -->", 1)
    p.write_text(body)
print(f"{changed} hash(es) updated" if changed else "already current")
sys.exit(0)
