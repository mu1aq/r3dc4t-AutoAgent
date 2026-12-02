"""sqlite index over events.jsonl. DERIVED — delete it and `redcat reindex`.

This replaces, as queries, what redcat4 did with five different grep pipelines:
gaps.sh (surface effort + "did it reach a verdict"), analyze_run.sh (failure
metrics), triage.sh (per-run verdict), rag.sh (cross-run recall, which excluded
logs/** and therefore never saw the evidence), and tools_log.sh.

Why sqlite and not a vector store: zero dependencies, already on every Kali box,
and FTS5 covers the recall need. The corpus is evidence, not prose.
"""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path

DDL = """
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS events(
  seq INTEGER PRIMARY KEY, ts TEXT, kind TEXT, tool TEXT, actor TEXT,
  command TEXT, target TEXT, exit INTEGER, cls TEXT, reason TEXT,
  bytes INTEGER, blob TEXT, hyp TEXT, dur_ms INTEGER, extra TEXT);
CREATE INDEX IF NOT EXISTS ev_kind ON events(kind);
CREATE INDEX IF NOT EXISTS ev_cls  ON events(cls);
CREATE INDEX IF NOT EXISTS ev_hyp  ON events(hyp);
CREATE TABLE IF NOT EXISTS event_surfaces(seq INTEGER, surface TEXT,
  PRIMARY KEY(seq, surface));
CREATE INDEX IF NOT EXISTS es_surf ON event_surfaces(surface);
CREATE TABLE IF NOT EXISTS findings(
  id TEXT PRIMARY KEY, ts TEXT, type TEXT, target TEXT, surface TEXT,
  severity TEXT, confidence TEXT, title TEXT, detail TEXT,
  evidence TEXT, repro TEXT, verified_by TEXT, remediation TEXT,
  -- 'finding'    proven: carries evidence event ids, and cannot exist without them
  -- 'assessment' reasoned: an argued claim with NO evidence behind it yet
  claim_kind TEXT DEFAULT 'finding',
  -- why the claim is believed when nothing proves it. Required for an assessment,
  -- because an unproven claim without its argument is just an assertion.
  rationale TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS artifacts(
  seq INTEGER PRIMARY KEY, ts TEXT, host TEXT, path TEXT, how TEXT, removed INTEGER DEFAULT 0);
CREATE VIRTUAL TABLE IF NOT EXISTS ev_fts USING fts5(
  command, result, content='', tokenize='porter unicode61');
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
"""


def connect(db: Path | str) -> sqlite3.Connection:
    p = Path(db)
    p.parent.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(str(p), timeout=10)
    c.row_factory = sqlite3.Row
    c.executescript(DDL)
    # DDL is CREATE TABLE IF NOT EXISTS, so a database written before a column
    # existed keeps its old shape and every query naming that column fails. Add the
    # missing ones rather than dropping a file that holds real findings.
    have = {r["name"] for r in c.execute("PRAGMA table_info(findings)")}
    for col, decl in (("claim_kind", "TEXT DEFAULT 'finding'"),
                      ("rationale", "TEXT DEFAULT ''")):
        if col not in have:
            c.execute(f"ALTER TABLE findings ADD COLUMN {col} {decl}")
    c.commit()
    return c


FINDING_COLS = ("id", "ts", "type", "target", "surface", "severity", "confidence",
                "title", "detail", "evidence", "repro", "verified_by", "remediation",
                "claim_kind", "rationale")


def upsert_finding(c: sqlite3.Connection, f: dict) -> None:
    """Write a finding row. Called both when it is recorded and when the index is
    rebuilt from `finding` events — which is what makes index.db genuinely derived.
    Before this, reindex deleted the database and lost every finding, because
    findings were written straight to the table and were not events."""
    c.execute(
        "INSERT OR REPLACE INTO findings(" + ",".join(FINDING_COLS) + ") VALUES("
        + ",".join("?" * len(FINDING_COLS)) + ")",
        tuple(str(f.get(k) or "") for k in FINDING_COLS))


