#!/usr/bin/env python3
"""A workflow that force-pushes the default branch needs its guards verified.

Without these, anyone with write access could take over `main` by pushing a
branch called `redcat9`, and a fork that enables Actions would run the promotion
against its own repository.
"""
import sys
from pathlib import Path

WF = Path(__file__).resolve().parents[2] / ".github/workflows/promote-main.yml"
s = WF.read_text()
rc = 0


def need(ok: bool, what: str) -> None:
    global rc
    if not ok:
        print(f"  missing: {what}")
        rc = 1


need("fork == false" in s, "fork guard (must not run in a fork)")
need("github.actor == github.repository_owner" in s,
     "owner guard (only the owner's push promotes)")
need("^redcat[0-9]+$" in s, "exact branch-name match (redcat5-wip must be ignored)")
need("config/defaults.toml" in s and "generation" in s,
     "self-declaration guard (branch must declare its own number)")
need("contents: write" in s, "explicit token permission")
need("concurrency:" in s, "concurrency group (two promotions must not race)")
# look at the TRIGGERS, not the prose: the comment block legitimately explains
# why pull_request is absent, which an "in s" test reads as the trigger itself.
triggers = []
inside = False
for line in s.splitlines():
    if line.startswith("on:"):
        inside = True
        continue
    if inside:
        if line and not line[0].isspace():
            break
        if line.startswith("  ") and line.strip().endswith(":") and "- " not in line:
            triggers.append(line.strip().rstrip(":"))
need("pull_request" not in triggers and "pull_request_target" not in triggers,
     f"no PR trigger (found: {triggers}) — a fork PR must never promote")
need("--force " in s or "--force " in s.replace("\n", " "),
     "force push (unrelated histories cannot fast-forward)")

if rc == 0:
    print("promotion guards intact: fork, owner, exact name, self-declaration")
sys.exit(rc)
