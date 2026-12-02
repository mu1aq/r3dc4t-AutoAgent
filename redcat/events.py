"""One append-only event stream + a content-addressed blob store.

redcat4 had eight parallel log streams (tools.jsonl, conv.jsonl, raw/*.out,
supervisor.jsonl, auditor.jsonl, session.log, guard.log, flag_submit.log) and
221 undeduped result files per run; runs/ reached 2.5 GB with a single run at
1.1 GB, and nothing indexed any of it. Here: events.jsonl is the durable truth,
blobs/ is deduped by sha256, and index.db is a derived view you may delete.
"""
from __future__ import annotations

import gzip
import hashlib
import json
import os
import time
from pathlib import Path

SCHEMA = 1

KINDS = (
    "tool.pre", "tool.post", "flag", "finding", "artifact.written",
    "verdict.critic", "debate.open", "debate.turn", "debate.close",
    "guard.warn", "guard.block", "guard.freeze", "guard.park", "guard.replan",
    "guard.contradiction",
    "objective.met", "note", "run.start",
    "run.stop", "health",
)


def utc() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


class Log:
    def __init__(self, rundir: Path | str, cfg: dict | None = None):
        self.dir = Path(rundir)
        cfg = cfg or {}
        lg = cfg.get("logging", {})
        self.path = self.dir / lg.get("events", "logs/events.jsonl")
        self.blobs = self.dir / lg.get("blobs", "blobs")
        self.index_rel = lg.get("index", "logs/index.db")
        self.inline_max = int(lg.get("blob_inline_max", 4096))
        self.gzip_over = int(lg.get("blob_gzip_over", 262144))
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.blobs.mkdir(parents=True, exist_ok=True)

    # ── blob store ────────────────────────────────────────────────────────────
    def put_blob(self, data: str | bytes) -> tuple[str, int]:
        """-> (sha256, bytes). Identical output is stored once, however often it recurs."""
        raw = data.encode("utf-8", "replace") if isinstance(data, str) else data
        h = hashlib.sha256(raw).hexdigest()
        sub = self.blobs / h[:2]
        sub.mkdir(exist_ok=True)
        gz = len(raw) > self.gzip_over
        p = sub / (h + (".gz" if gz else ".bin"))
        if not p.exists():
            tmp = p.with_suffix(p.suffix + ".tmp")
            if gz:
                with gzip.open(tmp, "wb") as fh:
                    fh.write(raw)
            else:
                tmp.write_bytes(raw)
            os.replace(tmp, p)
        return h, len(raw)

    def get_blob(self, sha: str) -> bytes:
        sub = self.blobs / sha[:2]
        for name in (sha + ".bin", sha + ".gz"):
            p = sub / name
            if p.exists():
                return gzip.open(p, "rb").read() if name.endswith(".gz") else p.read_bytes()
        return b""

    # ── append ────────────────────────────────────────────────────────────────
    def _next_seq(self) -> int:
        c = self.dir / "logs/.seq"
        try:
            n = int(c.read_text().strip()) + 1
        except Exception:
            n = self._count() + 1
        c.write_text(str(n))
        return n

    def _count(self) -> int:
        if not self.path.exists():
            return 0
        with open(self.path, "rb") as fh:
            return sum(1 for _ in fh)

    def append(self, kind: str, index_text: str = "", **fields) -> dict:
        """Append to the durable log AND index it.

        The upsert lives here, not in the hook, because the hook was the only
        caller that did it: events written by the critic, the watchers and the CLI
        reached the index only when somebody ran `redcat reindex`. The critic reads
        its digest from the index, so it could not see its own previous verdicts —
        and prompt/roles/critic.md tells it not to repeat itself.

        jsonl is the durable truth and is written first. The index is derived, so a
        failure here is swallowed and left for `index.sync()` to repair; what is no
        longer acceptable is nobody noticing, which `index.verify()` now covers.
        """
        ev = {"v": SCHEMA, "seq": self._next_seq(), "ts": utc(), "kind": kind}
        ev.update({k: v for k, v in fields.items() if v is not None})
        with open(self.path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(ev, ensure_ascii=False, separators=(",", ":")) + "\n")
        try:
            from . import index as _index
            c = _index.connect(self.dir / self.index_rel)
            _index.upsert_event(c, ev, index_text or str(ev.get("result") or ""))
            c.commit()
            c.close()
        except Exception:
            pass
        return ev

    def read(self, kinds: tuple[str, ...] | None = None):
        if not self.path.exists():
            return
        with open(self.path, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    ev = json.loads(line)
                except Exception:
                    continue
                if kinds is None or ev.get("kind") in kinds:
                    yield ev
