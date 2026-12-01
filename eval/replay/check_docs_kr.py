#!/usr/bin/env python3
"""Keep the Korean translation from silently going stale.

A translation makes a second source of truth, which is the failure this project
criticises redcat4 for: its knob table lived in three places, so none of them could
be trusted. docs.kr is therefore deliberately partial — generated and
fast-changing documents stay English-only — and every translated file records the
source file and the commit it was translated from.

This check fails when a source has changed since its translation, so the drift is
visible in CI instead of discovered by a reader.
"""
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
KR = ROOT / "docs.kr"
# Content hash, not a commit: the translation commit necessarily touches its own
# sources (the README index, at least), so a commit-based marker was stale the
# moment it landed. A hash also ignores a commit that changed an unrelated file.
HDR = re.compile(r"<!--\s*translated-from:\s*(.+?)\s*-->")
PAIR = re.compile(r"([\w./-]+\.md)@([0-9a-f]{8,64})")


def _sha(p: Path) -> str:
    import hashlib
    return hashlib.sha256(p.read_bytes()).hexdigest()[:12]
# deliberately English-only, with the reason stated in docs.kr/README.md
NOT_TRANSLATED = {"knobs.md", "known_gaps.md", "roadmap.md", "contribute.md"}

rc = 0


def fail(m: str) -> None:
    global rc
    print("  " + m)
    rc = 1


if not KR.is_dir():
    print("docs.kr/ absent — nothing to check")
    sys.exit(0)

files = sorted(KR.glob("*.md"))
if not files:
    fail("docs.kr/ exists but is empty")

index = (KR / "README.md")
index_body = index.read_text() if index.is_file() else ""
if not index_body:
    fail("docs.kr/README.md is missing: a translation set needs an index that says "
         "what is NOT translated and why")

stale = []
for p in files:
    head = p.read_text(errors="replace")[:400]
    m = HDR.search(head)
    if not m:
        fail(f"{p.name}: no provenance header. First line must be "
             f"<!-- translated-from: <source>@<sha256-12> [· ...] -->")
        continue
    pairs = PAIR.findall(m.group(1))
    if not pairs:
        fail(f"{p.name}: header names no source@hash pair")
        continue
    for src, recorded in pairs:
        sp = ROOT / src
        if not sp.is_file():
            fail(f"{p.name}: source {src} does not exist")
            continue
        actual = _sha(sp)
        if actual != recorded:
            stale.append(f"{p.name} <- {src} (recorded {recorded}, now {actual})")

    if p.name != "README.md" and p.name not in index_body:
        fail(f"{p.name} is not linked from docs.kr/README.md")

    if "| key | default |" in p.read_text():
        fail(f"{p.name} carries a knob table; that belongs only in the generated "
             f"docs/knobs.md and must not be translated")

# a document we chose not to translate must not appear translated
for n in NOT_TRANSLATED:
    if (KR / n).is_file():
        fail(f"docs.kr/{n} exists, but it is on the deliberately-untranslated list "
             f"(generated or fast-changing). Remove it or update the list and say why "
             f"in docs.kr/README.md")

if stale:
    print("  translations are behind their source:")
    for s in stale:
        print(f"    {s}")
    print("  Re-translate, then update the hash in the header "
          "(eval/replay/retag_docs_kr.py rewrites them).")
    rc = 1

if rc == 0:
    print(f"docs.kr consistent: {len(files)} file(s), every one with provenance, "
          f"sources unchanged since translation")
sys.exit(rc)
