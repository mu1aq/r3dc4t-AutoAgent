"""One screen, curses, stdlib only.

redcat4's observability was four terminals: watch.sh tailing full tool output into
the scrollback (200 lines PER CALL by default), agents.sh base64-ing blocks through
a sort pipeline to merge three log sources, a status.md rewritten every 600s, and
tmux. Nothing answered "where is it, what has it proven, what is it stuck on, how
much budget is left" on one screen.

curses rather than textual/rich on purpose: stdlib means a handoff cannot be
missing a dependency. Reads logs/index.db + logs/state.json only — never the raw
blobs, until you press `e`.
"""
from __future__ import annotations

import curses
import json
import sys
import time
from collections import deque
from pathlib import Path

from . import config, index, objective, state

CLS_COLOR = {"conclusive_success": 2, "conclusive_failure": 3,
             "inconclusive": 4, "noise": 5}
# cls[:4] rendered conclusive_success and conclusive_failure both as "conc" -- the one
# distinction the board exists to make, lost to a slice.
CLS_TAG = {"conclusive_success": "WIN ", "conclusive_failure": "FAIL",
           "inconclusive": "inco", "noise": "nois"}
REFRESH = 2.0


def _put(scr, y: int, x: int, text: str, attr: int = 0, width: int | None = None) -> None:
    """Every write goes through here. Writing the bottom-right cell makes curses
    return ERR (the cursor cannot advance past it), which crashes the whole TUI on
    a resize or a full-width footer — so clamp and swallow."""
    h, w = scr.getmaxyx()
    if not (0 <= y < h) or x >= w:
        return
    avail = (width if width is not None else w - x)
    avail = min(avail, w - x)
    if y == h - 1:
        avail -= 1          # never touch the last cell of the last line
    if avail <= 0:
        return
    try:
        scr.addnstr(y, x, text[:avail].ljust(avail), avail, attr)
    except Exception:
        pass


def _target(rundir: Path) -> dict:
    from . import engagement as E
    return E.target_env(rundir)   # engagement writes target.env, so it parses it


class Model:
    def __init__(self, rundir: Path):
        self.rundir = rundir
        self.cfg = config.load_frozen(rundir)
        self.t0 = time.time()
        self.filter = ""
        self.sel = 0
        self.rows: list[dict] = []
        self.msg = ""
        # The centre pane defaults to the same stream `redcat attach` prints, because
        # "#712 conc" answers nothing an operator asks mid-run. The classified event
        # rows stay one keypress away, since `e` and `f` only work on those.
        self.view = "stream"
        self.stream: deque = deque(maxlen=4000)
        self.toff = 0                       # lines scrolled back from the newest
        self._feed()

    def _feed(self) -> None:
        """Both sources into one ring buffer, on background threads. The board itself
        must never block on a file read: a missed keypress is a halt that did not
        happen."""
        from . import transcript
        from . import stream as stream_mod
        import threading
        threading.Thread(target=transcript.follow, daemon=True,
                         args=(self.rundir, 1.0, 60, 0, True),
                         kwargs={"emit": self.stream.append}).start()

        def events() -> None:
            ev = self.rundir / self.cfg["logging"]["events"]
            while not ev.is_file():
                time.sleep(1.0)
            tail = transcript.Tail(ev)
            while True:
                for raw in tail.lines():
                    line = stream_mod._ev_line(raw, 0, None)
                    if line:
                        self.stream.append(line)
                time.sleep(1.0)

        threading.Thread(target=events, daemon=True).start()

    def refresh(self) -> None:
        self.st = state.read(self.rundir)
        self.obj = objective.status(self.rundir, self.cfg)
        self.tenv = _target(self.rundir)
        self.surfaces, self.findings, self.metrics = [], [], {}
        db = self.rundir / self.cfg["logging"]["index"]
        if not db.exists():
            self.rows = []
            return
        try:
            c = index.connect(db)
            self.surfaces = [dict(r) for r in index.surface_coverage(c)]
            self.findings = [dict(r) for r in c.execute(
                "SELECT id,severity,title,target FROM findings ORDER BY severity")]
            self.metrics = index.metrics(c)
            q = ("SELECT seq,ts,cls,reason,command,target,tool,bytes FROM events "
                 "WHERE kind='tool.post'")
            args: tuple = ()
            if self.filter:
                q += (" AND seq IN (SELECT seq FROM event_surfaces WHERE surface=?)")
                args = (self.filter,)
            q += " ORDER BY seq DESC LIMIT 400"
            self.rows = [dict(r) for r in c.execute(q, args)]
            c.close()
        except Exception as e:
            self.msg = f"index: {type(e).__name__}"

    def blob_for(self, seq: int) -> str:
        from . import events as EV
        log = EV.Log(self.rundir, self.cfg)
        for ev in log.read():
            if ev.get("seq") == seq:
                if ev.get("blob"):
                    return log.get_blob(ev["blob"]).decode("utf-8", "replace")
                return str(ev.get("result") or "(no stored output)")
        return "(event not found)"


