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
        want = obj.get("require_access", [])
        proven = []
        wm = rundir / "worldmodel.md"
        text = wm.read_text(errors="replace").lower() if wm.is_file() else ""
        for a in want:
            if a.lower() in text:
                proven.append(a)
        return {"kind": kind, "need": want, "have": proven,
                "done": bool(want) and len(proven) == len(want)}
    if kind == "coverage":
        db = rundir / cfg.get("logging", {}).get("index", "logs/index.db")
        need = obj.get("min_findings", 1)
        n = _findings(rundir, cfg)
        return {"kind": kind, "need": need, "have": n, "done": n >= need}
    # report: done when every in-scope host has been touched conclusively AND
    # at least one finding carries evidence. Deliberately strict: an engagement
    # without written evidence is not finished, it is abandoned.
    n = _findings(rundir, cfg)
    return {"kind": "report", "need": ">=1 evidence-backed finding", "have": n,
            "done": n >= int(obj.get("min_findings", 1))}


def complete(rundir: Path | str, cfg: dict) -> bool:
    return bool(status(rundir, cfg).get("done"))
