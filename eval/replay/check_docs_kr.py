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
HDR = re.compile(r"<!--\s*source:\s*(.+?)\s*·\s*translated-from:\s*([0-9a-f]{7,40})\s*-->")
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
             f"<!-- source: <path> · translated-from: <commit> -->")
        continue
    src_spec, sha = m.group(1), m.group(2)
    # the index may cite several sources; check each that looks like a path
    for src in re.findall(r"[\w./-]+\.md", src_spec):
        sp = ROOT / src
        if not sp.is_file():
            fail(f"{p.name}: source {src} does not exist")
            continue
        q = subprocess.run(
            ["git", "-C", str(ROOT), "log", "--oneline", f"{sha}..HEAD", "--", src],
            capture_output=True, text=True)
        if q.returncode == 0 and q.stdout.strip():
            n = len(q.stdout.strip().splitlines())
            stale.append(f"{p.name} <- {src} ({n} commit(s) since {sha})")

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
    print("  Re-translate, then update the translated-from commit in the header.")
    rc = 1

if rc == 0:
    print(f"docs.kr consistent: {len(files)} file(s), every one with provenance, "
          f"sources unchanged since translation")
sys.exit(rc)
