"""The deliverable. A finding without evidence event ids cannot appear here —
that constraint is the whole mechanism: unverified claims die at the schema,
not in a paragraph of prose asking the model to be careful.
"""
from __future__ import annotations

import time
from pathlib import Path

from . import config, engagement as E, index, objective

SEV_ORDER = {"critical": 0, "high": 1, "medium": 2, "low": 3, "info": 4}


def _authorization(eng: dict, cfg: dict) -> list[str]:
    a = eng.get("authorization", {})
    L = ["## Authorization"]
    if not cfg.get("safety", {}).get("require_authorization", True):
        L.append(f"_Profile `{cfg['profile']['name']}` is a lab profile: no client "
                 f"authorization record is required or recorded._")
        return L
    L.append(f"- client: {a.get('client') or '(none recorded)'}")
    L.append(f"- authorized by: {a.get('authorized_by') or '(none recorded)'}")
    L.append(f"- reference: {a.get('reference') or '-'}")
    L.append(f"- window: {a.get('window', {}).get('start','?')} .. "
             f"{a.get('window', {}).get('end','?')}")
    return L


def _scope(eng: dict) -> list[str]:
    s = eng.get("scope", {})
    L = ["## Scope",
         f"- allowed: {', '.join(s.get('allow', [])) or '(none)'}",
         f"- excluded: {', '.join(s.get('deny', [])) or '(none)'}"]
    if eng.get("rules", {}).get("notes"):
        L.append(f"- rules: {eng['rules']['notes']}")
    return L


def _outcome(obj: dict, m: dict) -> list[str]:
    return ["## Outcome",
            f"- objective ({obj['kind']}): "
            f"{'MET' if obj['done'] else 'NOT met'} — need {obj['need']}, "
            f"have {obj['have']}",
            f"- actions executed: {m['actions']}",
            f"- findings: {m['findings']}",
            f"- inconclusive ratio: {m['inconclusive_ratio']}"]


def _finding(c, r: dict) -> list[str]:
    """One finding, with its evidence resolved from the event log.

    The evidence ids are the point: a reader can re-derive the claim from
    logs/events.jsonl rather than take the prose on trust.
    """
    L = [f"### [{r['severity'].upper()}] {r['title'] or r['id']}  ({r['id']})",
         f"- type: {r['type']}   confidence: {r['confidence']}",
         f"- affected: {r['target'] or '-'}   surface: {r['surface'] or '-'}"]
    if r["detail"]:
        L += ["", r["detail"]]
    if r["repro"]:
        L += ["", "**Reproduction**", "```", r["repro"], "```"]
    L += ["", "**Evidence** (immutable event records — see logs/events.jsonl)"]
    for seq in str(r["evidence"] or "").split(","):
        seq = seq.strip()
        if not seq.isdigit():
            continue
        ev = c.execute("SELECT ts,kind,command,cls,reason FROM events WHERE seq=?",
                       (int(seq),)).fetchone()
        if ev:
            label = (f"{ev['cls']}/{ev['reason']}" if ev["cls"]
                     else ("request sent" if ev["kind"] == "tool.pre" else ev["kind"]))
            L.append(f"- `#{seq}` {ev['ts']} [{label}] "
                     f"`{(ev['command'] or '')[:120]}`")
    if r["remediation"]:
        L += ["", f"**Remediation** — {r['remediation']}"]
    return L + [""]


def render(rundir: Path | str, out: Path | None = None) -> Path:
    rundir = Path(rundir)
    cfg = config.load_frozen(rundir)
    eng = E.load(rundir)
    c = index.connect(rundir / cfg["logging"]["index"])
    rows = sorted((dict(r) for r in c.execute("SELECT * FROM findings")),
                  key=lambda r: SEV_ORDER.get(r["severity"], 9))
    m = index.metrics(c)
    obj = objective.status(rundir, cfg)
    arts = [dict(r) for r in c.execute("SELECT * FROM artifacts WHERE removed=0")]
    agent = cfg.get("meta", {}).get("name", "redcat")

    L = [f"# {eng.get('engagement', {}).get('name', rundir.name)} — engagement report",
         f"_prepared by {agent} ({cfg.get('meta', {}).get('lineage', '')})_", "",
         f"_generated {time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime())}_", ""]
    L += _authorization(eng, cfg) + [""]
    L += _scope(eng) + [""]
    L += _outcome(obj, m) + [""]
    L.append("## Findings")
    if not rows:
        L.append("_No findings were recorded with evidence._")
    for r in rows:
        L += _finding(c, r)
    L.append("## Artifacts left on target hosts")
    if not arts:
        L.append("_None tracked._")
    for x in arts:
        L.append(f"- `{x['host']}`: `{x['path']}` (via {x['how']})")
    L += ["", "## Reproducibility",
          "- every action and full result: `logs/events.jsonl` + `blobs/`",
          f"- queryable index: `{cfg['logging']['index']}` (rebuild: `redcat reindex`)",
          "- frozen configuration: `config.json`"]
    c.close()
    out = out or (rundir / "report.md")
    out.write_text("\n".join(L) + "\n")
    return out