def upsert_event(c: sqlite3.Connection, ev: dict, result_text: str = "") -> None:
    known = {"v", "seq", "ts", "kind", "tool", "actor", "command", "target", "exit",
             "cls", "reason", "bytes", "blob", "hyp", "dur_ms", "surfaces"}
    extra = {k: v for k, v in ev.items() if k not in known}
    c.execute(
        "INSERT OR REPLACE INTO events"
        "(seq,ts,kind,tool,actor,command,target,exit,cls,reason,bytes,blob,hyp,dur_ms,extra)"
        " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (ev.get("seq"), ev.get("ts"), ev.get("kind"), ev.get("tool"),
         ev.get("actor", "solver"), ev.get("command"), ev.get("target"),
         ev.get("exit"), ev.get("cls"), ev.get("reason"), ev.get("bytes"),
         ev.get("blob"), ev.get("hyp"), ev.get("dur_ms"),
         json.dumps(extra, ensure_ascii=False) if extra else None))
    for s in ev.get("surfaces", []) or []:
        c.execute("INSERT OR IGNORE INTO event_surfaces(seq,surface) VALUES(?,?)",
                  (ev.get("seq"), s))
    # Full-text: a tool call is indexed by its command and output, but an operator
    # note, a critic verdict or a debate turn carries its content in a text field.
    # Indexing only command/result made those invisible to `redcat recall`, which
    # defeats the point of recording them.
    body = result_text or ""
    if not body:
        for k in ("text", "question", "detail", "reason", "note", "response"):
            if isinstance(ev.get(k), str) and ev[k]:
                body = ev[k]
                break
    if ev.get("command") or body:
        c.execute("INSERT INTO ev_fts(rowid,command,result) VALUES(?,?,?)",
                  (ev.get("seq"), ev.get("command") or "", body[:40000]))


def verify(rundir: Path | str, cfg: dict | None = None) -> dict:
    """Is the index a faithful view of events.jsonl?

    Nothing used to ask. The hook upserted incrementally and swallowed failures,
    sidecar writers did not upsert at all, and `meta.events` was written by reindex
    and never read back — so the index could silently under-report while every
    consumer (gaps, status, the critic's digest, the stuck prefilter) read it.
    """
    from .events import Log
    cfg = cfg or {}
    rd = Path(rundir)
    db = rd / cfg.get("logging", {}).get("index", "logs/index.db")
    seqs = {e.get("seq") for e in Log(rd, cfg).read() if e.get("seq")}
    if not db.exists():
        return {"events": len(seqs), "indexed": 0, "missing": sorted(seqs),
                "in_sync": not seqs}
    c = connect(db)
    have = {r["seq"] for r in c.execute("SELECT seq FROM events")}
    c.close()
    missing = sorted(seqs - have)
    return {"events": len(seqs), "indexed": len(have), "missing": missing,
            "in_sync": not missing}


def sync(rundir: Path | str, cfg: dict | None = None) -> int:
    """Insert only what the index is missing. -> rows added.

    Cheap enough to call before any read that must be current — the critic does so
    before building its digest, which is what lets it see its own past verdicts.
    """
    from .events import Log
    cfg = cfg or {}
    rd = Path(rundir)
    v = verify(rd, cfg)
    if v["in_sync"]:
        return 0
    log = Log(rd, cfg)
    c = connect(rd / cfg.get("logging", {}).get("index", "logs/index.db"))
    n = _ingest(c, log, only=set(v["missing"]))
    c.commit()
    c.close()
    return n


