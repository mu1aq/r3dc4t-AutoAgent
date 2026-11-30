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


def corpus_dbs(r: Path | None = None) -> list[Path]:
    r = r or root()
    return sorted((r / "var/engagements").glob("*/targets/*/logs/index.db"))


def _fts_literal(q: str) -> str:
    """Treat the operator's words as a literal phrase. Raw input like
    `id=1%27 OR "unclosed` is valid FTS5 *syntax* that throws, and the caller
    then sees an empty result instead of an error — misleading either way."""
    return '"' + q.replace('"', '""') + '"'


def search_corpus(query: str, limit: int = 8, r: Path | None = None) -> list[dict]:
    query = _fts_literal(query)
    out: list[dict] = []
    for db in corpus_dbs(r):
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


def write_recall(rundir: Path, terms: list[str], r: Path | None = None) -> Path:
    """Seeded at ORIENT and refreshed whenever a NEW service appears — not on a timer.
    redcat4 regenerated this every 600s regardless of whether anything changed."""
    rundir = Path(rundir)
    me = rundir.resolve()
    lines = ["# recall — what PRIOR engagements proved about this technology.",
             "# Precedent, not procedure. Verify before you rely on it.", ""]
    for t in terms:
        hits = [h for h in search_corpus(t, limit=4, r=r)
                if (me / "logs/index.db") != Path(h.get("_db", ""))]
        if not hits:
            continue
        lines.append(f"## {t}")
        for h in hits:
            if h["target"] == rundir.name:
                continue
            lines.append(f"- [{h['cls'] or '?'}] {h['engagement']}/{h['target']}: "
                         f"`{h['command'][:140]}`")
            if h["hit"]:
                lines.append(f"    {h['hit'][:180]}")
        lines.append("")
    p = rundir / "recall.md"
    p.write_text("\n".join(lines) + "\n")
    return p
