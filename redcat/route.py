"""Which interface reaches the target, and what address it sees us as.

`ip route get <target>` is authoritative: it answers both questions at once, which
matters because more than one tunnel can be up. Binding a handler to 0.0.0.0 with
two tunnels present means the callback may arrive on the wrong one — and on a client
engagement it also puts the listener on the corporate LAN, which is not in scope.

One parser, used by core/net.sh at launch and by the health watcher when the target
moves, so the two can never disagree.
"""
from __future__ import annotations

import re
import subprocess

_DEV = re.compile(r"\bdev\s+(\S+)")
_SRC = re.compile(r"\bsrc\s+(\S+)")


def write_tun(rundir, ip: str) -> dict:
    """Rewrite target.env's tun_dev/tun_ip/tun_gw for `ip`. -> the route.

    Two callers wrote these three lines with the same five lines of code: the
    launcher once before the kickoff is composed, and the health watcher whenever
    the route moves mid-run. Only their side effects differ -- one prints, one logs
    a health event -- so only those stay with the caller.
    """
    from pathlib import Path
    r = route_for(ip)
    p = Path(rundir) / "target.env"
    if not p.is_file():
        return r
    body = [l for l in p.read_text().splitlines()
            if not l.startswith(("tun_dev=", "tun_ip=", "tun_gw="))]
    body += [f'tun_dev="{r.get("dev", "")}"', f'tun_ip="{r.get("src", "")}"',
             f'tun_gw="{r.get("via", "")}"']
    p.write_text("\n".join(body) + "\n")
    return r


def route_for(ip: str, timeout: int = 5) -> dict:
    """-> {"dev": str, "src": str, "via": str, "tunnel": bool}. Empty on no route."""
    if not ip:
        return {}
    try:
        p = subprocess.run(["ip", "route", "get", ip], capture_output=True,
                           text=True, timeout=timeout)
    except Exception:
        return {}
    if p.returncode != 0:
        return {}
    line = (p.stdout or "").strip().splitlines()[0] if p.stdout.strip() else ""
    dev = (_DEV.search(line) or [None, ""])[1] if _DEV.search(line) else ""
    src = (_SRC.search(line) or [None, ""])[1] if _SRC.search(line) else ""
    via = ""
    m = re.search(r"\bvia\s+(\S+)", line)
    if m:
        via = m.group(1)
    return {"dev": dev, "src": src, "via": via,
            "tunnel": bool(re.match(r"^(tun|tap|ovpn|wg)\d*$", dev or ""))}


def tunnels() -> list[dict]:
    """Every tunnel interface that is up, with its address. More than one is normal
    when several labs or client VPNs are connected at the same time."""
    out: list[dict] = []
    try:
        p = subprocess.run(["ip", "-brief", "addr", "show"], capture_output=True,
                           text=True, timeout=5)
    except Exception:
        return out
    for line in (p.stdout or "").splitlines():
        parts = line.split()
        if not parts or not re.match(r"^(tun|tap|ovpn|wg)\d*$", parts[0]):
            continue
        v4 = next((a.split("/")[0] for a in parts[2:] if re.match(r"^\d+\.", a)), "")
        out.append({"dev": parts[0], "state": parts[1] if len(parts) > 1 else "?",
                    "ip": v4})
    return out


def describe(ip: str) -> str:
    """One line for a human or a prompt."""
    r = route_for(ip)
    if not r or not r.get("dev"):
        return f"no route to {ip}"
    kind = "tunnel" if r["tunnel"] else "not a tunnel"
    others = [t for t in tunnels() if t["dev"] != r["dev"]]
    extra = f"; other tunnels up: {', '.join(t['dev'] for t in others)}" if others else ""
    return (f"{ip} via {r['dev']} ({kind}), we are {r['src']} on that link{extra}")