def _ingest(c: sqlite3.Connection, log, only: set | None = None) -> int:
    """Read the log into the index. -> events ingested.

    sync() and reindex() differed only in which seqs they wanted, and each carried
    its own copy of the resolve-blob-then-upsert loop, so a change to how an event
    enters the index had to land in both.
    """
    n = 0
    for ev in log.read():
        if only is not None and ev.get("seq") not in only:
            continue
        text = ""
        if ev.get("blob"):
            text = log.get_blob(ev["blob"]).decode("utf-8", "replace")
        elif ev.get("result"):
            text = str(ev["result"])
        upsert_event(c, ev, text)
        if ev.get("kind") == "finding" and isinstance(ev.get("finding"), dict):
            upsert_finding(c, ev["finding"])
        n += 1
    return n


def reindex(rundir: Path | str, cfg: dict | None = None) -> int:
    """Rebuild index.db from events.jsonl. Idempotent."""
    from .events import Log
    cfg = cfg or {}
    rd = Path(rundir)
    log = Log(rd, cfg)
    db = rd / cfg.get("logging", {}).get("index", "logs/index.db")
    if db.exists():
        db.unlink()
    c = connect(db)
    n = _ingest(c, log)
    c.commit()
    return n


# ── the queries that used to be grep pipelines ───────────────────────────────
def surface_coverage(c: sqlite3.Connection) -> list[sqlite3.Row]:
    """Effort AND conclusiveness per surface. redcat4 only had effort, so a surface
    hammered 97x with zero conclusive results looked 'well tested'."""
    return c.execute("""
      SELECT s.surface,
             COUNT(*) AS calls,
             SUM(e.cls='conclusive_success') AS wins,
             SUM(e.cls='conclusive_failure') AS refuted,
             SUM(e.cls='inconclusive')       AS inconclusive
      FROM event_surfaces s JOIN events e USING(seq)
      WHERE e.kind='tool.post'
      GROUP BY s.surface ORDER BY calls DESC""").fetchall()


def gaps_text(c: sqlite3.Connection, all_labels: list[str]) -> str:
    """Coverage as plain text. Two callers render this: `redcat gaps` and the live
    board, and the board used to get it by spawning a python3 that re-entered the
    CLI — an interpreter per keypress, coupled to argv shape rather than to this
    function."""
    g = gaps(c, all_labels)
    out = ["coverage — effort AND whether it reached a verdict"]
    for r in g["coverage"]:
        flag = "  <- effort, no verdict" if r["surface"] in g["effort_without_verdict"] else ""
        out.append(f"  {r['surface']:14} calls={r['calls']:4} "
                   f"win={r['wins'] or 0:3} refuted={r['refuted'] or 0:3} "
                   f"inconclusive={r['inconclusive'] or 0:3}{flag}")
    out += ["", "never touched (enumeration gaps)",
            "  " + (", ".join(g["untouched"]) or "(none)"), "",
            "A surface with effort but no verdict is NOT tested — re-angle it.",
            "A surface with zero effort is a gap — enumerate it."]
    return "\n".join(out)


def gaps(c: sqlite3.Connection, all_labels: list[str]) -> dict:
    seen = {r["surface"]: r for r in surface_coverage(c)}
    untouched = [l for l in all_labels if l not in seen
                 and l not in ("other", "local", "research")]
    ground = [r["surface"] for r in seen.values()
              if r["calls"] >= 8 and (r["wins"] or 0) == 0
              and (r["inconclusive"] or 0) * 2 >= r["calls"]]
    return {"untouched": untouched, "effort_without_verdict": ground,
            "coverage": [dict(r) for r in seen.values()]}


