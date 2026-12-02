"""Cross-engagement recall as a QUERY over evidence.

redcat4's rag.sh was ripgrep over past runs' markdown and explicitly excluded
logs/** — so the 2.5 GB of actual evidence was never searchable, and the agent
re-derived on every box what it had already proven on a previous one. Here every
engagement's index is attached and the answer is "what was CONCLUSIVE before,
and the command that produced it".

Precedent, not instruction: it reports what happened, you decide what it means.
"""
from __future__ import annotations

from pathlib import Path

from . import index
from .paths import root


def corpus_dbs(r: Path | None = None, exclude_target: Path | None = None) -> list[Path]:
    """Every engagement's index. With exclude_target, every one EXCEPT the prior
    runs against that same machine.

    `run --fresh` means "attempt this as if unseen", and recall would otherwise
    walk straight back in: the corpus is keyed by technology, but the richest
    match for a target is always that target's own previous run. Suppressing the
    kickoff's world model and leaving recall open would measure nothing.
    """
    r = r or root()
    dbs = sorted((r / "var/engagements").glob("*/targets/*/logs/index.db"))
    if exclude_target is None:
        return dbs
    mine_id, mine_name = _identity(Path(exclude_target))
    keep = []
    for db in dbs:
        tid, name = _identity(db.parent.parent)
        if (mine_id and tid == mine_id) or (mine_name and name == mine_name):
            continue
        keep.append(db)
    return keep


def _exclude(rundir=None):
    """-> the target dir to exclude from the corpus, or None. Only a fresh run
    excludes anything; an ordinary one wants its own history."""
    if rundir is None:
        return None
    return Path(rundir) if fresh_run(rundir) else None


def fresh_run(rundir: Path | str) -> bool:
    """Marker written by the launcher for `run --fresh`. A file rather than a
    config knob because the watchers and the critic read it from disk, mid-run,
    in processes that never saw the launcher's arguments."""
    return (Path(rundir) / "logs/.fresh").is_file()


def _fts_literal(q: str) -> str:
    """Treat the operator's words as a literal phrase. Raw input like
    `id=1%27 OR "unclosed` is valid FTS5 *syntax* that throws, and the caller
    then sees an empty result instead of an error — misleading either way."""
    return '"' + q.replace('"', '""') + '"'


def search_corpus(query: str, limit: int = 8, r: Path | None = None,
                  rundir: Path | None = None) -> list[dict]:
    query = _fts_literal(query)
    out: list[dict] = []
    for db in corpus_dbs(r, _exclude(rundir)):
        target = db.parent.parent.name
        eng = db.parent.parent.parent.parent.name
        try:
            c = index.connect(db)
            for row in index.search(c, query, limit):
                out.append({"engagement": eng, "target": target, "seq": row["seq"],
                            "cls": row["cls"] or "", "reason": row["reason"] or "",
                            "command": row["command"] or "", "hit": row["hit"] or ""})
            c.close()
        except Exception:
            continue
    out.sort(key=lambda h: (h["cls"] != "conclusive_success", h["engagement"]))
    return out[:limit]


def _identity(td: Path) -> tuple[str, str]:
    """(provider id, name) for a target dir. The id survives a respawn; the IP does
    not, which is the whole reason this is not keyed on the address."""
    from . import engagement as E
    t = E.target_env(td)
    return (t.get("target_id", ""), (t.get("target_name") or td.name).lower())


def prior_on_target(rundir: Path, cfg: dict, limit: int = 6,
                    r: Path | None = None) -> list[dict]:
    """Conclusive results OTHER engagements recorded against this SAME target.

    Two engagements against one machine produced mutually incompatible models of the
    same service -- both written into worldmodel.md under "VERIFIED facts only" --
    and nothing in the harness could notice, because recall is PULLED by a query the
    solver has to think to make. A second run starts from zero on the protocol the
    first one mapped.

    Matched on the provider's id first: a lab machine is reassigned a new address
    every time it is respawned, so the address is the one field that does NOT
    identify it.
    """
    rundir = Path(rundir)
    mine_id, mine_name = _identity(rundir)
    if not (mine_id or mine_name):
        return []
    out: list[dict] = []
    for db in corpus_dbs(r, _exclude(rundir)):
        td = db.parent.parent
        if td.resolve() == rundir.resolve():
            continue
        tid, name = _identity(td)
        same = (tid and tid == mine_id) or (not tid and not mine_id and name == mine_name)
        if not same:
            continue
        eng = td.parent.parent.name
        try:
            c = index.connect(db)
            rows = c.execute(
                """SELECT e.seq, e.ts, e.cls, e.reason, e.command, s.surface
                   FROM events e JOIN event_surfaces s USING(seq)
                   WHERE e.kind='tool.post' AND e.cls='conclusive_success'
                   ORDER BY e.seq DESC LIMIT ?""", (limit * 4,)).fetchall()
            c.close()
        except Exception:
            continue
        for row in rows:
            out.append({"engagement": eng, "target": td.name, "surface": row["surface"],
                        "seq": row["seq"], "ts": row["ts"],
                        "reason": row["reason"] or "", "command": row["command"] or ""})
    return out[: limit * 4]


