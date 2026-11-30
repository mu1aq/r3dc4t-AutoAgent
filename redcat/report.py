"""The deliverable. A finding without evidence event ids cannot appear here —
that constraint is the whole mechanism: unverified claims die at the schema,
not in a paragraph of prose asking the model to be careful.
"""
from __future__ import annotations

import time
from pathlib import Path

from . import config, engagement as E, index, objective

SEV_ORDER = {"critical": 0, "high": 1, "medium": 2, "low": 3, "info": 4}


def render(rundir: Path | str, out: Path | None = None) -> Path:
    rundir = Path(rundir)
    cfg = config.load_frozen(rundir)
    eng = E.load(rundir)
    db = rundir / cfg["logging"]["index"]
    c = index.connect(db)
    rows = [dict(r) for r in c.execute("SELECT * FROM findings").fetchall()]
    rows.sort(key=lambda r: SEV_ORDER.get(r["severity"], 9))
    m = index.metrics(c)
    obj = objective.status(rundir, cfg)
    arts = [dict(r) for r in c.execute(
        "SELECT * FROM artifacts WHERE removed=0").fetchall()]

    a = eng.get("authorization", {})
    L: list[str] = []
    agent = cfg.get("meta", {}).get("name", "redcat")
    L.append(f"# {eng.get('engagement', {}).get('name', rundir.name)} — engagement report")
    L.append(f"_prepared by {agent} ({cfg.get('meta', {}).get('lineage', '')})_")
    L.append("")
    L.append(f"_generated {time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime())}_")
    L.append("")
    L.append("## Authorization")
    if not cfg.get("safety", {}).get("require_authorization", True):
        L.append(f"_Profile `{cfg['profile']['name']}` is a lab profile: no client "
                 f"authorization record is required or recorded._")
    else:
        L.append(f"- client: {a.get('client') or '(none recorded)'}")
        L.append(f"- authorized by: {a.get('authorized_by') or '(none recorded)'}")
        L.append(f"- reference: {a.get('reference') or '-'}")
        L.append(f"- window: {a.get('window', {}).get('start','?')} .. "
                 f"{a.get('window', {}).get('end','?')}")
    L.append("")
    L.append("## Scope")
    s = eng.get("scope", {})
    L.append(f"- allowed: {', '.join(s.get('allow', [])) or '(none)'}")
    L.append(f"- excluded: {', '.join(s.get('deny', [])) or '(none)'}")
    if eng.get("rules", {}).get("notes"):
        L.append(f"- rules: {eng['rules']['notes']}")
    L.append("")
    L.append("## Outcome")
    L.append(f"- objective ({obj['kind']}): "
             f"{'MET' if obj['done'] else 'NOT met'} — need {obj['need']}, have {obj['have']}")
    L.append(f"- actions executed: {m['actions']}")
    L.append(f"- findings: {m['findings']}")
    L.append(f"- inconclusive ratio: {m['inconclusive_ratio']}")
    L.append("")
    L.append("## Findings")
    if not rows:
        L.append("_No findings were recorded with evidence._")
    for r in rows:
        L.append(f"### [{r['severity'].upper()}] {r['title'] or r['id']}  ({r['id']})")
        L.append(f"- type: {r['type']}   confidence: {r['confidence']}")
        L.append(f"- affected: {r['target'] or '-'}   surface: {r['surface'] or '-'}")
        if r["detail"]:
            L.append("")
            L.append(r["detail"])
        if r["repro"]:
            L.append("")
            L.append("**Reproduction**")
            L.append("```")
            L.append(r["repro"])
            L.append("```")
        L.append("")
        L.append("**Evidence** (immutable event records — see logs/events.jsonl)")
        for seq in str(r["evidence"] or "").split(","):
            seq = seq.strip()
            if not seq.isdigit():
                continue
            ev = c.execute("SELECT ts,kind,command,cls,reason,blob FROM events WHERE seq=?",
                           (int(seq),)).fetchone()
            if ev:
                label = (f"{ev['cls']}/{ev['reason']}" if ev["cls"]
                         else ("request sent" if ev["kind"] == "tool.pre" else ev["kind"]))
                L.append(f"- `#{seq}` {ev['ts']} [{label}] "
                         f"`{(ev['command'] or '')[:120]}`")
        if r["remediation"]:
            L.append("")
            L.append(f"**Remediation** — {r['remediation']}")
        L.append("")
    L.append("## Artifacts left on target hosts")
    if not arts:
        L.append("_None tracked._")
    for x in arts:
        L.append(f"- `{x['host']}`: `{x['path']}` (via {x['how']})")
    L.append("")
    L.append("## Reproducibility")
    L.append(f"- every action and full result: `logs/events.jsonl` + `blobs/`")
    L.append(f"- queryable index: `{cfg['logging']['index']}` (rebuild: `redcat reindex`)")
    L.append(f"- frozen configuration: `config.json`")
    c.close()
    out = out or (rundir / "report.md")
    out.write_text("\n".join(L) + "\n")
    return out