def stuck_signals(c: sqlite3.Connection, st: dict, cfg: dict) -> list[dict]:
    """The debate prefilter, computed from the index instead of hand-kept counters."""
    d = cfg.get("debate", {})
    out = []
    exp = st.get("experiments", 0)
    since = exp - st.get("progress", {}).get("last_experiment", 0)
    if since >= int(d.get("stall_experiments", 40)):
        out.append({"signal": "gap-stagnation", "detail":
                    f"{since} experiments since the last verified movement"})
    for r in surface_coverage(c):
        if r["calls"] >= int(d.get("surface_calls", 60)) and (r["wins"] or 0) == 0:
            out.append({"signal": "surface-grinding", "detail":
                        f"surface '{r['surface']}' absorbed {r['calls']} calls, "
                        f"{r['inconclusive']} inconclusive, 0 conclusive wins"})
    last_res = c.execute(
        "SELECT MAX(seq) s FROM event_surfaces WHERE surface='research'").fetchone()["s"] or 0
    total = c.execute("SELECT MAX(seq) s FROM events").fetchone()["s"] or 0
    if total - last_res >= int(d.get("drought_floor", 50)):
        out.append({"signal": "research-drought", "detail":
                    f"{total - last_res} actions since any research — are you "
                    f"advancing on unverified prior knowledge?"})
    bad = c.execute("""SELECT COUNT(*) n FROM events
                       WHERE kind='tool.post' AND cls='inconclusive'
                         AND seq > (SELECT COALESCE(MAX(seq),0)-30 FROM events)""").fetchone()["n"]
    if bad >= int(d.get("drought_failures", 15)):
        out.append({"signal": "inconclusive-negative", "detail":
                    f"{bad} of the last 30 actions never reached a mechanism"})
    out += _cause_signals(c, st, d)
    return out


def _cause_signals(c: sqlite3.Connection, st: dict, d: dict) -> list[dict]:
    """Signals that carry the CAUSE of failure, not a count of it.

    Every result is already classified at write time -- conclusive_success,
    conclusive_failure, inconclusive, noise -- and until now nothing consumed
    `inconclusive`. The label existed and no actor read it, so a line of work that
    never once reached its mechanism looked exactly like one that was being tested
    and refuted. These two hand the critic the reason strings themselves, because
    "transport" and "no-pty" and "rate-limit" call for different answers and a
    count calls for none.
    """
    out = []
    focus = st.get("current_hypothesis") or ""
    if focus:
        rows = c.execute("""SELECT cls, reason, COUNT(*) n FROM events
                            WHERE kind='tool.post' AND hyp=?
                            GROUP BY cls, reason""", (focus,)).fetchall()
        inc = {r["reason"] or "unclassified": r["n"]
               for r in rows if r["cls"] == "inconclusive"}
        concl = sum(r["n"] for r in rows if r["cls"] in
                    ("conclusive_success", "conclusive_failure"))
        if sum(inc.values()) >= int(d.get("untestable_inconclusive", 8)) and concl == 0:
            why = ", ".join(f"{k}x{v}" for k, v in
                            sorted(inc.items(), key=lambda kv: -kv[1])[:4])
            out.append({"signal": "untestable-vector", "detail":
                        f"{focus}: {sum(inc.values())} attempts, NOT ONE reached the "
                        f"mechanism ({why}), and nothing conclusive either way. This "
                        f"is a capability gap, not a refutation."})
    # A surface called dead on a channel that mostly never arrived. docs/goal.md
    # names this the failure the write-time classifier exists to prevent, and the
    # data to catch it has been sitting in surface_coverage the whole time.
    for r in surface_coverage(c):
        refuted, wins, inc_n = (r["refuted"] or 0), (r["wins"] or 0), (r["inconclusive"] or 0)
        if refuted >= 1 and wins == 0 and inc_n >= refuted:
            out.append({"signal": "shallow-negative", "detail":
                        f"surface '{r['surface']}' has {refuted} refutation(s) and ZERO "
                        f"conclusive successes, against {inc_n} that never arrived. A "
                        f"negative from a channel that did not reach the mechanism is "
                        f"a hypothesis, not a fact."})
    return out


