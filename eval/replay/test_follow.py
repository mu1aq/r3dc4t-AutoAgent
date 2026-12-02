#!/usr/bin/env python3
"""`attach --follow` must be readable AND must not go quiet on a crash.

Two failure modes were observed watching a live run through the raw log: pass every
conclusive_success and 68 ran-clean tool calls drown the stream (an automated monitor
is stopped for volume); filter to the success marker alone and a refutation, an error
or a guard verdict produces nothing -- silence then looks exactly like progress.
"""
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import stream, tui  # noqa: E402

PASS = FAIL = 0


def chk(label, got, want):
    global PASS, FAIL
    if got == want:
        PASS += 1
    else:
        FAIL += 1
        print(f"  FAIL {label}: want {want!r}, got {got!r}")


post = {"kind": "tool.post", "tool": "Bash", "ts": "T"}

# the noise: a call that merely ran
chk("ran-clean dropped", stream.follow_keep({**post, "cls": "conclusive_success", "reason": "ran-clean"}), False)
chk("inconclusive dropped", stream.follow_keep({**post, "cls": "inconclusive", "reason": "transport"}), False)
chk("noise dropped", stream.follow_keep({**post, "cls": "noise", "reason": "empty"}), False)

# tool.pre is one line per call with nothing proven yet -- the same drown, by another route
chk("tool.pre dropped", stream.follow_keep({"kind": "tool.pre", "tool": "Bash", "ts": "T"}), False)

# the signal: a real result either way
chk("real win kept", stream.follow_keep({**post, "cls": "conclusive_success", "reason": "creds-valid"}), True)
chk("failure kept", stream.follow_keep({**post, "cls": "conclusive_failure", "reason": "auth-rejected"}), True)
chk("refuted kept", stream.follow_keep({**post, "cls": "refuted", "reason": "no-such-service"}), True)
chk("error kept", stream.follow_keep({**post, "cls": "error", "reason": "crash"}), True)

# anything that is not a plain tool call: never filtered, including a kind added later
for kind in ("guard.block", "flag.found", "critic.verdict", "attempt.start", "note", "kind_not_yet_written"):
    chk(f"{kind} kept", stream.follow_keep({"kind": kind, "ts": "T"}), True)

# verbose is the default: the whole result, no cap
long = "x" * 9000
chk("verbose keeps full result", len(stream.follow_line({**post, "cls": "error", "result": long})) > 9000, True)
chk("--brief caps", len(stream.follow_line({**post, "cls": "error", "result": long}, cap=160)) < 400, True)

# a line stays one line -- a newline in a result would otherwise split one event into many
line = stream.follow_line({**post, "cls": "conclusive_success", "reason": "creds-valid",
                        "exp": "12", "hyp": "H3", "result": "a\nb"}, cap=160)
chk("single line under --brief", "\n" in line, False)

# a guard verdict's banner arrives in `reason`, not `result` -- --brief must cap it too,
# or the one field that is routinely multi-line escapes the cap entirely
banner = stream.follow_line({"kind": "guard.warn", "ts": "T", "tool": "Bash", "reason": "a\n" + "b" * 900}, cap=160)
chk("brief caps the reason banner", "\n" in banner or len(banner) > 400, False)
chk("verbose keeps the reason banner",
    len(stream.follow_line({"kind": "guard.warn", "ts": "T", "reason": "b" * 900})) > 900, True)
chk("carries exp/hyp", "[exp 12 H3]" in line, True)

# a flag and a finding carry their payload in neither command nor result; an empty
# line for either is the whole feature failing at the only moment it matters
# a result too big to be inline lives in a blob; verbose must resolve it, or the
# evidence behind a classification is exactly the thing you cannot see
class _FakeLog:
    def get_blob(self, sha):
        return b"BLOB BODY " + sha.encode()

chk("blob resolved when verbose",
    "BLOB BODY deadbe" in stream.follow_line({**post, "cls": "conclusive_success", "reason": "creds-valid",
                                           "blob": "deadbe"}, 0, _FakeLog()), True)

class _BadLog:
    def get_blob(self, sha):
        raise OSError("gone")

chk("unreadable blob does not kill the stream",
    "unreadable" in stream.follow_line({**post, "cls": "error", "blob": "deadbe"}, 0, _BadLog()), True)

chk("flag value shown", "deadbeef" in stream.follow_line({"kind": "flag", "ts": "T", "value": "deadbeef"}), True)
chk("critic text shown", "401" in stream.follow_line({"kind": "verdict.critic", "ts": "T", "text": "API Error: 401"}), True)
chk("finding shown", "F1a" in stream.follow_line({"kind": "finding", "ts": "T", "finding": "{'id': 'F1a'}"}), True)