# Which colour pair a stream line gets, by its leading mark. curses cannot render
# the SGR codes the pipe view uses, so the pane colours by prefix instead.
def stream_attr(line: str) -> int:
    if line.startswith("\u203c"):
        return 3 if "guard.block" in line[:40] else 4
    if line.startswith("\u273b"):
        return 1
    if line.lstrip().startswith("\u23bf"):
        return 2
    return 5


def draw_stream(scr, m, y0: int, x0: int, cw: int, rows: int) -> None:
    """The live run in the centre pane: oldest at the top, newest at the bottom.
    An ANSI escape would print as garbage through curses, so the feed is colourless
    and the colour is chosen here, per line, from the mark it starts with."""
    lines: list[str] = []
    for raw in list(m.stream):
        for part in str(raw).splitlines() or [""]:
            lines.append(part)
    end = len(lines) - m.toff
    window = lines[max(0, end - rows):max(0, end)]
    for i, line in enumerate(window):
        if y0 + i >= y0 + rows:
            break
        _put(scr, y0 + i, x0, " " + line[:cw - 1],
             curses.color_pair(stream_attr(line)), width=cw)


def event_row(r: dict, cw: int) -> str:
    """One board line. Read/Write/Edit/Agent carry no command, so the row used to be
    blank; and cls[:4] rendered conclusive_success and conclusive_failure both as
    "conc", losing the one distinction the board exists to make."""
    tag = CLS_TAG.get(r["cls"], (r["cls"] or "?")[:4])
    what = r["command"] or f"({r.get('tool') or 'tool'}) {r.get('reason') or ''} {r.get('bytes') or 0}B"
    return f" #{r['seq']:<5} {tag:4} {str(what)[:max(1, cw - 14)]}"


def _draw_centre(scr, m, x0: int, cw: int, body_h: int, h: int) -> None:
    """The centre pane, in whichever of its two views is selected."""
    if m.view == "stream":
        back = f" (back {m.toff})" if m.toff else ""
        _put(scr, 3, x0, f" live run — newest last{back}   [t] classified events",
             curses.A_UNDERLINE, width=cw)
        draw_stream(scr, m, 4, x0, cw, max(1, min(body_h, h - 6)))
        return
    label = f" events{f' [{m.filter}]' if m.filter else ''} — newest first   [t] live run"
    _put(scr, 3, x0, label, curses.A_UNDERLINE, width=cw)
    for i, r in enumerate(m.rows[:body_h]):
        yy = 4 + i
        if yy >= h - 2:
            break
        cp = curses.color_pair(CLS_COLOR.get(r["cls"], 5))
        attr = cp | (curses.A_REVERSE if i == m.sel else 0)
        _put(scr, yy, x0, event_row(r, cw), attr, width=cw)