def claim_to_review(c: sqlite3.Connection, after_seq: int = 0):
    """The newest load-bearing claim and the evidence under it, or None.

    The critic reviews EFFORT -- stagnation, grinding, drought -- and never once
    reviews whether a recorded result is true. Two engagements produced mutually
    incompatible models of the same service, both written into worldmodel.md under
    "VERIFIED facts only", and nothing in the harness could notice."""
    r = c.execute("""SELECT seq, ts, command, reason, hyp, target FROM events
                     WHERE kind='tool.post' AND cls='conclusive_success' AND seq > ?
                     ORDER BY seq DESC LIMIT 1""", (int(after_seq),)).fetchone()
    return dict(r) if r else None


def metrics(c: sqlite3.Connection) -> dict:
    """The three gating metrics. redcat4's failure_analysis.json reported
    confirmed_hypotheses=0 / phase_transitions=0 on a 236-step solved run."""
    tot = c.execute("SELECT COUNT(*) n FROM events WHERE kind='tool.post'").fetchone()["n"]
    inc = c.execute("SELECT COUNT(*) n FROM events WHERE kind='tool.post' AND cls='inconclusive'").fetchone()["n"]
    first = c.execute("""SELECT MIN(seq) s FROM events
                         WHERE kind='tool.post' AND cls='conclusive_success'""").fetchone()["s"]
    fn = c.execute("SELECT COUNT(*) n FROM findings").fetchone()["n"]
    frozen = [r["hyp"] for r in c.execute(
        "SELECT DISTINCT hyp FROM events WHERE kind='guard.block' AND hyp IS NOT NULL")]
    # Effort spent on a hypothesis AFTER the guard first blocked it. Counting every
    # action a blocked hypothesis ever had made one block retroactively condemn its
    # whole history: a live engagement with a single block on its only hypothesis
    # reported wasted_effort_ratio 0.894, which says the run was 89% waste when
    # nothing had been wasted at all.
    wasted = c.execute("""SELECT COUNT(*) n FROM events e
                          WHERE e.kind='tool.post' AND e.hyp IS NOT NULL
                            AND e.seq > (SELECT MIN(b.seq) FROM events b
                                         WHERE b.kind='guard.block'
                                           AND b.hyp = e.hyp)""").fetchone()["n"]
    # Wall-clock is the other half of "does the harness lift capability", and
    # nothing measured it. prompt/system.md asks for independent work to run
    # concurrently; whether it DOES is observable here, from the intervals the
    # events already carry. A run that never overlaps anything is serial however
    # many hypotheses were live.
    reached_n = c.execute("""SELECT COUNT(*) n FROM events WHERE kind='tool.post'
                             AND cls IN ('conclusive_success','conclusive_failure')"""
                          ).fetchone()["n"]
    refuted = c.execute("""SELECT COUNT(*) n FROM events WHERE kind='tool.post'
                           AND cls='conclusive_failure'""").fetchone()["n"]
    # A refutation is a VERDICT ON A HYPOTHESIS, and since the board moved into the
    # log that verdict is an event of its own. Counting only classified tool results
    # reported refutation_ratio 0.0 on a run whose board held six refuted
    # hypotheses: the mechanism was working and the instrument could not see it.
    # Per hypothesis, not per transition -- re-refuting after a reopen is one
    # question answered twice, not two answers.
    board = {r["hyp"] for r in c.execute(
        "SELECT DISTINCT hyp FROM events WHERE kind='hypothesis.refute' AND hyp IS NOT NULL")}
    opened = {r["hyp"] for r in c.execute(
        "SELECT DISTINCT hyp FROM events WHERE kind='hypothesis.open' AND hyp IS NOT NULL")}
    closed = {r["hyp"] for r in c.execute(
        """SELECT DISTINCT hyp FROM events WHERE hyp IS NOT NULL AND kind IN
           ('hypothesis.refute','hypothesis.confirm','hypothesis.park')""")}
    return {
        "actions": tot,
        "findings": fn,
        "time_to_first_conclusive": first,
        "inconclusive_ratio": round(inc / tot, 3) if tot else None,
        "wasted_effort_ratio": round(wasted / tot, 3) if tot else None,
        "frozen_hypotheses": frozen,
        # reached: the mechanism answered, either way. A run can be busy and reach
        # nothing, which is exactly what the old single axis could not express.
        "reached_ratio": round(reached_n / tot, 3) if tot else None,
        "refutation_ratio": round(refuted / tot, 3) if tot else None,
        # the board's own account, which is where a refutation now lives
        "hypotheses_opened": len(opened),
        "hypotheses_refuted": len(board),
        "hypotheses_closed": len(closed),
        "closure_ratio": round(len(closed) / len(opened), 3) if opened else None,
        "parallelism": overlap(c),
    }


