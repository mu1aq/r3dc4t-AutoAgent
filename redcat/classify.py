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
        return ("conclusive_failure", f"exit={exit_code}")
    return ("conclusive_success", "ran-clean")


def is_conclusive(cls: str) -> bool:
    return cls in ("conclusive_success", "conclusive_failure")
