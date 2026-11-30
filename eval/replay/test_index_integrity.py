#!/usr/bin/env python3
"""The index must be a faithful, rebuildable view of events.jsonl.

Three defects found on 2026-12-01 are pinned here:

1. Only the hook upserted, so every event written by the critic, the watchers or
   the CLI reached the index only when somebody ran `redcat reindex`. The critic
   builds its digest from the index, so it could not see its own prior verdicts
   while its role prompt told it not to repeat itself.
2. Nothing compared the log to the index, so silent drift was undetectable.
3. `reindex` deleted the database and rebuilt it from events — and findings were
   written straight to the table, not as events, so rebuilding DESTROYED them.
   The architecture says events.jsonl is the only durable truth; it had to become
   true.
"""
import sqlite3
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import config, events, index

fails = []


def chk(name, got, want):
    ok = got == want
    print(f"{'ok ' if ok else 'FAIL'} {name:52} {got!r} (want {want!r})")
    if not ok:
        fails.append(name)


def fresh():
    cfg = config.resolve("ctf")
    d = Path(tempfile.mkdtemp())
    (d / "logs").mkdir(parents=True)
    config.freeze(cfg, d / "config.json")
    return d, cfg


# 1. a sidecar-style event is indexed the moment it is appended
d, cfg = fresh()
log = events.Log(d, cfg)
log.append("verdict.critic", tick=1, text="on what evidence is H1 refuted?")
log.append("note", actor="operator", text="try the gitea instance on 3000")
log.append("tool.post", tool="Bash", command="nmap 10.0.0.1",
           cls="conclusive_success", surfaces=["scan"], index_text="22/tcp open ssh")
v = index.verify(d, cfg)
chk("sidecar events indexed without a reindex", v["in_sync"], True)
chk("all three events present", v["indexed"], 3)

c = index.connect(d / cfg["logging"]["index"])
chk("critic verdict is full-text searchable",
    bool(index.search(c, '"refuted"')), True)
chk("operator note is full-text searchable",
    bool(index.search(c, '"gitea"')), True)
chk("tool output is full-text searchable",
    bool(index.search(c, '"22/tcp"')), True)
c.close()

# 2. drift is detected and repaired incrementally
c = sqlite3.connect(d / cfg["logging"]["index"])
c.execute("DELETE FROM events WHERE seq=2")
c.commit()
c.close()
v = index.verify(d, cfg)
chk("drift is detected", v["in_sync"], False)
chk("drift names the missing seq", v["missing"], [2])
chk("sync repairs only what is missing", index.sync(d, cfg), 1)
chk("in sync after repair", index.verify(d, cfg)["in_sync"], True)

# 3. a finding survives a full rebuild
d2, cfg2 = fresh()
log2 = events.Log(d2, cfg2)
ev = log2.append("tool.post", tool="Bash", command="sqlmap -u http://x/?id=1",
                 cls="conclusive_success", index_text="parameter 'id' is vulnerable")
rec = {"id": "F1", "ts": "2026-12-01T00:00:00Z", "type": "sqli", "target": "10.0.0.5",
       "surface": "web", "severity": "high", "confidence": "confirmed",
       "title": "SQLi in id", "detail": "", "evidence": str(ev["seq"]),
       "repro": "curl ...", "verified_by": "", "remediation": "parameterize"}
log2.append("finding", finding=rec, index_text="SQLi in id")
c = index.connect(d2 / cfg2["logging"]["index"])
index.upsert_finding(c, rec)
c.commit()
chk("finding recorded", c.execute("SELECT COUNT(*) FROM findings").fetchone()[0], 1)
c.close()
index.reindex(d2, cfg2)
c = index.connect(d2 / cfg2["logging"]["index"])
chk("finding SURVIVES reindex", c.execute("SELECT COUNT(*) FROM findings").fetchone()[0], 1)
row = c.execute("SELECT evidence,severity FROM findings WHERE id='F1'").fetchone()
chk("finding keeps its evidence chain", (row[0], row[1]), (str(ev["seq"]), "high"))
c.close()

# 4. the index really is rebuildable from the log alone
(d2 / cfg2["logging"]["index"]).unlink()
n = index.reindex(d2, cfg2)
c = index.connect(d2 / cfg2["logging"]["index"])
chk("index rebuilt from a deleted file", n, 2)
chk("findings rebuilt too", c.execute("SELECT COUNT(*) FROM findings").fetchone()[0], 1)
c.close()

print()
if fails:
    print(f"{len(fails)} FAILED: {', '.join(fails)}")
    sys.exit(1)
print("all index-integrity cases pass")
