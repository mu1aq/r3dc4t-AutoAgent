#!/usr/bin/env python3
"""The deliverable, and the line between a proven finding and a reasoned one.

Two properties matter and both are structural, not stylistic:
  * a FINDING cannot exist without evidence event ids;
  * an ASSESSMENT -- reasoned, nothing demonstrating it -- is recordable, carries its
    argument, and is NEVER rendered as, counted among, or sorted with the findings.

The second exists because reasoning can reach a correct conclusion before anything
proves it. Discarding that loses a real lead; mixing it into the findings would
destroy the only guarantee the report makes.
"""
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import config, engagement as E, events, index, report  # noqa: E402

PASS = FAIL = 0


def chk(label, got, want):
    global PASS, FAIL
    if got == want:
        PASS += 1
    else:
        FAIL += 1
        print(f"  FAIL {label}: want {want!r}, got {got!r}")


r = Path(tempfile.mkdtemp())
(r / "config").symlink_to(ROOT / "config")
cfg = config.resolve("ctf")
d = E.create("t-report", "ctf", ["10.0.0.5"], r)
td = E.scaffold_target(d, {"name": "t-rep", "ip": "10.0.0.5"}, cfg, r)

log = events.Log(td, cfg)
log.append("tool.post", tool="Bash", command="curl -s http://10.0.0.5/api?id=1'",
           cls="conclusive_success", reason="sql error surfaced", surfaces=["web"])
log.append("tool.post", tool="Bash", command="nmap -p445 10.0.0.5",
           cls="inconclusive", reason="filtered", surfaces=["smb"])
c = index.connect(td / cfg["logging"]["index"])
index.reindex(td, cfg)
c = index.connect(td / cfg["logging"]["index"])

proven = {"id": "F1", "ts": "2026-12-02T00:00:00Z", "type": "sqli", "target": "10.0.0.5",
          "surface": "web", "severity": "high", "confidence": "confirmed",
          "title": "SQL injection in id", "detail": "", "evidence": "1", "repro": "curl ...",
          "verified_by": "verifier", "remediation": "parameterize the query",
          "claim_kind": "finding", "rationale": ""}
reasoned = {"id": "A1", "ts": "2026-12-02T00:00:00Z", "type": "design", "target": "10.0.0.5",
            "surface": "smb", "severity": "critical", "confidence": "suspected",
            "title": "SMB likely allows null sessions", "detail": "", "evidence": "",
            "repro": "", "verified_by": "", "remediation": "disable null sessions",
            "claim_kind": "assessment",
            "rationale": "445 is filtered from here, but the host advertises a domain "
                         "role in its TLS certificate and the web app leaks a UNC path, "
                         "so the service is present and reachable internally."}
for rec in (proven, reasoned):
    index.upsert_finding(c, rec)
c.commit()

chk("assessment stored with its kind",
    c.execute("SELECT claim_kind FROM findings WHERE id='A1'").fetchone()["claim_kind"],
    "assessment")
chk("a reindexed db keeps both rows",
    c.execute("SELECT COUNT(*) n FROM findings").fetchone()["n"], 2)

out = report.render(td)
body = out.read_text()

# the two sections are distinct, and the assessment is in neither the wrong one
f_at = body.index("## Findings")
a_at = body.index("## Assessments")
chk("findings come before assessments", f_at < a_at, True)
chk("the proven finding is in the findings section",
    f_at < body.index("F1") < a_at, True)
chk("the assessment is below the assessments heading", body.index("A1") > a_at, True)
chk("an assessment is marked NOT DEMONSTRATED", "NOT DEMONSTRATED" in body, True)
chk("its argument is printed", "leaks a UNC path" in body, True)
chk("the section warns before it lists", "no evidence behind it" in body, True)

# the counts must not merge
chk("assessments are not counted as findings",
    "- findings (evidence-backed): 1" in body, True)
chk("assessments are counted separately",
    "- assessments (reasoned, unproven): 1" in body, True)

# a critical ASSESSMENT must not drive the summary's worst-severity claim
chk("summary severity comes from findings only", "rated **high**" in body, True)

# the deliverable sections a reader acts on
for sec in ("## Summary", "## Authorization", "## Scope", "## Outcome",
            "## How access was obtained", "## Coverage and limitations",
            "## Remediation summary", "## Artifacts left on target hosts",
            "## Reproducibility"):
    chk(f"report has {sec!r}", sec in body, True)

chk("the access chain cites the event", "`#1`" in body, True)
chk("coverage shows a surface that never concluded", "| smb |" in body, True)
chk("remediation is prioritised", "| 1 | high |" in body, True)

c.close()
print(f"report: {PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