def prior_worldmodel(rundir: Path, limit: int = 2500,
                     r: Path | None = None) -> list[dict]:
    """What other engagements against this target CONCLUDED, as they wrote it.

    The event log says what was run; worldmodel.md says what was believed. A
    contradiction lives in the second, so the second is what has to travel.
    """
    rundir = Path(rundir)
    mine_id, mine_name = _identity(rundir)
    out = []
    for db in corpus_dbs(r, _exclude(rundir)):
        td = db.parent.parent
        if td.resolve() == rundir.resolve():
            continue
        tid, name = _identity(td)
        if not ((tid and tid == mine_id) or
                (not tid and not mine_id and name == mine_name)):
            continue
        wm = td / "worldmodel.md"
        if wm.is_file() and wm.stat().st_size > 0:
            out.append({"engagement": td.parent.parent.name, "target": td.name,
                        "text": wm.read_text(errors="replace")[:limit]})
    return out


def terms_for(rundir: Path, cfg: dict, limit: int = 8) -> list[str]:
    """What to look up: the surfaces this run has actually touched, plus any
    service/version facts the solver has written down. Derived rather than guessed,
    so recall stays about this target instead of generic technology."""
    from . import index
    out: list[str] = []
    db = Path(rundir) / cfg.get("logging", {}).get("index", "logs/index.db")
    if db.exists():
        try:
            c = index.connect(db)
            for row in index.surface_coverage(c)[:6]:
                sf = row["surface"]
                if sf not in ("local", "research", "other") and sf not in out:
                    out.append(sf)
            c.close()
        except Exception:
            pass
    wm = Path(rundir) / "worldmodel.md"
    if wm.is_file():
        import re
        body = wm.read_text(errors="replace")
        sec = re.search(r"^## Services & versions\s*$(.*?)(^## |\Z)", body,
                        re.M | re.S)
        if sec:
            for line in sec.group(1).splitlines():
                line = line.strip(" -*\t")
                if len(line) > 3 and not line.startswith("<!--"):
                    out.append(line[:60])
    return out[:limit]


def search_surface(surface: str, limit: int = 4, r: Path | None = None,
                   rundir: Path | None = None) -> list[dict]:
    """Precedent for a SURFACE. A surface label is metadata, not text, so the
    full-text path cannot find it: `getuserspns.py ...` never contains the word
    "kerberos". Conclusive results first, because that is what precedent means.
    """
    out: list[dict] = []
    for db in corpus_dbs(r, _exclude(rundir)):
        target = db.parent.parent.name
        eng = db.parent.parent.parent.parent.name
        try:
            c = index.connect(db)
            rows = c.execute("""
              SELECT e.seq, e.cls, e.reason, e.command
              FROM event_surfaces s JOIN events e USING(seq)
              WHERE s.surface = ? AND e.kind='tool.post' AND e.command IS NOT NULL
              ORDER BY e.cls='conclusive_success' DESC, e.seq DESC LIMIT ?""",
              (surface, limit)).fetchall()
            for row in rows:
                out.append({"engagement": eng, "target": target, "seq": row["seq"],
                            "cls": row["cls"] or "", "reason": row["reason"] or "",
                            "command": row["command"] or "", "hit": ""})
            c.close()
        except Exception:
            continue
    out.sort(key=lambda h: h["cls"] != "conclusive_success")
    return out[:limit]


SURFACE_TERMS: set[str] = set()


def _is_surface(term: str, r: Path | None = None) -> bool:
    global SURFACE_TERMS
    if not SURFACE_TERMS:
        try:
            import tomllib
            SURFACE_TERMS = set(tomllib.load(
                open((r or root()) / "config/surfaces.toml", "rb"))["labels"])
        except Exception:
            SURFACE_TERMS = {"__none__"}
    return term in SURFACE_TERMS


def write_recall(rundir: Path, terms: list[str], r: Path | None = None) -> Path:
    """What prior engagements proved about this technology.

    Was defined and never called, so the file prompt/system.md tells the agent to
    read did not exist during a run. Written on the status tick with terms derived
    from the index, and the file always exists from scaffold time so the
    instruction is never a dead pointer."""
    rundir = Path(rundir)
    lines = ["# recall — what PRIOR engagements proved about this technology.",
             "# Precedent, not procedure. Verify before you rely on it.",
             f"# refreshed {__import__('time').strftime('%Y-%m-%dT%H:%M:%SZ', __import__('time').gmtime())}",
             ""]
    if not terms:
        lines.append("_Nothing to look up yet: no surface has been touched._")
    found = 0
    me = rundir.name
    for t in terms:
        # hits from THIS target are not precedent; they are the run you are in
        src = search_surface(t, limit=4, r=r, rundir=rundir) if _is_surface(t, r) \
            else search_corpus(t, limit=4, r=r, rundir=rundir)
        hits = [h for h in src if h["target"] != me]
        if not hits:
            continue
        found += 1
        lines.append(f"## {t}")
        for h in hits:
            lines.append(f"- [{h['cls'] or '?'}] {h['engagement']}/{h['target']}: "
                         f"`{h['command'][:140]}`")
            if h["hit"]:
                lines.append(f"    {h['hit'][:180]}")
        lines.append("")
    if terms and not found:
        lines.append("_No prior engagement touched any of: "
                     + ", ".join(terms[:6]) + "._")
    if len(lines) <= 4:
        lines.append("_No prior engagement touched this technology._")
    p = rundir / "recall.md"
    p.write_text("\n".join(lines) + "\n")
    return p
