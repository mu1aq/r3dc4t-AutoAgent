"""The three verdicts, the tools a brake may never block, and the banner.

A leaf module so the two brakes -- authority (decide.py, fails CLOSED) and pacing
(pacing.py, fails OPEN) -- can share a vocabulary without importing each other.
"""
from __future__ import annotations

ALLOW, WARN, BLOCK = "allow", "warn", "block"

# Tools that can only read, think or write MEMORY. No brake may block these: every
# block in this system is cleared by doing the thing it asks for, and every one of
# those things is a read or a file write. Blocking them turns a nudge into a trap.
DEBATE_SAFE = {"Read", "Glob", "Grep", "WebSearch", "TodoWrite", "Write", "Edit",
               "NotebookEdit"}


import re as _re

# The board moved from a file the model edits to a COMMAND it runs, and the
# exemption did not follow: the hard stop blocked `redcat hypothesis --refute`,
# which is the one action that clears it. Observed as a live deadlock the first
# time the stop fired. Every brake that tells the agent to close a hypothesis must
# let it close one.
_BOARD = _re.compile(r"(^|[;&|]|\s)redcat\s+hypothesis\b")
# A memory write done through the shell. The tool-name exemption covers Write and
# Edit, but the agent's habitual idiom is a heredoc, and MEMORY STALL blocked
# `cat >> journal.md` -- the exact action its own message demands. Twice, on two
# different runs. A brake that refuses the thing it is asking for is a trap, and
# the fix has to be on the ACTION, not on which tool performed it.
_MEMORY = _re.compile(
    r"(>>?|tee\s+(-a\s+)?)\s*\S*\b(journal|worldmodel|hypotheses|recall)\.md\b")


def clears_a_brake(tool: str, cmd: str) -> bool:
    """Is this the action a brake is ASKING for? Those are never blocked."""
    if tool in DEBATE_SAFE:
        return True
    if not cmd:
        return False
    return bool(_BOARD.search(cmd)) or bool(_MEMORY.search(cmd))


def _msg(*lines: str) -> str:
    bar = "\u2500" * 72
    return "\n".join([bar, *lines, bar])


def effective_guard(cfg: dict, st: dict) -> str:
    """The operator's floor, or the critic's live level, whichever is stricter."""
    rank = {"off": 0, "warn": 1, "block": 2}
    floor = cfg.get("guard", {}).get("mode", "off")
    live = str(st.get("guard_live") or "off")
    return floor if rank.get(floor, 0) >= rank.get(live, 0) else live


def fingerprint(tool: str, cmd: str) -> str:
    """Literal-repeat shape. Semantic sameness is the critic's job, not a regex's."""
    import hashlib
    import re
    body = re.sub(r"\s+", " ", cmd or "").strip()
    body = re.sub(r"\b(?:\d{1,3}\.){3}\d{1,3}\b", "IP", body)
    body = re.sub(r"[0-9a-f]{8,}", "HEX", body, flags=re.I)[:200]
    return hashlib.sha256(f"{tool}|{body}".encode()).hexdigest()[:16]
