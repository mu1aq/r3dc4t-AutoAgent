"""`redcat attach` as a stream: the pipe view, and what it chooses to print.

Separate from tui.py because it is not the board. The board is one screen of totals
for a terminal; this is a line-at-a-time feed that works through a pipe, and the two
only share the question they answer.
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

from . import config

# Everything but a plain tool call that merely ran. The board answers "where is it";
# follow answers "what just happened" for an operator (or an agent) with no TTY --
# a monitor over the raw file either drowns in ran-clean or, filtered to the success
# marker alone, stays silent through a crash. Both failure modes were observed.
FOLLOW_NOISE = {"ran-clean"}


def follow_keep(ev: dict) -> bool:
    """Pure so eval/replay can calibrate it; first match wins, as everywhere."""
    if ev.get("kind") == "tool.pre":
        return False           # one per call, and its post carries the same command
    if ev.get("kind") != "tool.post":
        return True            # guard verdicts, flags, critic, attempt boundaries, notes
    cls = ev.get("cls", "")
    if cls in ("conclusive_failure", "refuted", "error"):
        return True
    if cls == "conclusive_success":
        return ev.get("reason", "") not in FOLLOW_NOISE
    return False


def follow_line(ev: dict, cap: int = 0, log=None) -> str:
    """cap=0 means verbose: the whole result, newlines kept, blob resolved.

    Truncation is the default that cost the predecessor its observability: a
    classification you cannot see the evidence for is a field you have to trust.
    An operator who wants the short form asks for it with --brief.
    """
    head = " ".join(str(ev.get(f, "")) for f in ("ts", "kind", "tool", "cls") if ev.get(f))
    if ev.get("reason"):            # a guard verdict is a multi-line banner; it is the reason
        r = str(ev["reason"])
        head += " " + (r.replace("\n", " ")[:cap] if cap else r)
    # a flag's value and a finding's body are the two lines an operator must not miss,
    # and they are not in the same field as a tool result -- so name them all
    parts = [str(ev.get(f, "")) for f in ("actor", "value", "text", "finding", "command", "result")
             if ev.get(f)]
    if ev.get("blob") and not ev.get("result") and log is not None:
        try:
            parts.append(log.get_blob(ev["blob"]).decode("utf-8", "replace"))
        except Exception as e:
            parts.append(f"<blob {ev['blob']} unreadable: {e}>")
    if cap:
        parts = [x.replace("\n", " ")[:cap] for x in parts]
    body = " ".join(parts)
    exp, hyp = ev.get("exp", ""), ev.get("hyp", "")
    tag = f" [exp {exp}{' ' + hyp if hyp else ''}]" if exp or hyp else ""
    return f"{head}{tag}" + (f" :: {body}" if body else "")


def follow(rundir: Path, poll: float = 1.0, backlog: int = 20, cap: int = 0,
           show_thinking: bool = True) -> int:
    """The run as it happens: the model's prose, the call it made, the output it got,
    and the guard's verdict on it -- oldest at the top, newest appended at the bottom.

    Two sources, because neither alone is the run. logs/session_*.log (stream-json,
    written by the launcher) has what the model said and every tool call with its
    result; it has no idea what the guard decided. logs/events.jsonl has the verdicts
    and the classification; the hook never sees the model's prose. Both are tailed and
    printed as they arrive, so the order on screen is the order it happened.
    """
    from . import transcript
    rundir = Path(rundir)
    ev_path = rundir / "logs" / "events.jsonl"
    while not ev_path.is_file():                  # follow may start before the run does
        time.sleep(poll)
    log = None
    if not cap:                                   # verbose needs the blobs
        from . import events as _EV
        log = _EV.Log(rundir, config.load_frozen(rundir))

    recent = [l for l in ev_path.read_text(errors="replace").splitlines() if l.strip()]
    for raw in recent[-backlog * 20:][-backlog:]:
        line = _ev_line(raw, cap, log, sys.stdout.isatty())
        if line:
            print(line, flush=True)
    ev_tail = transcript.Tail(ev_path)

    import threading
    # Both the transcript thread and this loop write to the same stdout; print() is
    # not atomic across a multi-line string, so without this they interleave and a
    # result lands inside a verdict.
    out_lock = threading.Lock()

    def say(line: str) -> None:
        with out_lock:
            print(line, flush=True)

    stop = threading.Event()
    th = threading.Thread(
        target=transcript.follow,
        args=(rundir, poll, backlog, cap, show_thinking),
        # Colour only for a terminal: escape codes in a pipe outlive the session.
        kwargs={"emit": say, "colour": sys.stdout.isatty()},
        daemon=True)
    th.start()
    try:
        while True:
            for raw in ev_tail.lines():
                line = _ev_line(raw, cap, log, sys.stdout.isatty())
                if line:
                    say(line)
            time.sleep(poll)
    except KeyboardInterrupt:
        return 0
    finally:
        stop.set()
        ev_tail.close()


# A guard verdict is a framed multi-line banner, and the same one fires on nearly
# every call -- seven copies of the same 6-line budget notice in 40 seconds buried the
# transcript it was printed next to. The header line carries all of it that changes.
_RULE = "\u2500" * 8


def _ev_headline(ev: dict) -> str:
    """The one line of a verdict that differs between two firings of it."""
    body = [l.strip() for l in str(ev.get("reason", "")).splitlines()
            if l.strip() and _RULE not in l]
    return body[0] if body else ""


def _ev_line(raw: str, cap: int, log, colour: bool = False) -> str:
    """An events.jsonl line as ONE printable line, or "" if it is not worth printing.
    The transcript already carries every tool call, so only the harness's own verdicts
    -- guard, flag, finding, critic -- add anything here."""
    try:
        ev = json.loads(raw)
    except ValueError:
        return ""
    kind = str(ev.get("kind", ""))
    if kind.startswith("tool."):
        return ""                                  # the transcript shows these in full
    if kind.startswith("guard."):
        head = f"\u203c {ev.get('ts', '')} {kind} {ev.get('tool', '')}"
        if colour:
            from . import transcript as _T
            head = _T.paint(head, 203 if kind == "guard.block" else 214)
        tail = _ev_headline(ev)
        return f"{head} {tail}".rstrip()
    return "\u203c " + follow_line(ev, cap, log)
