"""Putting a dead sidecar back, and saying so every time.

Both sidecars stop themselves for good reasons -- a critic that cannot reach a
model is not a critic -- and both used to stop in silence. One run lost its
reviewer four minutes in and continued for hours with no debate and no surrender
audit; another lost the watchers and the only symptom was a status.md that
stopped being true 55 minutes before the run did. So each is checked at every
attempt boundary, and a death is reported on every attempt rather than once.
"""
from __future__ import annotations

from pathlib import Path

from .session import sidecar, tmux_alive


def _say(msg: str) -> None:
    import sys
    sys.stderr.write(msg + "\n")


def watch_cmd(r: Path, rundir: Path) -> str:
    return (f"python3 -c \"import sys;sys.path.insert(0,'{r}');"
            f"from redcat.watch import run;run('{rundir}')\"")


def revive_watchers(r: Path, rundir: Path, base: str, deaths: int) -> int:
    """Put the watchers back. Same argument as the critic, one layer down.

    The flag watcher submits proof, the health watcher notices the box went away,
    and the status watcher writes status.md -- the file an operator reads and the
    board's own freshness check. One run lost all three and nothing said so: the
    only symptom was a status.md that stopped at minute two while the run went on
    for an hour, and the launcher revived the critic and not these.
    """
    if tmux_alive(f"{base}_watch"):
        return deaths
    deaths += 1
    _say(f"[redcat] the watchers are NOT running (death {deaths}) — restarting. "
         f"While they are down no flag is submitted and status.md is stale.")
    sidecar(f"{base}_watch", watch_cmd(r, rundir), rundir)
    return deaths


def revive_critic(r: Path, rundir: Path, cfg: dict, base: str, deaths: int) -> int:
    """Put the critic back, and keep saying so if it will not stay.

    It stops itself after critic.MAX_CONSECUTIVE_FAILURES failed model calls, which is
    right -- a critic that cannot reach a model is not a critic -- but it then wrote
    ONE note event and the launcher never looked. One engagement lost its reviewer
    four minutes in and ran for hours with no debate and no surrender audit, while a
    wrong "RULED OUT" stood unchallenged in its world model the whole time. An
    unattended run cannot afford a silent reviewer, so this reports on every attempt
    rather than once.
    """
    if not cfg["critic"]["enabled"] or tmux_alive(f"{base}_critic"):
        return deaths
    deaths += 1
    _say(f"[redcat] the critic is NOT running (death {deaths}) — restarting it. "
         f"While it is down there is no debate and no surrender audit.")
    sidecar(f"{base}_critic", f"bash '{r}/core/critic.sh' '{rundir}'", rundir)
    return deaths
