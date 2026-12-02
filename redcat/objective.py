"""What "done" means. A Python function, not a YAML DSL — a condition language
always grows into a bad programming language.

redcat4 had exactly one done-condition welded into the shared library: two
32-hex values accepted by the HTB v5 API. A real engagement is finished when the
agreed objective is met and the evidence is written down.
"""
from __future__ import annotations

from pathlib import Path

KINDS = ("flags", "access", "coverage", "report")


def _flags(rundir: Path) -> dict:
    """Captured proof values. An EMPTY value is not a capture.

    Key presence used to be enough, so a flags.txt holding `user=` and `root=` read
    as solved — the launcher would kill the solver and, with a provider, terminate
    the machine. A false win is the one failure mode this check exists to prevent.
    """
    f = rundir / "flags.txt"
    out: dict[str, str] = {}
    if not f.is_file():
        return out
    for line in f.read_text(errors="replace").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k, v = k.strip().lower(), v.strip()
        if k and v:
            out[k] = v
    return out


def accepted(rundir: Path) -> set[str]:
    """Proof kinds the provider has ACCEPTED. The file has one owner: this module
    decides what "done" means, so it owns the record of what was accepted."""
    p = Path(rundir) / "logs/.accepted"
    return set(p.read_text().split()) if p.is_file() else set()


def mark_accepted(rundir: Path, kind: str) -> None:
    p = Path(rundir) / "logs/.accepted"
    p.write_text(" ".join(sorted(accepted(rundir) | {kind})))


_accepted = accepted


def _findings(rundir: Path, cfg: dict) -> int:
    from . import index
    db = rundir / cfg.get("logging", {}).get("index", "logs/index.db")
    if not db.exists():
        return 0
    try:
        c = index.connect(db)
        n = c.execute("SELECT COUNT(*) n FROM findings").fetchone()["n"]
        c.close()
        return n
    except Exception:
        return 0


def _proven(rundir: Path, cfg: dict, claim: str) -> bool:
    """Is there an evidence-backed finding that names this claim?"""
    from . import index
    db = rundir / cfg.get("logging", {}).get("index", "logs/index.db")
    if not db.exists():
        return False
    try:
        c = index.connect(db)
        rows = [dict(r) for r in c.execute("SELECT * FROM findings")]
        c.close()
    except Exception:
        return False
    k = claim.lower().strip()
    for r in rows:
        if r.get("claim_kind", "finding") == "assessment" or not r.get("evidence"):
            continue
        hay = " ".join(str(r.get(f, "")) for f in
                       ("title", "detail", "target", "verified_by")).lower()
        if k and k in hay:
            return True
    return False


def _surface_verdicts(rundir: Path, cfg: dict) -> tuple[list, list]:
    """-> (surfaces with effort but no verdict, surfaces closed either way)."""
    from . import index
    db = rundir / cfg.get("logging", {}).get("index", "logs/index.db")
    if not db.exists():
        return [], []
    try:
        c = index.connect(db)
        rows = [dict(r) for r in index.surface_coverage(c)]
        c.close()
    except Exception:
        return [], []
    skip = {"local", "research", "other"}
    open_s, closed = [], []
    for r in rows:
        if r["surface"] in skip:
            continue
        reached = int(r.get("wins") or 0) + int(r.get("refuted") or 0)
        (closed if reached else open_s).append(r["surface"])
    return sorted(open_s), sorted(closed)


def status(rundir: Path | str, cfg: dict) -> dict:
    rundir = Path(rundir)
    kind = cfg.get("profile", {}).get("objective", "flags")
    obj = cfg.get("objective", {})
    if kind == "flags":
        want = obj.get("require", ["user", "root"])
        have = _flags(rundir)
        acc = _accepted(rundir)
        api = bool(obj.get("require_accepted", True)) and (rundir / "logs/.has_provider").exists()
        got = [k for k in want if k in have and (not api or k in acc)]
        return {"kind": kind, "need": want, "have": got,
                "done": len(got) == len(want),
                "note": "" if not api else "provider must ACCEPT each value, not just see it"}
    if kind == "access":
        # Was a substring search of worldmodel.md, so the sentence "no root on
        # web01" satisfied a requirement for "root on web01" -- a false win decided
        # by prose the agent writes about itself. An access claim now needs an
        # evidence-backed finding, which is the same bar every other claim meets.
        want = obj.get("require_access", [])
        proven = [a for a in want if _proven(rundir, cfg, a)]
        return {"kind": kind, "need": want, "have": proven,
                "done": bool(want) and len(proven) == len(want),
                "note": "each entry needs a finding whose evidence names it"}
    if kind == "coverage":
        # Coverage is not a count of findings -- that is the `report` objective, and
        # this returned exactly the same number. What a client buys with a negative
        # result is the assurance that each surface was taken to a VERDICT. A
        # surface with effort and no conclusive result either way is the thing this
        # objective exists to refuse to call done.
        open_s, closed = _surface_verdicts(rundir, cfg)
        need_f = int(obj.get("min_findings", 0))
        n = _findings(rundir, cfg)
        return {"kind": kind,
                "need": f"a verdict on every surface touched (+{need_f} findings)",
                "have": f"{len(closed)}/{len(closed) + len(open_s)} surfaces closed, "
                        f"{n} findings",
                "open_surfaces": open_s, "closed_surfaces": closed,
                "done": not open_s and n >= need_f and bool(closed)}
    # report: done when every in-scope host has been touched conclusively AND
    # at least one finding carries evidence. Deliberately strict: an engagement
    # without written evidence is not finished, it is abandoned.
    n = _findings(rundir, cfg)
    return {"kind": "report", "need": ">=1 evidence-backed finding", "have": n,
            "done": n >= int(obj.get("min_findings", 1))}


def complete(rundir: Path | str, cfg: dict) -> bool:
    return bool(status(rundir, cfg).get("done"))