# and the tail itself: an event appended after follow() starts is emitted
with tempfile.TemporaryDirectory() as d:
    rundir = Path(d)
    (rundir / "logs").mkdir()
    log = rundir / "logs" / "events.jsonl"
    log.write_text('{"kind":"note","ts":"T0","text":"backlog"}\n')
    import io
    import threading
    buf = io.StringIO()
    stop = []

    def run():
        sys.stdout = buf
        try:
            stream.follow(rundir, poll=0.05)
        except BaseException:
            pass

    th = threading.Thread(target=run, daemon=True)
    real = sys.stdout
    th.start()
    time.sleep(0.3)
    with open(log, "a") as fh:
        fh.write('{"kind":"tool.post","cls":"conclusive_success","reason":"ran-clean","ts":"T1"}\n')
        fh.write('{"kind":"flag.found","ts":"T2","text":"user"}\n')
    time.sleep(0.4)
    sys.stdout = real
    out = buf.getvalue()
    chk("backlog shown", "backlog" in out, True)
    chk("appended event emitted", "T2" in out, True)
    chk("appended noise not emitted", "T1" in out, False)

# the board's own row: a call with no command, and the one distinction that matters
chk("WIN and FAIL are not the same tag",
    tui.CLS_TAG["conclusive_success"].strip() == tui.CLS_TAG["conclusive_failure"].strip(), False)
chk("every cls has a tag", sorted(tui.CLS_TAG) == sorted(tui.CLS_COLOR), True)
row = tui.event_row({"seq": 7, "cls": "conclusive_success", "command": None,
                     "tool": "Edit", "reason": "ran-clean", "bytes": 940}, 100)
chk("a command-less call still identifies itself", "Edit" in row and "940B" in row, True)
chk("win row says WIN", "WIN" in row, True)
chk("fail row says FAIL",
    "FAIL" in tui.event_row({"seq": 8, "cls": "conclusive_failure", "command": "nmap"}, 100), True)

# the stream is the default: a plain `redcat attach` must not land on the board,
# on a TTY or off it, or the thing an operator reaches for first is the wrong one
import inspect  # noqa: E402
chk("attach defaults to auto: the board on a TTY, the stream in a pipe",
    inspect.signature(tui.attach).parameters["mode"].default, "auto")
# the board's centre pane shows the same stream by default; "#712 conc" answers nothing
chk("the board opens on the live run, not the event rows",
    "self.view = \"stream\"" in (ROOT / "redcat/tui.py").read_text(), True)
chk("a stream line is coloured by its mark",
    (tui.stream_attr("\u203c x guard.block y"), tui.stream_attr("\u203c x guard.warn y"),
     tui.stream_attr("\u273b think"), tui.stream_attr("  \u23bf out")), (3, 4, 1, 2))

# A guard verdict is a framed banner that fires on nearly every call. Printing it
# whole buried the transcript it sits next to; the header line is all that changes.
BANNER = ("\u2500" * 72 + "\n"
          "H14 has used 124/36 of its attempt budget (complexity extreme, x2.6).\n"
          "A budget is not a wall you push through: it is the point at which\n"
          "continuing costs more than re-reading the board.\n"
          + "\u2500" * 72)
import json as _json  # noqa: E402
warn = _json.dumps({"kind": "guard.warn", "ts": "T", "tool": "Bash", "reason": BANNER})
got = stream._ev_line(warn, 0, None)
chk("a verdict is one line", "\n" in got, False)
chk("the rule is dropped", "\u2500" in got, False)
chk("what changed is kept", "124/36" in got, True)
chk("who it hit is kept", "guard.warn" in got and "Bash" in got, True)
chk("no colour in a pipe", "\x1b[" in got, False)
chk("colour on a terminal",
    "\x1b[" in stream._ev_line(warn, 0, None, colour=True), True)
blk = _json.dumps({"kind": "guard.block", "ts": "T", "tool": "Bash",
                   "reason": "OUT OF SCOPE (not in the allow list): api.github.com"})
chk("a block keeps its reason", "api.github.com" in stream._ev_line(blk, 0, None), True)
chk("a block and a warn are not the same colour",
    stream._ev_line(blk, 0, None, colour=True)[:11]
    == stream._ev_line(warn, 0, None, colour=True)[:11], False)
# a tool.post is the transcript's job; printing it here doubles every call
chk("tool events are left to the transcript",
    stream._ev_line(_json.dumps({"kind": "tool.post", "cls": "error"}), 0, None), "")

print(f"follow: {PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
