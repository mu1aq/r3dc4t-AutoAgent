#!/usr/bin/env python3
"""The route must be resolved BEFORE the kickoff is composed.

The kickoff tells the solver which interface carries the route and what address to
bind a handler to, reading both from target.env -- which the route step writes. While
the VPN and route blocks ran after the kickoff, every FIRST run of a target shipped
"Route to the target: ? (we are ? on that link)" and the callback advice was blank,
so a reverse shell went to whatever 0.0.0.0 happened to take it. Ordering is the
whole fix, which makes it exactly the kind of thing that silently regresses.
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
body = (ROOT / "redcat/launch.py").read_text()

marks = {
    "vpn": "vpn_ensure(r,",
    "route": "record_route(rundir,",
    "kickoff": "kickoff = build_kickoff(",
}
at = {}
for k, m in marks.items():
    if m not in body:
        print(f"  redcat/launch.py no longer contains the {k} step ({m!r})")
        sys.exit(1)
    at[k] = body.index(m)

rc = 0
for earlier in ("vpn", "route"):
    if at[earlier] > at["kickoff"]:
        print(f"  the {earlier} step runs AFTER the kickoff is composed; the kickoff "
              f"would ship an empty route and callback address on a first run")
        rc = 1
if rc == 0:
    print("launch.py resolves the VPN and route before composing the kickoff")
sys.exit(rc)
