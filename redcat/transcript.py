"""The run as Claude Code renders it: what the model said, what it ran, what came back.

logs/events.jsonl is the classified truth and answers "what has been proven". It
cannot answer "why did it do that" -- the hook fires on tool calls, so the model's
own prose never reaches it. The launcher already writes the full stream-json
transcript to logs/session_*.log; nothing read it. This renders that file.

Oldest first, newest appended at the bottom: a terminal stream, not a repaint, so
scrollback survives and a pipe (redcat attach --follow | grep) still works.
"""
from __future__ import annotations

import json
import time
from pathlib import Path

# What Claude Code shows for each piece. Kept here so one edit changes every view.
MARK_TEXT = "●"
MARK_SUB = "  ⎿"
MARK_THINK = "✻"
# Inputs worth showing whole: these ARE the action. Everything else is summarised,
# because a Write's `content` is the file and would bury the stream.
FULL_INPUT = {"Bash": ("command",), "Task": ("prompt",), "Agent": ("prompt",),
              "WebFetch": ("url", "prompt"), "WebSearch": ("query",),
              "Grep": ("pattern", "path"), "Glob": ("pattern",), "Read": ("file_path",)}

# What KIND of work a call is, so a run can be read by shape rather than by tool name.
# Unlisted tools fall to "other" and are still shown -- a new tool must not go invisible.
CATEGORY = {
    "Bash": "exec", "BashOutput": "exec", "KillShell": "exec",
    "Read": "read", "Glob": "read", "Grep": "read", "NotebookRead": "read",
    "Write": "write", "Edit": "write", "NotebookEdit": "write",
    "WebSearch": "web", "WebFetch": "web",
    "Task": "agent", "Agent": "agent",
    "TodoWrite": "plan", "Skill": "plan",
}
CAT_OTHER = "other"

# 256-colour SGR. Applied only to a terminal: a pipe gets clean text, because escape
# codes in a log or a grep are noise that outlives the session that produced them.
_C = {"exec": 203, "read": 109, "write": 215, "web": 141, "agent": 212,
      "plan": 108, CAT_OTHER: 245}
_AGENT_COLORS = (212, 150, 180, 117, 221, 209, 159, 174)
RESET = "\x1b[0m"


def paint(text: str, colour: int | None) -> str:
    return text if colour is None else f"\x1b[38;5;{colour}m{text}{RESET}"


def category(tool: str) -> str:
    return CATEGORY.get(tool, CAT_OTHER)


def agent_colour(name: str) -> int:
    """Stable per name, so the same sub-agent keeps its colour across a whole run."""
    if name == "main":
        return 252
    return _AGENT_COLORS[sum(name.encode()) % len(_AGENT_COLORS)]


def _clip(s: str, n: int) -> str:
    s = str(s)
    return s if n <= 0 or len(s) <= n else s[:n] + f" …(+{len(s) - n}B)"


def _tool_args(name: str, inp: dict, cap: int) -> str:
    if name in FULL_INPUT:
        vals = [str(inp.get(k, "")) for k in FULL_INPUT[name] if inp.get(k)]
        return _clip(" ".join(vals), cap)
    # an unknown tool still has to be identifiable, so show its keys and their sizes
    return ", ".join(f"{k}={_clip(v, 60)}" for k, v in list(inp.items())[:4])


def _result_text(block: dict) -> str:
    c = block.get("content")
    if isinstance(c, str):
        return c
    if isinstance(c, list):      # content blocks; only the text ones carry output
        return "\n".join(b.get("text", "") for b in c
                         if isinstance(b, dict) and b.get("type") == "text")
    return "" if c is None else str(c)


def who(rec: dict, agents: dict | None) -> str:
    """Which agent produced this record. A sub-agent's own records carry the
    parent_tool_use_id of the Task call that started it, and that call declared its
    subagent_type -- so the mapping only exists if the Task block was seen first,
    which it always is in a file read in order."""
    pid = rec.get("parent_tool_use_id")
    if not pid:
        return "main"
    return (agents or {}).get(pid, "sub")


