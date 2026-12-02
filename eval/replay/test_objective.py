#!/usr/bin/env python3
"""What "done" means. Untested until now, which was the worst coverage gap:
tier 1 is scored on "solved", `core/run_loop.sh` kills the solver on
objective.complete(), and the provider stops a paid lab machine on it.

The property that matters most is the third block: a flag that was CAPTURED but
not ACCEPTED must not read as solved. redcat4 learned this the hard way — a
mis-written flags.txt repeating one value was accepted by the API as a false win,
which is why its flag watcher gained an integrity guard.
"""
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import config, events, index, objective

fails = []


def chk(name, got, want):
    ok = got == want
    print(f"{'ok ' if ok else 'FAIL'} {name:56} {got!r} (want {want!r})")
    if not ok:
        fails.append(name)


def mk(profile="htb-box", **over):
    cfg = config.resolve(profile)
    for sec, body in over.items():
        cfg.setdefault(sec, {}).update(body)
    d = Path(tempfile.mkdtemp())
    (d / "logs").mkdir(parents=True)
    config.freeze(cfg, d / "config.json")
    return d, cfg


U = "a" * 32
R = "b" * 32

# ── flags, no provider: presence is the only available signal ────────────────
d, cfg = mk()
chk("no flags file -> not done", objective.complete(d, cfg), False)
(d / "flags.txt").write_text(f"user={U}\n")
chk("one of two flags -> not done", objective.complete(d, cfg), False)
st = objective.status(d, cfg)
chk("status reports what is held", (st["need"], st["have"]), (["user", "root"], ["user"]))
(d / "flags.txt").write_text(f"user={U}\nroot={R}\n")
chk("both flags, no provider -> done", objective.complete(d, cfg), True)

# ── flags with a provider: ACCEPTED is required, not merely captured ─────────
d2, cfg2 = mk()
(d2 / "flags.txt").write_text(f"user={U}\nroot={R}\n")
(d2 / "logs/.has_provider").write_text("1")
chk("captured but none accepted -> NOT done", objective.complete(d2, cfg2), False)
(d2 / "logs/.accepted").write_text("user")
chk("one accepted -> still not done", objective.complete(d2, cfg2), False)
(d2 / "logs/.accepted").write_text("user root")
chk("both accepted -> done", objective.complete(d2, cfg2), True)

# ── parsing is forgiving about shape but not about content ───────────────────
d3, cfg3 = mk()
(d3 / "logs/.has_provider").write_text("1")
(d3 / "logs/.accepted").write_text("user root")
(d3 / "flags.txt").write_text(f"  USER = {U} \nroot={R}\n# a comment\n")
chk("whitespace and case in keys are tolerated", objective.complete(d3, cfg3), True)
d4, cfg4 = mk()
(d4 / "flags.txt").write_text("user=\nroot=\n")
chk("empty values are not a solve", objective.complete(d4, cfg4), False)

# ── a custom flag roster (what a Pro Lab would need) ────────────────────────
d5, cfg5 = mk(objective={"require": ["flag1", "flag2", "flag3"]})
(d5 / "flags.txt").write_text(f"flag1={U}\nflag2={R}\n")
chk("2 of 3 roster flags -> not done", objective.complete(d5, cfg5), False)
(d5 / "flags.txt").write_text(f"flag1={U}\nflag2={R}\nflag3={U}\n")
chk("full roster -> done", objective.complete(d5, cfg5), True)

# ── access objective ────────────────────────────────────────────────────────
d6, cfg6 = mk(profile="pentest-internal")
d6_cfg = dict(cfg6)
d6_cfg["profile"] = dict(cfg6["profile"], objective="access")
d6_cfg["objective"] = {"require_access": ["DA on acme.local", "root on 10.0.0.15"]}
config.freeze(d6_cfg, d6 / "config.json")
chk("access: nothing proven -> not done", objective.complete(d6, d6_cfg), False)
# Writing it in worldmodel.md is NOT proof. This was a substring search, so the
# sentence "no root on 10.0.0.15" satisfied a requirement for "root on 10.0.0.15":
# a false win decided by the agent's own prose about itself.
(d6 / "worldmodel.md").write_text(
    "## Access held\n- DA on acme.local\n- root on 10.0.0.15 via pkexec\n")
chk("access: prose is not proof", objective.complete(d6, d6_cfg), False)
(d6 / "worldmodel.md").write_text("- no root on 10.0.0.15, pkexec is patched\n")
chk("access: a NEGATIVE sentence is not proof either",
    objective.complete(d6, d6_cfg), False)
# An evidence-backed finding is. Same bar as every other claim in the report.
log6 = events.Log(d6, d6_cfg)
e6 = log6.append("tool.post", tool="Bash", command="pkexec", cls="conclusive_success")
index.reindex(d6, d6_cfg)
for title in ("DA on acme.local", "root on 10.0.0.15 via pkexec"):
    log6.append("finding", finding={
        "id": "F" + title[:4].strip().replace(" ", ""), "type": "privesc",
        "target": "10.0.0.15", "surface": "privesc", "severity": "high",
        "confidence": "confirmed", "title": title, "detail": title,
        "evidence": [e6["seq"]], "claim_kind": "finding"})
index.reindex(d6, d6_cfg)
chk("access: an evidence-backed finding IS proof",
    objective.complete(d6, d6_cfg), True)

# ── report objective: evidence-backed findings, counted from the index ──────
d7, cfg7 = mk(profile="pentest-internal")
chk("report: no findings -> not done", objective.complete(d7, cfg7), False)
log = events.Log(d7, cfg7)
ev = log.append("tool.post", tool="Bash", command="sqlmap -u x", cls="conclusive_success")
rec = {"id": "F1", "ts": "2026-12-01T00:00:00Z", "type": "sqli", "target": "10.0.0.5",
       "surface": "web", "severity": "high", "confidence": "confirmed",
       "title": "SQLi", "detail": "", "evidence": str(ev["seq"]), "repro": "",
       "verified_by": "", "remediation": ""}
log.append("finding", finding=rec)
c = index.connect(d7 / cfg7["logging"]["index"])
index.upsert_finding(c, rec)
c.commit()
c.close()
chk("report: one evidence-backed finding -> done", objective.complete(d7, cfg7), True)

# ── a missing index must not crash the done-check ────────────────────────────
d8, cfg8 = mk(profile="pentest-internal")
chk("report: missing index -> not done, no crash", objective.complete(d8, cfg8), False)

# ── status always answers the four fields callers rely on ───────────────────
for name, (dd, cc) in {"flags": (d, cfg), "report": (d7, cfg7)}.items():
    stx = objective.status(dd, cc)
    chk(f"status({name}) has kind/need/have/done",
        sorted(k for k in ("kind", "need", "have", "done") if k in stx),
        ["done", "have", "kind", "need"])

print()
if fails:
    print(f"{len(fails)} FAILED: {', '.join(fails)}")
    sys.exit(1)
print("all objective cases pass")
