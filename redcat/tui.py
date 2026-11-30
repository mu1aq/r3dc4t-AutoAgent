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
import subprocess
import time
from pathlib import Path

from . import config, index, objective, state

CLS_COLOR = {"conclusive_success": 2, "conclusive_failure": 3,
             "inconclusive": 4, "noise": 5}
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
    out: dict[str, str] = {}
    p = rundir / "target.env"
    if p.is_file():
        for line in p.read_text().splitlines():
            if "=" in line:
                k, v = line.split("=", 1)
                out[k] = v.strip().strip('"')
    return out


class Model:
    def __init__(self, rundir: Path):
        self.rundir = rundir
        self.cfg = config.load_frozen(rundir)
        self.t0 = time.time()
        self.filter = ""
        self.sel = 0
        self.rows: list[dict] = []
        self.msg = ""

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
            q = ("SELECT seq,ts,cls,reason,command,target FROM events "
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
    label = f" events{f' [{m.filter}]' if m.filter else ''} — newest first"
    _put(scr, 3, x0, label, curses.A_UNDERLINE, width=cw)
    for i, r in enumerate(m.rows[:body_h]):
        yy = 4 + i
        if yy >= h - 2:
            break
        cp = curses.color_pair(CLS_COLOR.get(r["cls"], 5))
        attr = cp | (curses.A_REVERSE if i == m.sel else 0)
        tag = (r["cls"] or "?")[:4]
        line = f" #{r['seq']:<5} {tag:4} {(r['command'] or '')[:cw-14]}"
        _put(scr, yy, x0, line, attr, width=cw)
    # ── footer ──
    crit = m.rundir / "critic.md"
    note = ""
    if crit.is_file():
        first = [l for l in crit.read_text().splitlines()[1:] if l.strip()]
        note = first[0][:w - 10] if first else ""
    _put(scr, h - 2, 0, f" critic: {note}".ljust(w), curses.A_DIM)
    keys = (" q quit  j/k move  e output  f filter surface  F clear  p halt/resume  "
            "r reindex  g gaps  n note ")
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
    h, w = scr.getmaxyx()
    curses.echo()
    _put(scr, h - 1, 0, (label + " ").ljust(w), curses.color_pair(1))
    scr.move(h - 1, len(label) + 1)
    try:
        s = scr.getstr(h - 1, len(label) + 1, 60).decode("utf-8", "replace")
    except Exception:
        s = ""
    curses.noecho()
    return s.strip()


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
        elif k in (ord("j"), curses.KEY_DOWN):
            m.sel = min(m.sel + 1, max(0, len(m.rows) - 1))
        elif k in (ord("k"), curses.KEY_UP):
            m.sel = max(0, m.sel - 1)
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
            out = subprocess.run(
                ["python3", "-c",
                 "import sys;sys.path.insert(0,sys.argv[1]);"
                 "from redcat.cli import main;main(['gaps',sys.argv[2]])",
                 str(Path(__file__).resolve().parents[1]), str(rundir)],
                capture_output=True, text=True).stdout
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


def attach(rundir: str | Path) -> int:
    rundir = Path(rundir).resolve()
    if not (rundir / "config.json").is_file():
        print(f"not a target dir: {rundir}")
        return 1
    curses.wrapper(_run, rundir)
    return 0
