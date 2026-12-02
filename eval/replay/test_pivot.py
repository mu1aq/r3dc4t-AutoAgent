#!/usr/bin/env python3
"""Scope that follows a pivot, derived from the route table.

A pivot cannot be pinned beforehand: the range on the far side of a tunnel is
created at run time and the TARGET hands it over. One run reached a machine's own
OpenVPN server, came up on 10.8.1.2/24 — a range DC01 pushed — and could not
touch the estate it had just entered. The critic found the consequence first: the
negative the blocker rested on was a `guard.block`, not a result.

The four boundaries below are the whole safety argument, so each has a case.
"""
import ipaddress
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import pivot  # noqa: E402
from redcat.scope import Scope  # noqa: E402

PASS = FAIL = 0


def chk(label, got, want):
    global PASS, FAIL
    if got == want:
        PASS += 1
    else:
        FAIL += 1
        print(f"  FAIL {label}: want {want!r}, got {got!r}")


N = ipaddress.ip_network

# ── only PRIVATE ranges. A tunnel pushing a public range pushes someone else's
# estate, whoever is routing it.
for cidr in ("10.8.1.0/24", "172.16.1.0/24", "192.168.37.0/24", "100.64.1.0/24",
             "fc00::/64"):
    chk(f"{cidr} is private", pivot._private(N(cidr)), True)
for cidr in ("8.8.8.0/24", "1.1.1.0/24", "2001:db8::/64"):
    chk(f"{cidr} is NOT private", pivot._private(N(cidr)), False)

# ── only interfaces THIS RUN created, and the baseline is what decides
with tempfile.TemporaryDirectory() as d:
    rundir = Path(d)
    (rundir / "logs").mkdir()
    chk("no baseline derives nothing", pivot.networks(rundir), [])
    before = pivot.record_baseline(rundir)
    chk("the baseline is recorded", (rundir / pivot.BASELINE).is_file(), True)
    chk("recording twice does not re-snapshot",
        pivot.record_baseline(rundir), before)
    # every interface on this box is in the baseline, so nothing is derived
    chk("a run that opened nothing derives nothing", pivot.networks(rundir), [])

    # A baseline that pretends one device is new. Two protections, and they are
    # different: the BASELINE is what keeps an operator's own tunnels out (they
    # existed first), and exclude_devs is only for the lab VPN this launcher
    # brought up itself, which by definition did NOT exist first.
    live = {dev for _, dev in pivot.routes()}
    newdev = next((d for d in live if d.startswith(("tun", "tap", "ppp"))), None)
    if newdev:
        others = sorted(live - {newdev})
        (rundir / pivot.BASELINE).write_text("\n".join(["lo"] + others) + "\n")
        got = [str(n) for n in pivot.networks(rundir)]
        mine = [str(n) for n, d in pivot.routes() if d == newdev
                and pivot._private(n)]
        chk("a range routed through a run-created device is derived",
            all(m in got for m in mine) and bool(mine), True)
        chk("a device in the baseline contributes nothing",
            [n for n in got if n not in mine], [])
        chk("...and naming it as the lab device removes it too",
            pivot.networks(rundir, exclude_devs=(newdev,)), [])

# ── deny still wins, and a derived range is not a wildcard
s = Scope(allow=["10.129.90.195"], deny=["10.8.1.9"], pivot=[N("10.8.1.0/24")])
chk("the declared target is allowed", s.verdict("10.129.90.195"), "allow")
chk("a derived range is allowed", s.verdict("10.8.1.1"), "allow")
chk("deny beats a derived range", s.verdict("10.8.1.9"), "deny")
chk("outside both is unknown", s.verdict("10.9.9.9"), "unknown")
chk("another private range is NOT admitted by implication",
    s.verdict("192.168.37.1"), "unknown")
chk("a hostname is not matched by a range", s.verdict("dc01.acme.local"), "unknown")

# ── the knob is a profile decision, and a client engagement may pivot too: what
# keeps that defensible is that the report names the derived ranges, not that the
# run refuses them.
import sys as _sys  # noqa: E402

_sys.path.insert(0, str(ROOT))
from redcat import config as _cfg  # noqa: E402
from redcat.report import _scope  # noqa: E402

for prof in ("htb-insane", "pentest-internal"):
    chk(f"{prof} may follow a pivot",
        _cfg.resolve(prof)["scope"]["follow_pivot"], True)
rep = "\n".join(_scope({"scope": {"allow": ["10.10.11.42"], "deny": []}},
                       ["10.8.1.0/24"]))
chk("the report names a derived range", "10.8.1.0/24" in rep, True)
chk("...and says it was not agreed to", "derivation" in rep, True)
chk("no derived range, no extra line",
    "derivation" in "\n".join(_scope({"scope": {"allow": ["x"], "deny": []}})), False)

# ── and with the feature off, a Scope carries no derived ranges at all
plain = Scope(allow=["10.129.90.195"])
chk("off by construction", plain.pivot, [])
chk("...so the far side stays unknown", plain.verdict("10.8.1.1"), "unknown")

# containment is numeric, not textual
chk("contains() takes an address", pivot.contains([N("10.8.1.0/24")], "10.8.1.7"), True)
chk("contains() rejects a non-address", pivot.contains([N("10.8.1.0/24")], "x"), False)
chk("contains() does not cross versions",
    pivot.contains([N("fc00::/64")], "10.8.1.7"), False)

print(f"pivot: {PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