def overlap(c: sqlite3.Connection) -> float:
    """Mean number of tool calls in flight, from the intervals already logged.

    1.0 is perfectly serial. Computed as total busy time divided by the wall-clock
    span, so it needs no new field: each tool.post carries dur_ms and its own ts.
    """
    rows = [r for r in c.execute("""SELECT ts, dur_ms FROM events
                                    WHERE kind='tool.post' AND dur_ms IS NOT NULL""")]
    if len(rows) < 2:
        return 1.0
    import datetime as _dt

    def _s(t):
        try:
            return _dt.datetime.strptime(t, "%Y-%m-%dT%H:%M:%SZ").replace(
                tzinfo=_dt.timezone.utc).timestamp()
        except Exception:
            return None
    ends = [(_s(r["ts"]), float(r["dur_ms"]) / 1000.0) for r in rows]
    ends = [(e, d) for e, d in ends if e is not None]
    if len(ends) < 2:
        return 1.0
    busy = sum(d for _, d in ends)
    span = max(e for e, _ in ends) - min(e - d for e, d in ends)
    return round(busy / span, 2) if span > 0 else 1.0


def complexity(c: sqlite3.Connection) -> dict:
    """Observed complexity, and the band that scales the per-hypothesis budget.

    prompt/system.md tells the solver to measure complexity from what it observes
    rather than trust a difficulty label. The harness has to agree, or the budget it
    enforces contradicts the reasoning it asks for.

    Deliberately limited to what the index can SEE: distinct hosts, subnets,
    surfaces and domains. Privilege-hop depth lives in the solver's privilege map
    and cannot be parsed reliably, so it is not guessed at here — the band is a
    floor on complexity, not a full measure.
    """
    rows = c.execute("SELECT DISTINCT target FROM events "
                     "WHERE target IS NOT NULL AND target != ''").fetchall()
    hosts = {r["target"].split(":")[0] for r in rows}
    subnets, domains = set(), set()
    for h in hosts:
        parts = h.split(".")
        if len(parts) == 4 and all(x.isdigit() for x in parts):
            subnets.add(".".join(parts[:3]))
        elif len(parts) >= 2:
            domains.add(".".join(parts[-2:]))
    surfaces = {r["surface"] for r in c.execute(
        "SELECT DISTINCT surface FROM event_surfaces")} - {"local", "research", "other"}
    score = len(hosts) + 2 * len(subnets) + len(surfaces) + 2 * len(domains)
    band = ("low" if score <= 4 else "medium" if score <= 10
            else "high" if score <= 20 else "extreme")
    return {"hosts": len(hosts), "subnets": len(subnets), "domains": len(domains),
            "surfaces": len(surfaces), "score": score, "band": band}


def search(c: sqlite3.Connection, q: str, limit: int = 20) -> list[sqlite3.Row]:
    return c.execute("""
      SELECT e.seq,e.ts,e.cls,e.reason,e.command,e.target,
             snippet(ev_fts,1,'[',']','…',12) AS hit
      FROM ev_fts JOIN events e ON e.seq=ev_fts.rowid
      WHERE ev_fts MATCH ? ORDER BY e.cls='conclusive_success' DESC, e.seq DESC
      LIMIT ?""", (q, limit)).fetchall()
