"""OS verbs the launcher needs: tmux sessions, non-TTY sudo, the VPN and the route.

Separated from redcat/launch.py because these are the only places the harness talks
to the operating system rather than to its own data, and because they are what used
to live in core/session.sh and core/net.sh. The VPN is still shell: it drives
openvpn, ping, ip and sudo, and all it returns is output for the operator, so nothing
structured crosses that seam.
"""
from __future__ import annotations

import os
import subprocess
from pathlib import Path

from . import route


def _say(m: str = "") -> None:
    print(m, flush=True)


# ── tmux: the only session layer. Zero dependency, already in the agent's shell,
#    and the operator can attach to anything live. (was core/session.sh)
def _tmux(*a: str) -> subprocess.CompletedProcess:
    return subprocess.run(["tmux", *a], capture_output=True, text=True)


def tmux_up(s: str, cwd: Path | None = None) -> None:
    if _tmux("has-session", "-t", s).returncode != 0:
        extra = ["-c", str(cwd)] if cwd else []
        _tmux("new-session", "-d", "-s", s, "-x", "220", "-y", "50", *extra)


def tmux_alive(s: str) -> bool:
    return _tmux("has-session", "-t", s).returncode == 0


def tmux_down(s: str) -> None:
    _tmux("kill-session", "-t", s)


def tmux_kill_prefix(p: str) -> None:
    out = _tmux("ls", "-F", "#{session_name}").stdout or ""
    for name in out.splitlines():
        if name == p or name.startswith(p + "_"):
            tmux_down(name)


def sidecar(s: str, cmd: str, cwd: Path | None = None) -> None:
    """A long-lived helper in its own tmux session, started in `cwd`.

    `-c` is not optional. A new session inherits the cwd of the tmux SERVER, not of
    the process asking for it, and that server can outlive the directory it was first
    started in. One did: a server left running by the launcher test suite held a cwd
    inside a run directory that was later deleted, so every sidecar it created
    afterwards started in a directory that no longer existed and the critic's model
    call died on "The current directory no longer exists (it was deleted or moved)".
    Three such failures in a row stop the critic for good, so the engagement ran
    unreviewed from its fourth minute -- no debate, no surrender audit -- and said so
    only in one `note` event.
    """
    tmux_down(s)
    extra = ["-c", str(cwd)] if cwd else []
    _tmux("new-session", "-d", "-s", s, *extra, cmd)


# ── sudo without a TTY (was core/net.sh rc_askpass_setup) ───────────────────
def askpass_setup(tmpdir: Path, env: dict) -> str:
    """Make `sudo -A` work, and return the sudo invocation callers should use.

    Two sources, in order: SUDO_PASS from .env (we write the askpass), or an askpass
    the operator already exported. The password reaches sudo through the askpass,
    never argv, so it cannot appear in `ps` or a tool log. An askpass that is already
    exported is honoured rather than replaced: it may be the operator's own, and a
    second copy of a password is worse than none.
    """
    if env.get("SUDO_PASS"):
        tmpdir.mkdir(parents=True, exist_ok=True)
        ap = tmpdir / ".askpass"
        ap.write_text('#!/bin/sh\nprintf "%s\\n" "$SUDO_PASS"\n')
        ap.chmod(0o700)
        env["SUDO_ASKPASS"] = str(ap)
        _say("[sudo] askpass wired (sudo -A available to the agent)")
        return "sudo -A"
    cur = env.get("SUDO_ASKPASS") or ""
    if cur and os.access(cur, os.X_OK):
        _say(f"[sudo] askpass already exported by the operator ({cur})")
        return "sudo -A"
    _say("[sudo] no SUDO_PASS and no usable SUDO_ASKPASS — privileged commands need "
         "NOPASSWD sudo or they will fail")
    return "sudo -n"


def _tun_devs() -> set:
    out = subprocess.run(["ip", "-br", "-o", "addr", "show", "type", "tun"],
                         capture_output=True, text=True)
    return {l.split()[0] for l in (out.stdout or "").splitlines() if l.split()}


def _pin_route(ip: str, dev: str, env: dict) -> None:
    """Send this one target down `dev`, without disturbing anything else.

    Two tunnels that share a /23 both want to install 10.129.0.0/16, and only the
    first one can: the second comes up healthy and carries no traffic. On the first
    live engagement a Pro Lab tunnel held that route while the machines tunnel sat
    idle beside it, so every port on the target read `filtered` from a link with no
    path to it. A /32 wins on specificity and touches no other route, which matters
    because the tunnel holding the /16 may belong to another engagement.
    """
    sudo = (env.get("SUDO_A") or "sudo -n").split()
    subprocess.run([*sudo, "ip", "route", "replace", f"{ip}/32", "dev", dev],
                   env=env, capture_output=True, text=True)


# ── the VPN stays in shell: it drives openvpn, ping, ip and sudo, and the only
#    thing it returns is output for the operator. No structure crosses the seam.
def vpn_ensure(r: Path, ip: str, ovpn: str, logf: Path, wait: int, env: dict,
               pin: bool = True, dev: str = "") -> None:
    before = _tun_devs()
    if dev:
        env = dict(env)
        env["RC_VPN_DEV"] = dev
    subprocess.run(
        ["bash", "-c", f'. "$1/core/net.sh"; rc_vpn_ensure "$2" "$3" "$4" "$5"',
         "_", str(r), ip, ovpn, str(logf), str(wait)],
        env=env, check=False)
    if not (pin and ip):
        return
    fresh = sorted(_tun_devs() - before)
    if not fresh:
        return
    dev = fresh[0]
    cur = route.route_for(ip).get("dev")
    if cur == dev:
        return
    _say(f"[vpn] {ip} routes via {cur or 'no tunnel'}, not the tunnel just brought up "
         f"({dev}) — two tunnels cannot both hold that route, so pinning this target "
         f"to {dev}")
    _pin_route(ip, dev, env)
    _say("[vpn] " + route.describe(ip))


def record_route(rundir: Path, ip: str) -> None:
    """Which interface reaches this target, and what address it sees us as.

    With more than one tunnel up, a handler bound to 0.0.0.0 may take the callback on
    the wrong link -- and on a client engagement it also listens on the corporate LAN.
    """
    r = route.write_tun(rundir, ip)
    _say("[route] " + route.describe(ip))
    if r.get("dev") and not r.get("tunnel"):
        _say(f"[route] WARNING: {ip} routes via {r['dev']}, which is not a tunnel. "
             f"If this target is meant to be behind a VPN, the tunnel is not up.")


