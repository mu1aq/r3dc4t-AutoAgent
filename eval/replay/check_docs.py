#!/usr/bin/env python3
"""Documentation invariants. redcat4 had five docs totalling 156 KB with the knob
table in three places and a stale `cd /home/kali/redcat2` in the quick start, so
there were zero sources of truth. These checks keep each doc to one job."""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import cli

DOCS = ROOT / "docs"
rc = 0


def fail(msg: str) -> None:
    global rc
    print("  " + msg)
    rc = 1


# 1. every visible subcommand is documented in usage_full.md
full = (DOCS / "usage_full.md").read_text()
for _, _, cmds in cli.GROUPS:
    for c in cmds:
        if f"`redcat {c}" not in full:
            fail(f"usage_full.md does not document `redcat {c}`")

# 2. the knob reference is in sync with the schema (it is generated)
before = (DOCS / "knobs.md").read_text()
subprocess.run([sys.executable, "-c",
                "import sys;sys.path.insert(0,sys.argv[1]);"
                "from redcat.cli import main;main(['config','docs'])", str(ROOT)],
               capture_output=True, check=False)
if (DOCS / "knobs.md").read_text() != before:
    fail("docs/knobs.md is stale — run: redcat config docs")

# 3. no hand-written knob table outside the generated file
for p in DOCS.glob("*.md"):
    if p.name == "knobs.md":
        continue
    body = p.read_text()
    if "| key | default |" in body:
        fail(f"{p.name} carries a knob table; that belongs only in knobs.md")

# 4. no stale path inside a COPYABLE command. Prose may quote redcat4's dead
#    /home/kali/redcat4/lib/hook_log.sh as evidence — that is the point of the
#    story. What must never appear is a command a reader would paste, which is
#    exactly what redcat4 shipped: `cd /home/kali/redcat2` in its quick start.
import re
for p in list(DOCS.glob("*.md")) + [ROOT / "README.md", ROOT / "CLAUDE.md"]:
    body = p.read_text()
    # fenced blocks only: an inline `path` in prose is formatting, and quoting
    # the dead path as evidence is the whole point of the story.
    fences = re.findall(r"```[a-z]*\n(.*?)```", body, re.S)
    for chunk in fences:
        for bad in ("/home/kali/", "/mnt/c/", "cd /home/"):
            if bad in chunk:
                fail(f"{p.name}: copyable command contains {bad!r}: {chunk.strip()[:60]}")

# 5. every doc is reachable from the README index (docs.kr has its own index,
#    checked by check_docs_kr.py)
readme = (ROOT / "README.md").read_text()
for p in sorted(DOCS.glob("*.md")):
    if p.name not in readme:
        fail(f"{p.name} is not linked from README.md")

# 6. every module must be named in developers.md.
#    Found by audit: route.py, the no-pty class, the PTY probe and the listener
#    warning existed only in known_gaps.md — which reads as "what is broken", not as
#    the place a reader looks. A new module landing undocumented is the recurring
#    shape of that, so it is checked rather than remembered.
dev = (DOCS / "developers.md").read_text()
for mod in sorted((ROOT / "redcat").glob("*.py")):
    if mod.stem == "__init__":
        continue
    if mod.name not in dev and f"`{mod.stem}" not in dev and f"{mod.stem}." not in dev:
        fail(f"developers.md never mentions redcat/{mod.name} — a reader looking for "
             f"it would find nothing")

# 6b. each enforcement gate in decide() must appear in safety.md's order table,
#     because that table is what an operator checks before a real engagement.
safety_body = (DOCS / "safety.md").read_text().lower()
for gate, token in (("halt", "halt"), ("authorization", "authorization"),
                    ("self-protection", "self-protection"),
                    ("spoiler", "spoiler"), ("secret", "secret"),
                    ("host-destructive", "destructive"), ("exfil", "exfil"),
                    ("scope", "scope"), ("listener", "listener"),
                    ("debate", "debate"), ("anti-grind", "anti-grind")):
    if token not in safety_body:
        fail(f"safety.md's enforcement table is missing the {gate} gate")

# 7. the safety doc must state the enforcement order, since it is load-bearing
safety = (DOCS / "safety.md").read_text()
for must in ("fail closed", "halt", "authorization", "scope",
             "enforcement order"):
    if must not in safety.lower():
        fail(f"safety.md does not cover {must!r}")
for any_of in (("fails open", "fail open"),):
    if not any(v in safety.lower() for v in any_of):
        fail(f"safety.md does not cover the fail-open split ({any_of[0]})")

if rc == 0:
    n = len(list(DOCS.glob("*.md")))
    print(f"{n} docs consistent: every command documented, knob table generated "
          f"and in sync, no stale paths")
sys.exit(rc)
