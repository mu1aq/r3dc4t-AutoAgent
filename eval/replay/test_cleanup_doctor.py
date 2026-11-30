#!/usr/bin/env python3
"""cleanup and doctor — the two modules the audit found with no test at all.

cleanup produces the removal list an operator owes a client; doctor is the handoff
gate. Neither being covered meant a silent break would surface during an engagement.
"""
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import cleanup, config, doctor, events, index

fails = []


def chk(name, got, want):
    ok = got == want
    print(f"{'ok ' if ok else 'FAIL'} {name:52} {got!r} (want {want!r})")
    if not ok:
        fails.append(name)


# ── cleanup ──────────────────────────────────────────────────────────────────
cfg = config.resolve("pentest-internal")
d = Path(tempfile.mkdtemp())
(d / "logs").mkdir(parents=True)
config.freeze(cfg, d / "config.json")
chk("no artifacts -> empty plan", cleanup.plan(d), [])

log = events.Log(d, cfg)
log.append("artifact.written", host="10.0.0.15", path="/tmp/lin.sh", how="Bash")
log.append("artifact.written", host="10.0.0.15", path="/dev/shm/x", how="Bash")
log.append("tool.post", tool="Bash", command="id", cls="conclusive_success")
rows = cleanup.plan(d)
chk("every written artifact is listed", len(rows), 2)
chk("the host is carried", {r["host"] for r in rows}, {"10.0.0.15"})
chk("a removal command is suggested",
    all("rm -f" in r["suggest"] for r in rows), True)
chk("the path appears in the suggestion",
    "/tmp/lin.sh" in [r["suggest"] for r in rows][0] or
    "/tmp/lin.sh" in [r["suggest"] for r in rows][1], True)
c = index.connect(d / cfg["logging"]["index"])
chk("the plan is persisted for the report",
    c.execute("SELECT COUNT(*) FROM artifacts").fetchone()[0], 2)
c.close()
chk("plan is idempotent", len(cleanup.plan(d)), 2)

# a tool call is not an artifact
d2 = Path(tempfile.mkdtemp())
(d2 / "logs").mkdir(parents=True)
config.freeze(cfg, d2 / "config.json")
events.Log(d2, cfg).append("tool.post", tool="Bash", command="curl http://x/ -o /tmp/y",
                           cls="conclusive_success")
chk("only artifact.written events count", cleanup.plan(d2), [])

# ── doctor ───────────────────────────────────────────────────────────────────
rows = doctor.run(config.resolve(), ROOT)
sev = {s for s, _, _ in rows}
chk("doctor returns only the three severities", sev <= {"ok", "degraded", "blocker"}, True)
chk("doctor probes a sizeable dependency set", len(rows) >= 20, True)
names = {w for _, w, _ in rows}
for must in ("claude", "python3", "sqlite3", "hook allows in-scope",
             "hook blocks out-of-scope", "event index in sync"):
    chk(f"doctor checks {must!r}", must in names, True)
chk("every row carries a detail string",
    all(isinstance(dt, str) for _, _, dt in rows), True)
chk("an optional dependency says what is lost",
    any("loses:" in dt for s, _, dt in rows if s == "degraded")
    or not any(s == "degraded" for s, _, _ in rows), True)

print()
if fails:
    print(f"{len(fails)} FAILED: {', '.join(fails)}")
    sys.exit(1)
print("all cleanup/doctor cases pass")