def render(rec: dict, cap: int = 0, show_thinking: bool = True,
           agents: dict | None = None, colour: bool = False) -> list[str]:
    """One stream-json record -> the lines to print. cap=0 keeps everything.

    `agents` is read AND written: a Task/Agent call registers its id here so the
    records that follow can be attributed to it. Pass the same dict every call.
    """
    t = rec.get("type")
    ts = (rec.get("timestamp") or "")[11:19]
    actor = who(rec, agents)
    tag = paint(f"[{actor}]", agent_colour(actor) if colour else None)
    out: list[str] = []
    if t == "assistant":
        for b in (rec.get("message") or {}).get("content") or []:
            if not isinstance(b, dict):
                continue
            k = b.get("type")
            if k == "text" and b.get("text", "").strip():
                out.append(f"{MARK_TEXT} {ts} {tag} {_clip(b['text'].rstrip(), cap)}")
            elif k == "thinking" and show_thinking and b.get("thinking", "").strip():
                out.append(f"{MARK_THINK} {ts} {tag} {_clip(b['thinking'].rstrip(), cap)}")
            elif k == "tool_use":
                name = b.get("name", "?")
                inp = b.get("input") or {}
                if agents is not None and name in ("Task", "Agent"):
                    agents[b.get("id")] = str(inp.get("subagent_type")
                                              or inp.get("description") or "sub")
                cat = category(name)
                ct = paint(f"{cat:<5}", _C.get(cat) if colour else None)
                out.append(f"{MARK_TEXT} {ts} {tag} {ct} {name}({_tool_args(name, inp, cap)})")
    elif t == "user":
        for b in (rec.get("message") or {}).get("content") or []:
            if isinstance(b, dict) and b.get("type") == "tool_result":
                body = _result_text(b).rstrip()
                flag = paint(" ERROR", 203 if colour else None) if b.get("is_error") else ""
                out.append(f"{MARK_SUB}{flag} {_clip(body, cap) if body else '(no output)'}")
    elif t == "system" and rec.get("subtype") == "init":
        out.append(f"{MARK_TEXT} {ts} {tag} session {rec.get('session_id', '?')[:8]} "
                   f"model={rec.get('model', '?')} cwd={rec.get('cwd', '?')}")
    elif t == "result":
        out.append(f"{MARK_TEXT} {ts} {tag} ATTEMPT ENDED: {rec.get('subtype', '?')} "
                   f"turns={rec.get('num_turns', '?')}")
    return out


def newest_log(rundir: Path) -> Path | None:
    """The attempt being written now. The launcher opens a new session_*.log per
    attempt, so a follow that pinned the first one would go silent on a relaunch."""
    logs = sorted((Path(rundir) / "logs").glob("session_*.log"))
    return logs[-1] if logs else None


class Tail:
    """Line tail that survives truncation and a switch to a newer file."""

    def __init__(self, path: Path, from_start: bool = False):
        self.path = Path(path)
        self.fh = open(self.path, errors="replace")
        if not from_start:
            self.fh.seek(0, 2)

    def lines(self) -> list[str]:
        out = []
        while True:
            line = self.fh.readline()
            if not line:
                break
            if not line.endswith("\n"):              # partial write; re-read next pass
                self.fh.seek(self.fh.tell() - len(line))
                break
            out.append(line)
        try:
            if self.path.stat().st_size < self.fh.tell():
                self.fh.close()
                self.fh = open(self.path, errors="replace")
        except OSError:
            pass
        return out

    def close(self) -> None:
        try:
            self.fh.close()
        except Exception:
            pass


def follow(rundir: Path, poll: float = 1.0, backlog: int = 40, cap: int = 0,
           show_thinking: bool = True, emit=print, colour: bool = False) -> None:
    """Stream the live attempt's transcript. Blocks; returns only on interruption."""
    rundir = Path(rundir)
    path = newest_log(rundir)
    while path is None:
        time.sleep(poll)
        path = newest_log(rundir)
    tail = Tail(path, from_start=True)
    agents: dict = {}
    first = True
    try:
        while True:
            raw = tail.lines()
            # On the first pass every record is PARSED but only the last `backlog` are
            # printed: the Task calls that name the sub-agents are usually far above the
            # window, and skipping them would label all their work "sub".
            cutoff = len(raw) - backlog if first else 0
            first = False
            for i, line in enumerate(raw):
                line = line.strip()
                if not line.startswith("{"):
                    continue
                try:
                    rec = json.loads(line)
                except ValueError:
                    continue
                lines = render(rec, cap, show_thinking, agents, colour)
                if i >= cutoff:
                    for out in lines:
                        emit(out)
            newer = newest_log(rundir)
            if newer and newer != path:              # the launcher started a new attempt
                tail.close()
                path, tail, agents = newer, Tail(newer, from_start=True), {}
                emit(f"{MARK_TEXT} --- new attempt: {newer.name} ---")
                continue
            time.sleep(poll)
    except KeyboardInterrupt:
        pass
    finally:
        tail.close()
