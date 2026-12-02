"""ONE coordination object, one writer at a time.

redcat4 coordinated nine brakes through fourteen dotfiles (.stop, .debate_turn,
.debate_owner, .auditor_nudge, .cmd_results, .burst, guard.mode, ...) cleared by
a hand-written rm list in the launcher. Every line of that list documented a
production bug — a stale .stop silently killed every watcher at t=0 on resume.
One file, one reset function, one place to look.
"""
from __future__ import annotations

import copy
import fcntl
import json
from contextlib import contextmanager
from pathlib import Path

FRESH = {
    "schema": 1,
    "experiments": 0,
    "halted": False,
    "guard_live": "off",
    "per_hypothesis": {},
    # The board. Owned by the harness and written only through
    # `redcat hypothesis`; hypotheses.md is its projection. It used to be the other
    # way round, and the model's own spend figure drifted 30x from the enforced one.
    "hypotheses": {},
    "hypotheses_live": [],
    "surfaces": {},
    "progress": {"last_fp": "", "last_experiment": 0},
    "repeat": {},
    "burst": {},
    "critic": {"tick": 0, "last_verdict": "", "consecutive_stuck": 0, "surrenders": 0},
    "debate": {"open": False, "turn": "", "owner": "", "round": 0,
               "signal": "", "last_close_experiment": -10 ** 6},
    "parked": {},
    "complexity": {},
    "journal_fp": "",
    "journal_stall": 0,
    "frozen": {},
    "conclusive": {"success": 0, "failure": 0, "inconclusive": 0},
}
# keys that must NOT survive a relaunch (transient coordination, not memory)
TRANSIENT = ("halted", "debate", "repeat", "burst")


def path_for(rundir: Path | str) -> Path:
    return Path(rundir) / "logs/state.json"


@contextmanager
def locked(rundir: Path | str, write: bool = True):
    p = path_for(rundir)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.touch(exist_ok=True)
    with open(p, "r+", encoding="utf-8") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        try:
            raw = fh.read().strip()
            st = json.loads(raw) if raw else copy.deepcopy(FRESH)
            for k, v in FRESH.items():
                st.setdefault(k, copy.deepcopy(v))
            yield st
            if write:
                fh.seek(0)
                fh.truncate()
                json.dump(st, fh, indent=1, sort_keys=True)
        finally:
            fcntl.flock(fh, fcntl.LOCK_UN)


def read(rundir: Path | str) -> dict:
    with locked(rundir, write=False) as st:
        return dict(st)


def reset_transient(rundir: Path | str) -> dict:
    """Called once per launch, BEFORE any watcher starts. Replaces the rm list."""
    with locked(rundir) as st:
        for k in TRANSIENT:
            st[k] = copy.deepcopy(FRESH[k])
        return dict(st)


def halt(rundir: Path | str, on: bool = True) -> None:
    with locked(rundir) as st:
        st["halted"] = bool(on)
