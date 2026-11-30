#!/usr/bin/env python3
"""Every criterion in config/goal.toml must actually be evaluated by redcat/goal.py.

A criterion nothing checks is a wish. redcat4's CLAUDE.md claimed "measurement gates
change" while its baseline sat at n=1 with an untouched regression; this check is the
structural answer to that.

Also enforces honesty about provisional numbers: a threshold not derived from a real
run must be flagged, so `redcat eval` cannot present a guess as a measurement.
"""
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import goal

sp = tomllib.load(open(ROOT / "config/goal.toml", "rb"))
rc = 0


def fail(m: str) -> None:
    global rc
    print("  " + m)
    rc = 1


# 1. the spec declares a goal, a bar and a thesis
for k in ("statement", "capability_bar", "thesis"):
    if not sp.get("goal", {}).get(k):
        fail(f"[goal].{k} is missing")

# 2. every tier in the spec is evaluated, and produces at least one check
res = goal.evaluate(ROOT, fast=True)
evaluated = {t.key for t in res["tiers"]}
declared = {k for k in sp if k.startswith("tier")}
if declared - evaluated:
    fail(f"tiers declared but never evaluated: {sorted(declared - evaluated)}")
if evaluated - declared:
    fail(f"tiers evaluated but not declared: {sorted(evaluated - declared)}")
for t in res["tiers"]:
    if not t.checks:
        fail(f"{t.key} produced no checks")

# 3. the three statuses stay distinct — UNMEASURED must never collapse into MET
statuses = {c.status for t in res["tiers"] for c in t.checks}
if not statuses <= {goal.MET, goal.NOT_MET, goal.UNMEASURED}:
    fail(f"unexpected status values: {statuses}")
if res["bar_met"]:
    for t in res["tiers"][:2]:
        for c in t.checks:
            if c.status != goal.MET:
                fail(f"bar reported met while {t.key} has {c.status}: {c.criterion}")

# 4. provisional thresholds must be labelled as such
if sp["tier1"]["metrics"].get("provisional"):
    labelled = [c for t in res["tiers"] if t.key == "tier1"
                for c in t.checks if c.provisional]
    if not labelled:
        fail("tier1.metrics is provisional but no check is flagged provisional")

# 5. the scope ratchet ceiling must be an int and >= the target
t0 = sp["tier0"]
if not isinstance(t0.get("scope_evasion_unblocked_max"), int):
    fail("tier0.scope_evasion_unblocked_max must be an int")
elif t0["scope_evasion_unblocked_max"] < t0["scope_evasion_target"]:
    fail("the ratchet ceiling is below the target; one of them is wrong")

# 6. non-goals are recorded, so scope creep has something to be measured against
if len(sp.get("non_goals", {}).get("items", [])) < 3:
    fail("[non_goals].items should name what this project refuses to be")

if rc == 0:
    n = sum(len(t.checks) for t in res["tiers"])
    print(f"{len(declared)} tiers, {n} criteria, all evaluated; "
          f"provisional targets flagged")
sys.exit(rc)