def _draw(scr, m: Model) -> None:
    scr.erase()
    h, w = scr.getmaxyx()
    st, obj = m.st, m.obj
    el = int(time.time() - m.t0)
    guard = f"{m.cfg['guard']['mode']}/{st.get('guard_live','off')}"
    hp = m.rundir / "target_health.md"
    health = "?"
    if hp.is_file():
        for line in hp.read_text().splitlines():
            if line.startswith("state:"):
                health = line.split(":", 1)[1].strip()
    head = (f" {m.tenv.get('target_name','?')} ({m.tenv.get('target_ip','?')})  "
            f"obj:{obj['kind']}={'MET' if obj['done'] else 'open'}  "
            f"budget {st['experiments']}/{m.cfg['budget']['ceiling']}  "
            f"guard {guard}  host {health}  {el//60}m{el%60:02d}s ")
    _put(scr, 0, 0, head.ljust(w), curses.color_pair(1) | curses.A_BOLD)
    c = st.get("conclusive", {})
    tot = sum(c.values()) or 1
    sub = (f" win {c.get('success',0)}  refuted {c.get('failure',0)}  "
           f"inconclusive {c.get('inconclusive',0)} ({c.get('inconclusive',0)*100//tot}%)  "
           f"findings {len(m.findings)}  first-conclusive @{m.metrics.get('time_to_first_conclusive')}")
    _put(scr, 1, 0, sub.ljust(w), curses.A_DIM)
    if st.get("halted"):
        _put(scr, 2, 0, " HALTED BY OPERATOR — every tool call is blocked ".center(w),
                    w, curses.color_pair(3) | curses.A_BOLD | curses.A_REVERSE)
    elif st.get("debate", {}).get("open"):
        d = st["debate"]
        _put(scr, 2, 0, (f" DEBATE round {d['round']} turn={d['turn']} "
                           f"signal={d['signal']} — target actions blocked ").center(w),
                    w, curses.color_pair(4) | curses.A_BOLD)
    else:
        _put(scr, 2, 0, "".ljust(w))

    side = max(26, w // 4)
    body_h = h - 6
    # ── left: surfaces ──
    y = 4
    _put(scr, 3, 0, " surfaces  calls/win/incon", curses.A_UNDERLINE, width=side)
    for r in m.surfaces[:body_h // 2]:
        bad = (r["calls"] or 0) >= 8 and not (r["wins"] or 0)
        attr = curses.color_pair(3) if bad else 0
        _put(scr, y, 0, f" {r['surface'][:12]:12} {r['calls']:4}/{r['wins'] or 0:3}/"
             f"{r['inconclusive'] or 0:3}", attr, width=side)
        y += 1
        if y >= 3 + body_h // 2:
            break
    y += 1
    _put(scr, y, 0, " findings", curses.A_UNDERLINE, width=side)
    y += 1
    for f in m.findings[:6]:
        _put(scr, y, 0, f" [{f['severity'][:4]}] {(f['title'] or f['id'])[:side-9]}",
             curses.color_pair(2), width=side)
        y += 1
    # ── center: event stream ──
    x0 = side + 1
    cw = w - x0
    _draw_centre(scr, m, x0, cw, body_h, h)
    # ── footer ──
    crit = m.rundir / "critic.md"
    cst = (m.st.get("critic") or {})
    if cst.get("unreviewed_since"):
        _put(scr, h - 2, 0,
             f" critic STOPPED {cst['unreviewed_since']} — run is UNREVIEWED: "
             f"{str(cst.get('unreviewed_reason', ''))[:w - 60]}".ljust(w),
             curses.color_pair(3))
        _put(scr, h - 1, 0, (m.msg or " q quit  t view  j/k scroll  e output  "
                             "f filter surface  F clear  p halt/resume  r reindex  "
                             "g gaps  n note ").ljust(w), curses.color_pair(1))
        return
    note = ""
    if crit.is_file():
        first = [l for l in crit.read_text().splitlines()[1:] if l.strip()]
        note = first[0][:w - 10] if first else ""
    _put(scr, h - 2, 0, f" critic: {note}".ljust(w), curses.A_DIM)
    keys = (" q quit  t view  j/k scroll  e output  f filter surface  F clear  "
            "p halt/resume  r reindex  g gaps  n note ")
    _put(scr, h - 1, 0, (m.msg or keys).ljust(w), curses.color_pair(1))
    scr.refresh()


def _pager(scr, text: str, title: str) -> None:
    h, w = scr.getmaxyx()
    lines = text.splitlines() or ["(empty)"]
    top = 0
    while True:
        scr.erase()
        _put(scr, 0, 0, f" {title} — j/k scroll, q back ".ljust(w),
                    curses.color_pair(1) | curses.A_BOLD)
        for i, l in enumerate(lines[top:top + h - 2]):
            _put(scr, 1 + i, 0, l[:w])
        scr.refresh()
        k = scr.getch()
        if k in (ord("q"), 27):
            return
        if k in (ord("j"), curses.KEY_DOWN):
            top = min(top + 1, max(0, len(lines) - 1))
        if k in (ord("k"), curses.KEY_UP):
            top = max(0, top - 1)
        if k == ord(" "):
            top = min(top + h - 3, max(0, len(lines) - 1))


def _prompt(scr, label: str) -> str:
    """Read a line, with ESC to cancel. getstr() alone has no way out: once `n` was
    pressed the operator had to commit a note or kill the board."""
    h, w = scr.getmaxyx()
    _put(scr, h - 1, 0, (label + " (ESC cancels) ").ljust(w), curses.color_pair(1))
    x0 = len(label) + 16
    buf: list[str] = []
    scr.move(h - 1, x0)
    curses.curs_set(1)
    try:
        while True:
            k = scr.getch()
            if k == 27:                      # ESC
                return ""
            if k in (10, 13, curses.KEY_ENTER):
                break
            if k in (curses.KEY_BACKSPACE, 127, 8):
                if buf:
                    buf.pop()
            elif 32 <= k < 127 and len(buf) < 200:
                buf.append(chr(k))
            else:
                continue
            _put(scr, h - 1, x0, "".join(buf).ljust(w - x0 - 1), curses.color_pair(1))
            scr.move(h - 1, min(x0 + len(buf), w - 1))
    except Exception:
        return ""
    finally:
        try:
            curses.curs_set(0)
        except Exception:
            pass
    return "".join(buf).strip()


def _navigate(m, k: int) -> None:
    """`t` swaps the centre pane; j/k then mean scroll or select, by which pane it is."""
    if k == ord("t"):
        m.view = "events" if m.view == "stream" else "stream"
        m.toff = 0
        m.msg = (" classified events — j/k select, e for the full output "
                 if m.view == "events" else " live run — j/k scrolls back ")
        return
    down = k in (ord("j"), curses.KEY_DOWN)
    if m.view == "stream":
        # j walks toward the newest line, k back into history
        m.toff = max(0, m.toff - 1) if down else min(m.toff + 1, max(0, len(m.stream) - 1))
    elif down:
        m.sel = min(m.sel + 1, max(0, len(m.rows) - 1))
    else:
        m.sel = max(0, m.sel - 1)


def _run(scr, rundir: Path) -> None:
    curses.use_default_colors()
    for i, fg in ((1, curses.COLOR_CYAN), (2, curses.COLOR_GREEN),
                  (3, curses.COLOR_RED), (4, curses.COLOR_YELLOW),
                  (5, curses.COLOR_WHITE)):
        try:
            curses.init_pair(i, fg, -1)
        except Exception:
            pass
    scr.nodelay(True)
    m = Model(rundir)
    last = 0.0
    while True:
        if time.time() - last > REFRESH:
            m.refresh()
            last = time.time()
        _draw(scr, m)
        k = scr.getch()
        if k == -1:
            time.sleep(0.08)
            continue
        m.msg = ""
        if k in (ord("q"), 27):
            return
        elif k in (ord("t"), ord("j"), ord("k"), curses.KEY_DOWN, curses.KEY_UP):
            _navigate(m, k)
        elif k == ord("e") and m.view == "stream":
            m.msg = " `e` reads a classified event — press t first "
        elif k == ord("e") and m.rows:
            seq = m.rows[min(m.sel, len(m.rows) - 1)]["seq"]
            scr.nodelay(False)
            _pager(scr, m.blob_for(seq), f"event #{seq}")
            scr.nodelay(True)
        elif k == ord("f"):
            scr.nodelay(False)
            m.filter = _prompt(scr, "surface:")
            scr.nodelay(True)
            m.sel = 0
            last = 0
        elif k == ord("F"):
            m.filter = ""
            last = 0
        elif k == ord("p"):
            on = not m.st.get("halted")
            state.halt(rundir, on)
            m.msg = " HALTED — the solver is blocked " if on else " resumed "
            last = 0
        elif k == ord("r"):
            n = index.reindex(rundir, m.cfg)
            m.msg = f" reindexed {n} events "
            last = 0
        elif k == ord("g"):
            scr.nodelay(False)
            try:
                cfg2 = config.load_frozen(rundir)
                conn = index.connect(rundir / cfg2["logging"]["index"])
                labels = config.load_toml(
                    Path(cfg2["_resolved"]["root"]) / "config/surfaces.toml")["labels"]
                out = index.gaps_text(conn, labels)
                conn.close()
            except Exception as e:
                out = f"gaps unavailable: {type(e).__name__}: {e}"
            _pager(scr, out, "gaps")
            scr.nodelay(True)
        elif k == ord("n"):
            scr.nodelay(False)
            txt = _prompt(scr, "operator note:")
            scr.nodelay(True)
            if txt:
                from . import events as EV
                EV.Log(rundir, m.cfg).append("note", actor="operator", text=txt)
                with open(rundir / "journal.md", "a") as fh:
                    fh.write(f"\n## operator note ({time.strftime('%FT%TZ', time.gmtime())})\n{txt}\n")
                m.msg = " note injected into journal.md and the event log "


def attach(rundir: str | Path, mode: str = "auto", cap: int = 0,
           show_thinking: bool = True) -> int:
    """mode: auto (the default: the board on a TTY, the stream in a pipe) | board | follow.

    The board is the default view, and its centre pane now carries the same live run
    the stream prints -- so the default answers both "where does this stand" and
    "what is it doing right now". A pipe has no TTY to draw on, so it gets the stream.
    cap: per-field character cap for the stream; 0 (the default) is verbose."""
    rundir = Path(rundir).resolve()
    if not (rundir / "config.json").is_file():
        print(f"not a target dir: {rundir}")
        return 1
    from .stream import follow
    if mode in ("auto", "board"):
        if sys.stdout.isatty():
            curses.wrapper(_run, rundir)
            return 0
        if mode == "board":
            print("--board needs a terminal; this is a pipe. Dropping to --follow.")
    return follow(rundir, cap=cap, show_thinking=show_thinking)
