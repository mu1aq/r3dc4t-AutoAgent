#!/usr/bin/env python3
"""Which interface reaches the target, with more than one tunnel up.

The live host has one tunnel at a time, so the parser is exercised against RECORDED
`ip route get` output for the multi-tunnel case: a Pro Lab and a machine VPN up
together, which is the situation the operator described. A hardcoded tun0 would be
wrong there — the right interface is per-target.
"""
import sys
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import route

fails = []


def chk(name, got, want):
    ok = got == want
    print(f"{'ok ' if ok else 'FAIL'} {name:52} {got!r} (want {want!r})")
    if not ok:
        fails.append(name)


def fake_route(out: str, rc: int = 0):
    class P:
        returncode = rc
        stdout = out
        stderr = ""
    return mock.patch("subprocess.run", return_value=P())


# a Pro Lab on tun0 and a machine VPN on tun1, both up
PROLAB = "10.10.110.5 via 10.10.14.1 dev tun0 src 10.10.14.157 uid 1000 \n    cache \n"
MACHINE = "10.10.11.42 via 10.129.0.1 dev tun1 src 10.129.14.9 uid 1000 \n    cache \n"
LAN = "192.168.1.10 dev wlan0 src 192.168.1.50 uid 1000 \n    cache \n"
LOCAL = "127.0.0.1 dev lo src 127.0.0.1 uid 1000 \n    cache \n"
WG = "10.200.0.5 dev wg0 src 10.200.0.2 uid 1000 \n    cache \n"

with fake_route(PROLAB):
    r = route.route_for("10.10.110.5")
chk("pro lab target resolves to its own tunnel", (r["dev"], r["src"]),
    ("tun0", "10.10.14.157"))
chk("and is recognised as a tunnel", r["tunnel"], True)

with fake_route(MACHINE):
    r = route.route_for("10.10.11.42")
chk("a machine target resolves to the OTHER tunnel", (r["dev"], r["src"]),
    ("tun1", "10.129.14.9"))
chk("gateway is captured", r["via"], "10.129.0.1")

with fake_route(LAN):
    r = route.route_for("192.168.1.10")
chk("a LAN target is not a tunnel", (r["dev"], r["tunnel"]), ("wlan0", False))

with fake_route(LOCAL):
    r = route.route_for("127.0.0.1")
chk("loopback has no via and is not a tunnel", (r["dev"], r["via"], r["tunnel"]),
    ("lo", "", False))

with fake_route(WG):
    r = route.route_for("10.200.0.5")
chk("wireguard counts as a tunnel", (r["dev"], r["tunnel"]), ("wg0", True))

with fake_route("", rc=2):
    chk("no route -> empty, not a crash", route.route_for("203.0.113.1"), {})
chk("no ip -> empty", route.route_for(""), {})

# the tunnel listing, from recorded `ip -brief addr show`
BRIEF = (
    "lo               UNKNOWN        127.0.0.1/8 ::1/128 \n"
    "wlan0            UP             192.168.1.50/24 \n"
    "tun0             UNKNOWN        10.10.14.157/23 dead:beef:2::109b/64 \n"
    "tun1             UNKNOWN        10.129.14.9/23 \n"
    "docker0          DOWN           172.17.0.1/16 \n")
with fake_route(BRIEF):
    ts = route.tunnels()
chk("both tunnels are listed", [t["dev"] for t in ts], ["tun0", "tun1"])
chk("with their addresses", [t["ip"] for t in ts], ["10.10.14.157", "10.129.14.9"])
chk("non-tunnels are excluded", any(t["dev"] in ("wlan0", "docker0", "lo") for t in ts),
    False)

# describe() must name the other tunnel, because that is the trap
with mock.patch("redcat.route.route_for",
                return_value={"dev": "tun1", "src": "10.129.14.9",
                              "via": "10.129.0.1", "tunnel": True}), \
     mock.patch("redcat.route.tunnels",
                return_value=[{"dev": "tun0", "state": "UNKNOWN", "ip": "10.10.14.157"},
                              {"dev": "tun1", "state": "UNKNOWN", "ip": "10.129.14.9"}]):
    d = route.describe("10.10.11.42")
chk("describe names the interface", "tun1" in d, True)
chk("describe names our address on it", "10.129.14.9" in d, True)
chk("describe warns another tunnel is up", "other tunnels up: tun0" in d, True)

print()
if fails:
    print(f"{len(fails)} FAILED: {', '.join(fails)}")
    sys.exit(1)
print("all route cases pass")
