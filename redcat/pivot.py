"""Scope that follows a pivot, read from the ROUTE TABLE rather than from strings.

Scope was designed as literals an operator pins before the run. A pivot breaks
that assumption: the network on the far side of a tunnel is created at run time
and it is the TARGET that hands it over. One run reached a Handler machine's own
OpenVPN server, came up on 10.8.1.2/24 -- a range DC01 pushed -- and then could
not touch the estate it had just entered, because no human could have written
that range down beforehand. The critic caught the consequence before anyone else
did: the negative the blocker rested on was a `guard.block`, not a result.

So a network may be admitted by DERIVATION instead of by declaration, under four
conditions, each of which is a boundary rather than a preference:

  * it is routed through an interface THIS RUN created. The baseline is recorded
    at launch, so the operator's own tunnels, LAN and docker bridges are not in
    it, however private their ranges.
  * it is private (RFC 1918, CGNAT, or unique-local v6). A tunnel that pushes a
    public range is pushing someone else's estate.
  * it is not a default route and not the lab VPN's own link.
  * `scope.follow_pivot` is on, which it is by default: an engagement pivots more
    than once, and an operator editing the allow list at every hop is slower and
    likelier to be wrong than deriving it. On a client engagement the far side of
    a hop can still contain hosts nobody authorised, so the control is disclosure
    rather than refusal -- the report's Scope section lists what was entered by
    derivation beside what was agreed. An operator who needs the stricter
    behaviour sets the knob false.

`deny` still wins, and every admission is an event, so a report can say which
ranges were entered by derivation and when.
"""
from __future__ import annotations

import ipaddress
import json
import subprocess
from pathlib import Path

BASELINE = "logs/.ifaces0"
# What a tunnel may legitimately hand over. A pushed PUBLIC range is somebody
# else's estate, whoever is routing it.
PRIVATE = [ipaddress.ip_network(n) for n in
           ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10",
            "fc00::/7")]


def _ifaces() -> set:
    try:
        out = subprocess.run(["ip", "-j", "link"], capture_output=True, text=True,
                             timeout=10).stdout
        return {str(r.get("ifname")) for r in json.loads(out or "[]") if r.get("ifname")}
    except Exception:
        return set()


def record_baseline(rundir: Path | str) -> set:
    """Snapshot the interfaces that existed BEFORE the run. Written once: a
    relaunch must not adopt the tunnel its predecessor opened as pre-existing."""
    p = Path(rundir) / BASELINE
    if p.is_file():
        return baseline(rundir)
    names = _ifaces()
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text("\n".join(sorted(names)) + "\n")
    return names


def baseline(rundir: Path | str) -> set:
    p = Path(rundir) / BASELINE
    if not p.is_file():
        return set()
    return {ln.strip() for ln in p.read_text(errors="replace").splitlines() if ln.strip()}


def _private(net) -> bool:
    return any(net.version == p.version and net.subnet_of(p) for p in PRIVATE)


def routes() -> list:
    """-> [(network, dev)] from the kernel. `ip -j` so nothing parses columns."""
    try:
        out = subprocess.run(["ip", "-j", "route"], capture_output=True, text=True,
                             timeout=10).stdout
        rows = json.loads(out or "[]")
    except Exception:
        return []
    found = []
    for r in rows:
        dst, dev = str(r.get("dst") or ""), str(r.get("dev") or "")
        if not dev or dst in ("", "default"):
            continue
        try:
            net = ipaddress.ip_network(dst, strict=False)
        except ValueError:
            continue
        found.append((net, dev))
    return found


def networks(rundir: Path | str, exclude_devs=()) -> list:
    """Private ranges routed through an interface this run created.

    Returns ip_network objects, not strings: a range is a range, and a scope
    check on an address is a containment test rather than a text match.
    """
    base = baseline(rundir)
    if not base:
        return []                       # no baseline: derive nothing, fail closed
    skip = set(base) | {str(d) for d in exclude_devs if d}
    out, seen = [], set()
    for net, dev in routes():
        if dev in skip or not _private(net):
            continue
        if net not in seen:
            seen.add(net)
            out.append(net)
    return out


def contains(nets, host: str) -> bool:
    try:
        addr = ipaddress.ip_address(str(host).split("/")[0].strip("[]"))
    except ValueError:
        return False
    return any(addr.version == n.version and addr in n for n in nets)
