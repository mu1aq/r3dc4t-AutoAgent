#!/usr/bin/env python3
"""One command, one target: scope seeding and VPN selection, with no network.

`redcat run Handler` used to reach nothing. create() seeds [scope].allow with the raw
argument because no address is known yet, so a machine NAME left allow = ["Handler"],
the resolved IP was out of scope, and the hook blocked every call -- the operator had
to run `redcat new --scope <ip>` first. seed_scope() completes that same intent.

The safety property is the one worth testing: it must never widen a scope a human
wrote. These cases pin both halves.
"""
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import config, engagement as E  # noqa: E402
import providers.htb as htb  # noqa: E402

PASS = FAIL = 0


def chk(label, got, want):
    global PASS, FAIL
    if got == want:
        PASS += 1
    else:
        FAIL += 1
        print(f"  FAIL {label}: want {want!r}, got {got!r}")


def allow_of(d):
    return list((E.load(d).get("scope") or {}).get("allow") or [])


r = Path(tempfile.mkdtemp())
(r / "config").symlink_to(ROOT / "config")

# 1. seeded with a NAME -> replaced by the resolved address
d = E.create("t-auto-name", "htb-box", ["Handler"], r)
chk("create seeds the raw argument", allow_of(d), ["Handler"])
note = E.seed_scope(d, "Handler", "10.129.90.111")
chk("name is replaced by the address", allow_of(d), ["10.129.90.111"])
chk("the swap is reported", bool(note), True)

# 2. idempotent
chk("second call changes nothing", E.seed_scope(d, "Handler", "10.129.90.111"), "")

# 3. an operator's own scope is NEVER touched -- the safety property
d2 = E.create("t-auto-operator", "htb-box", ["10.0.0.0/24"], r)
chk("operator scope survives", (E.seed_scope(d2, "Handler", "10.129.90.111"),
                                allow_of(d2)), ("", ["10.0.0.0/24"]))

# 4. seeded with an IP already: the argument WAS the address, nothing to complete
d3 = E.create("t-auto-ip", "htb-box", ["10.129.90.111"], r)
chk("an address argument needs no seeding",
    (E.seed_scope(d3, "10.129.90.111", "10.129.90.111"), allow_of(d3)),
    ("", ["10.129.90.111"]))

# 5. no address resolved -> refuse rather than empty the scope
d4 = E.create("t-auto-noip", "htb-box", ["Handler"], r)
chk("no address leaves the scope alone",
    (E.seed_scope(d4, "Handler", ""), allow_of(d4)), ("", ["Handler"]))

# 6. comments in the file survive the rewrite: they are the operator's documentation
body = (d / "engagement.toml").read_text()
chk("the file keeps its comments", "# deny always wins over allow" in body, True)
chk("only one allow line", body.count("allow = ["), 1)

# ── VPN selection ───────────────────────────────────────────────────────────
# Offline, so the API is stubbed. Two paths matter and the first is authoritative:
# the server HTB ASSIGNED, and the filename glob only as a fallback. A glob cannot
# know which server a file belongs to -- on the first live engagement it matched
# machines_eu-dedivip-4.ovpn while the account was on "US Machines VIP+ 4", every one
# of 65535 ports read `filtered`, and the run reached nothing for two hours.
cfg = config.resolve("htb-box")
vd = r / "var/vpn"
vd.mkdir(parents=True)
cfg["_resolved"]["root"] = str(r)
_real_assigned, _real_ovpn = htb.assigned_server, htb.ovpn_for_server

# 1. the assigned server is known -> its profile is fetched BY ID, glob ignored
htb.assigned_server = lambda c, k="": {"id": 692, "name": "US Machines VIP+ 4",
                                       "location": "US", "friendly": "US - Machines VIP+"}
htb.ovpn_for_server = lambda c, sid, d: (d / f"htb-{sid}.ovpn")
for n in ("pro_labs_us-dante-4.ovpn", "machines_eu-dedivip-4.ovpn",
          "machines_au-dedivip-1.ovpn"):
    (vd / n).write_text("x")
chk("the assigned server's profile wins over every glob match",
    htb.vpn_profile(cfg, "machine"), "var/vpn/htb-692.ovpn")

# 2. assigned but undownloadable -> fall back, and the caller is told
htb.ovpn_for_server = lambda c, sid, d: None
chk("an undownloadable profile falls back to the glob",
    htb.vpn_profile(cfg, "machine"), "var/vpn/machines_au-dedivip-1.ovpn")

# 3. the API cannot say -> glob only
htb.assigned_server = lambda c, k="": {}
chk("machine picks a machines_ profile", htb.vpn_profile(cfg, "machine"),
    "var/vpn/machines_au-dedivip-1.ovpn")          # sorted: deterministic
chk("prolab picks a pro_labs_ profile", htb.vpn_profile(cfg, "prolab"),
    "var/vpn/pro_labs_us-dante-4.ovpn")
chk("lab_kind is the default", htb.vpn_profile(cfg), htb.vpn_profile(cfg, "machine"))
chk("an unknown kind picks nothing", htb.vpn_profile(cfg, "nonsense"), "")
for n in ("pro_labs_us-dante-4.ovpn", "machines_eu-dedivip-4.ovpn",
          "machines_au-dedivip-1.ovpn"):
    (vd / n).unlink()
chk("no profiles and no API -> no pick", htb.vpn_profile(cfg, "machine"), "")

# 4. the connection type per lab kind, which is what the lookup keys on
chk("machine reads the labs connection", htb.LAB_CONN_TYPE["machine"], "labs")
chk("prolab reads the prolab connection", htb.LAB_CONN_TYPE["prolab"], "prolab")

# 5. a downloaded profile must look like one, and must not be world-readable
htb.assigned_server, htb.ovpn_for_server = _real_assigned, _real_ovpn
htb._raw = lambda c, ep, v5=False: b"client\nremote edge-us-dedivip-4.hackthebox.eu 1337\n"
got = htb.ovpn_for_server(cfg, 692, vd)
chk("a real-looking profile is cached by id", got and got.name, "htb-692.ovpn")
chk("key material is owner-only", oct(got.stat().st_mode & 0o777), "0o600")
htb._raw = lambda c, ep, v5=False: b"<!doctype html><html>login</html>"
(vd / "htb-999.ovpn").unlink(missing_ok=True)
chk("an HTML error page is NOT accepted as a profile",
    htb.ovpn_for_server(cfg, 999, vd), None)

print(f"auto-lab: {PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
