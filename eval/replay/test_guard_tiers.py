#!/usr/bin/env python3
"""The guard layers that had config but no code until 2026-12-01.

Each of these was a declared knob nothing read: the burst warn tier, the engagement
rate limit, untestable-parking, the journal-stall nudge, and the HALT file an
operator can touch without the CLI.
"""
import copy
import os
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import config, state
from redcat.decide import Ctx, decide
from redcat.scope import Scope

fails = []


def chk(name, got, want):
    ok = got == want
    print(f"{'ok ' if ok else 'FAIL'} {name:50} {got!r} (want {want!r})")
    if not ok:
        fails.append(name)


def ctx(profile="htb-box", st_over=None, cfg_over=None, rundir=None):
    cfg = config.resolve(profile)
    for sec, body in (cfg_over or {}).items():
        cfg.setdefault(sec, {}).update(body)
    st = copy.deepcopy(state.FRESH)
    st.update(st_over or {})
    return Ctx(cfg=cfg, state=st, scope=Scope(allow=["10.0.0.0/8"]),
               rundir=rundir or "/tmp/eng", root=str(ROOT))


IP = "nmap -sV 10.0.0.5"
now = time.time()

# burst: warn tier then hard block
c = ctx(st_over={"burst": {"target": "10.0.0.5", "window_start": now, "count": 30}})
chk("burst_max reached -> warn", decide("Bash", IP, {}, c)[0], "warn")
c = ctx(st_over={"burst": {"target": "10.0.0.5", "window_start": now, "count": 70}})
chk("burst_hard reached -> block", decide("Bash", IP, {}, c)[0], "block")
c = ctx(st_over={"burst": {"target": "10.0.0.5", "window_start": now - 600, "count": 70}})
chk("stale window -> no burst action", decide("Bash", IP, {}, c)[0], "allow")

# engagement rate limit
c = ctx(profile="pentest-internal",
        st_over={"burst": {"target": "10.0.0.5", "window_start": now, "count": 130}})
v, m = decide("Bash", IP, {}, c)
chk("rate limit exceeded -> block", v, "block")
chk("and names the cap", "caps it at 120/min" in m, True)
c = ctx(profile="htb-box",
        st_over={"burst": {"target": "10.0.0.5", "window_start": now, "count": 130}})
chk("rate_limit 0 -> only the burst guard applies",
    decide("Bash", IP, {}, c)[0], "block")

# untestable parking
c = ctx(st_over={"current_hypothesis": "H1",
                 "per_hypothesis": {"H1": {"spent": 1, "inconclusive": 4}},
                 "complexity": {"band": "low"}})
v, m = decide("Bash", IP, {}, c)
chk("untestable_max reached -> warn", v, "warn")
chk("and says PARK, not refute", "UNTESTABLE, not refuted" in m, True)
c = ctx(st_over={"current_hypothesis": "H1",
                 "per_hypothesis": {"H1": {"spent": 1, "inconclusive": 4}},
                 "parked": {"H1": {}}, "complexity": {"band": "low"}})
chk("already parked -> no repeat nudge", decide("Bash", IP, {}, c)[0], "allow")

# journal stall
c = ctx(st_over={"journal_stall": 20})
v, m = decide("Bash", IP, {}, c)
chk("journal stall -> warn", v, "warn")
chk("and explains why it matters", "successor resumes" in m, True)

# complexity scales the per-hypothesis budget
base = int(config.resolve("htb-box")["budget"]["per_hypothesis"])
c = ctx(st_over={"current_hypothesis": "H1",
                 "per_hypothesis": {"H1": {"spent": base}},
                 "complexity": {"band": "extreme"}})
chk("extreme complexity raises the cap above base spend",
    decide("Bash", IP, {}, c)[0], "allow")
c = ctx(st_over={"current_hypothesis": "H1",
                 "per_hypothesis": {"H1": {"spent": base}},
                 "complexity": {"band": "low"}})
# Low band: cap = round(base * 0.6) and the hard stop is above that, so spending
# the FULL base on one hypothesis in a single-host environment is now past the
# wall, not merely noticed. That escalation is the point of the hard stop.
chk("low complexity enforces at or below base",
    decide("Bash", IP, {}, c)[0], "block")

# the HALT file, for an operator with only a shell
d = Path(tempfile.mkdtemp())
c = ctx(rundir=str(d))
chk("no HALT file -> allow", decide("Bash", IP, {}, c)[0], "allow")
(d / "HALT").write_text("stop")
c = ctx(rundir=str(d))
v, m = decide("Bash", IP, {}, c)
chk("HALT file -> block", v, "block")
chk("and says how to clear it", "redcat resume" in m, True)

print()
if fails:
    print(f"{len(fails)} FAILED: {', '.join(fails)}")
    sys.exit(1)
print("all guard-tier cases pass")
