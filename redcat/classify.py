"""Surface labels + outcome class, decided ONCE at write time.

redcat4 re-derived "did this attempt reach a verdict?" with a different regex in
gaps.sh, analyze_run.sh, report.sh and the auditor prompt. So the doctrine rule
"conclusiveness, not effort, governs a freeze" was unenforceable: nothing agreed
on what conclusive meant. Here the hook classifies once and stores a column;
every consumer reads the field.
"""
from __future__ import annotations

import re
import tomllib
from functools import lru_cache
from pathlib import Path

CLASSES = ("conclusive_success", "conclusive_failure", "inconclusive", "noise")

# The second axis. A class answers two questions at once and they are not the same
# question: did the TARGET answer (reached), and was that answer yes (verdict).
# Collapsing them is how a run that solved nothing reported 282 wins -- every one of
# them `ran-clean`, which means only that a command exited 0.
REACHED = {"conclusive_success": True, "conclusive_failure": True,
           "inconclusive": False, "noise": False}


def reached(cls: str) -> bool:
    """Did the mechanism under test actually answer? Refutation requires this to be
    True with a negative verdict; effort with this False is effort, not evidence."""
    return REACHED.get(cls, False)


@lru_cache(maxsize=4)
def _rules(root: str):
    d = tomllib.load(open(Path(root) / "config/surfaces.toml", "rb"))
    labels = set(d["labels"])
    match = [(re.compile(p, re.I), lab) for p, lab in d["match"].items()
             if lab in labels]
    cls = [(re.compile(c["re"], re.I | re.M), c["class"], c["reason"])
           for c in d["classify"]]
    return labels, match, cls


def surfaces(command: str, root: str, tool: str = "") -> list[str]:
    """Multi-label, closed whitelist. Unmatched -> ['other'] (honest) or ['research']."""
    labels, match, _ = _rules(root)
    if not command:
        t = (tool or "").lower()
        if t in ("websearch", "webfetch"):
            return ["research"]
        if t in ("read", "write", "edit", "glob", "grep"):
            return ["local"]
        return ["other"]
    out: list[str] = []
    for rx, lab in match:
        if rx.search(command) and lab not in out:
            out.append(lab)
    return out or ["other"]


def target_key(command: str, root: str) -> str:
    """host:port / host / '' — the second half of a surface key (surface@target)."""
    from .scope import extract_targets
    t = extract_targets(command)
    return t[0] if t else ""


def outcome(result: str, exit_code: int | None, root: str,
            tool: str = "") -> tuple[str, str]:
    """-> (class, reason). First matching rule wins; order is defined in surfaces.toml."""
    _, _, cls = _rules(root)
    text = result or ""
    if tool in ("Read", "Write", "Edit", "Glob", "Grep", "TodoWrite"):
        return ("noise", "local-io")
    # emptiness is a code test, never a regex: `^\s*$` under re.M matches any blank
    # line and read a perfectly good multi-line scan as "empty".
    if not text.strip():
        return ("inconclusive", "empty")
    for rx, c, reason in cls:
        if rx.search(text[:20000]):
            return (c, reason)
    if exit_code not in (0, None):
        # A non-zero exit is the TOOL failing, not the target answering. Only a rule
        # above can say the mechanism spoke.
        return ("inconclusive", f"exit={exit_code}")
    # Exit 0 with output and no rule match means the command ran. It does NOT mean
    # the target demonstrated anything: on a target whose evidence no rule
    # recognises, this fallback classified a 200-OK page, an sqlmap dump and
    # `sudo -l` all as conclusive_success, so inconclusive_ratio went to ~0 and every
    # tier-1 metric passed trivially. Unrecognised evidence is unmeasured evidence,
    # and saying so is the whole point of the UNMEASURED convention.
    return ("inconclusive", "ran-clean")

