"""Retention. redcat4 kept every byte forever: runs/ reached 2.5 GB with one run at
1.1 GB, 221 undeduped result files per run, and ten runs/<slug>.bak.<epoch> copies.
Nothing referenced by a finding is ever removed."""
from __future__ import annotations

import gzip
import time
from pathlib import Path

from . import config, events, index


def plan(rundir: Path | str, keep_days: int | None = None) -> dict:
    rundir = Path(rundir)
    cfg = config.load_frozen(rundir)
    log = events.Log(rundir, cfg)
    keep_days = keep_days if keep_days is not None else int(
        cfg["logging"].get("keep_noise_blobs_days", 3))
    db = rundir / cfg["logging"]["index"]
    protected: set[str] = set()
    referenced: set[int] = set()
    if db.exists():
        c = index.connect(db)
        for row in c.execute("SELECT evidence FROM findings"):
            for s in str(row["evidence"] or "").split(","):
                if s.strip().isdigit():
                    referenced.add(int(s))
        for seq in list(referenced):
            r = c.execute("SELECT blob FROM events WHERE seq=?", (seq,)).fetchone()
            if r and r["blob"]:
                protected.add(r["blob"])
        # a conclusive result is evidence even without a finding yet
        for row in c.execute("SELECT blob FROM events WHERE blob IS NOT NULL AND "
                             "cls IN ('conclusive_success','conclusive_failure')"):
            protected.add(row["blob"])
        c.close()
    cutoff = time.time() - keep_days * 86400
    drop, gz, keep = [], [], 0
    total_before = 0
    for p in (rundir / cfg["logging"].get("blobs", "blobs")).rglob("*"):
        if not p.is_file():
            continue
        sha = p.name.split(".")[0]
        total_before += p.stat().st_size
        if sha in protected:
            keep += 1
            if p.suffix == ".bin" and p.stat().st_size > int(
                    cfg["logging"].get("blob_gzip_over", 262144)):
                gz.append(p)
            continue
        if p.stat().st_mtime < cutoff:
            drop.append(p)
        else:
            keep += 1
    return {"drop": drop, "gzip": gz, "kept": keep, "protected": len(protected),
            "bytes_before": total_before,
            "bytes_freed": sum(p.stat().st_size for p in drop)}


def apply(rundir: Path | str, keep_days: int | None = None) -> dict:
    p = plan(rundir, keep_days)
    for f in p["drop"]:
        try:
            f.unlink()
        except Exception:
            pass
    for f in p["gzip"]:
        try:
            raw = f.read_bytes()
            with gzip.open(f.with_suffix(".gz"), "wb") as fh:
                fh.write(raw)
            f.unlink()
        except Exception:
            pass
    return p
