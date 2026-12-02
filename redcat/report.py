"""The deliverable.

A FINDING without evidence event ids cannot appear as a finding -- that constraint is
the whole mechanism: unverified claims die at the schema, not in a paragraph of prose
asking the model to be careful. An ASSESSMENT is the other half: reasoning can reach a
correct conclusion before anything demonstrates it, and discarding that loses real
signal. So an assessment is reportable, carries the argument that supports it, and is
rendered in its own section under its own heading, never mixed into the findings or
counted among them.

What makes this a deliverable rather than a dump: a reader who was not here gets the
answer first (summary, severity counts, whether the objective was met), then the
narrative of how access was obtained, then each claim with a chain they can re-derive
from the log, then what was NOT tested, then what to fix in what order, then the
ledger of everything left on their hosts.
"""
from __future__ import annotations

import time
from pathlib import Path

from . import config, engagement as E, index, objective, state

SEV_ORDER = {"critical": 0, "high": 1, "medium": 2, "low": 3, "info": 4}
SEVS = ("critical", "high", "medium", "low", "info")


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


def _has_col(c, name: str) -> bool:
    return any(r[1] == name for r in c.execute("PRAGMA table_info(events)"))


def _scope(eng: dict, derived: list | None = None) -> list[str]:
    s = eng.get("scope", {})
    L = ["## Scope",
         f"- allowed: {', '.join(s.get('allow', [])) or '(none)'}",
         f"- excluded: {', '.join(s.get('deny', [])) or '(none)'}"]
    if derived:
        # Ranges nobody wrote down. An engagement pivots more than once and the
        # far side of each hop is created at run time, so this is the only place a
        # reader learns which networks were entered by DERIVATION rather than by
        # the allow list they agreed to. It belongs beside the scope, not in a log.
        L += [f"- entered by derivation (routed through a tunnel this engagement "
              f"opened): {', '.join(derived)}",
              "  Each was admitted because it is a private range reachable only "
              "through an interface this run created. If any of these is outside "
              "what was authorised, say so: the finding stands, the access does "
              "not."]
    if eng.get("rules", {}).get("notes"):
        L.append(f"- rules: {eng['rules']['notes']}")
    return L


def _summary(eng: dict, obj: dict, m: dict, findings: list, assess: list,
             window: tuple) -> list[str]:
    """The answer, first. A reader who stops after this section should still know
    what happened, how bad it is, and whether the engagement met its objective."""
    counts = {s: sum(1 for r in findings if r["severity"] == s) for s in SEVS}
    worst = next((s for s in SEVS if counts[s]), None)
    name = eng.get("engagement", {}).get("name", "this engagement")
    verdict = "MET" if obj["done"] else "NOT met"

    if findings:
        head = (f"{len(findings)} evidence-backed finding"
                f"{'s' if len(findings) != 1 else ''}"
                + (f", the most severe rated **{worst}**" if worst else ""))
    else:
        head = "no evidence-backed findings"

    L = ["## Summary", "",
         f"Testing against {name} produced {head}. "
         f"The engagement objective ({obj['kind']}) is **{verdict}**: "
         f"needed {obj['need']}, achieved {obj['have']}."]
    if assess:
        L.append(f"A further {len(assess)} claim"
                 f"{'s are' if len(assess) != 1 else ' is'} recorded as "
                 f"**assessments** -- reasoned from what was observed but not yet "
                 f"demonstrated. They are listed separately and should be treated as "
                 f"leads to confirm, not as proven results.")
    L += ["",
          "| severity | findings |", "|---|---|"]
    for s in SEVS:
        if counts[s]:
            L.append(f"| {s} | {counts[s]} |")
    if not findings:
        L.append("| _none_ | 0 |")
    if window[0]:
        L += ["", f"Activity window: {window[0]} .. {window[1]} "
                  f"({m['actions']} actions executed)."]
    return L


def _review(st: dict) -> list[str]:
    """Whether anything argued against this run's own conclusions.

    The critic used to die on a failed model call and the run carried on in
    silence; nothing downstream could tell a reviewed run from an unreviewed one,
    and a report is a claim about rigour as much as about findings. If review
    stopped, that goes at the top, not in a log nobody opens.
    """
    c = st.get("critic", {}) or {}
    if not c.get("unreviewed_since"):
        return []
    return ["> **This run was not fully reviewed.** The critic stopped at "
            f"{c['unreviewed_since']} ({c.get('unreviewed_reason', 'unknown reason')}). "
            "Every conclusion recorded after that time is the solver's own, with "
            "nothing having argued against it. Treat the findings below as "
            "unreviewed until a critic pass is re-run.", ""]


def _outcome(obj: dict, m: dict, n_find: int, n_assess: int) -> list[str]:
    return ["## Outcome",
            f"- objective ({obj['kind']}): "
            f"{'MET' if obj['done'] else 'NOT met'} - need {obj['need']}, "
            f"have {obj['have']}",
            f"- actions executed: {m['actions']}",
            f"- findings (evidence-backed): {n_find}",
            f"- assessments (reasoned, unproven): {n_assess}",
            f"- inconclusive ratio: {m['inconclusive_ratio']}",
            f"- reached ratio (the mechanism answered): {m.get('reached_ratio')}",
            f"- refutation ratio (it answered no): {m.get('refutation_ratio')}",
            f"- hypotheses: {m.get('hypotheses_opened')} opened, "
            f"{m.get('hypotheses_refuted')} refuted, {m.get('hypotheses_closed')} "
            f"closed (closure ratio {m.get('closure_ratio')})",
            f"- parallelism (mean calls in flight; 1.0 is serial): "
            f"{m.get('parallelism')}",
            f"- wasted-effort ratio: {m['wasted_effort_ratio']}"]


def _narrative(c, obj: dict) -> list[str]:
    """How access was actually obtained, in the order it happened.

    Built from the conclusive successes in the log rather than written by hand, so it
    cannot claim a step the evidence does not contain. This is the section a client
    reads to understand the chain; without it a report is a list of defects with no
    account of how they compose."""
    rows = c.execute("""SELECT seq, ts, command, reason, hyp FROM events
                        WHERE kind='tool.post' AND cls='conclusive_success'
                        ORDER BY seq""").fetchall()
    L = ["## How access was obtained", ""]
    if not rows:
        L.append("_No action in the log is classified as a conclusive success, so "
                 "there is no demonstrated access chain to describe._")
        return L
    L.append("Each step below is an action whose result the log classifies as a "
             "conclusive success. The event id is the record.")
    L.append("")
    for i, r in enumerate(rows, 1):
        why = f" -- {r['reason']}" if r["reason"] else ""
        hyp = f" [{r['hyp']}]" if r["hyp"] else ""
        L.append(f"{i}. `#{r['seq']}` {r['ts']}{hyp}{why}")
        L.append(f"   `{(r['command'] or '')[:160]}`")
    return L


def _claim(c, r: dict) -> list[str]:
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
    L += ["", "**Evidence** (immutable event records - see logs/events.jsonl)"]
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
    if r["verified_by"]:
        L.append(f"- independently verified by: {r['verified_by']}")
    if r["remediation"]:
        L += ["", f"**Remediation** - {r['remediation']}"]
    return L + [""]


def _assessment(r: dict) -> list[str]:
    """A reasoned claim with nothing demonstrating it. Rendered so it can never be
    mistaken for a finding: its own section, its own heading marker, and the argument
    printed in full."""
    L = [f"### [{r['severity'].upper()}] {r['title'] or r['id']}  ({r['id']}) "
         f"- NOT DEMONSTRATED",
         f"- type: {r['type']}   confidence: {r['confidence']}",
         f"- affected: {r['target'] or '-'}   surface: {r['surface'] or '-'}"]
    if r["detail"]:
        L += ["", r["detail"]]
    L += ["", "**Basis for the claim** (reasoning, not evidence)", "",
          r["rationale"] or "_none recorded_"]
    if r["remediation"]:
        L += ["", f"**If confirmed, remediation** - {r['remediation']}"]
    return L + [""]


def _coverage(c, cfg: dict) -> list[str]:
    """What was tested, and what reached a verdict -- so a reader knows the limits of
    the engagement. Effort alone misleads: redcat4 showed a surface hammered 97 times
    with no conclusive result as 'well tested'."""
    rows = index.surface_coverage(c)
    L = ["## Coverage and limitations", ""]
    if not rows:
        L.append("_No classified actions, so coverage cannot be stated._")
        return L
    # The negative result, stated as a claim rather than left for the reader to
    # infer from a table. On a target with no known answer this IS the deliverable,
    # and it is the one thing a count of findings cannot express.
    closed = [r["surface"] for r in rows
              if (r["wins"] or 0) + (r["refuted"] or 0)
              and r["surface"] not in ("local", "research", "other")]
    open_s = [r["surface"] for r in rows
              if not ((r["wins"] or 0) + (r["refuted"] or 0))
              and r["surface"] not in ("local", "research", "other")]
    L += ["### What this engagement can and cannot assert", ""]
    if closed:
        L.append(f"**Taken to a verdict** ({len(closed)}): " + ", ".join(sorted(closed))
                 + ". These surfaces answered — an absence of findings here is a "
                   "measured result, not an untested one.")
    else:
        L.append("**No surface reached a verdict.** Nothing below supports a claim "
                 "of absence.")
    L.append("")
    if open_s:
        L.append(f"**Touched but unresolved** ({len(open_s)}): "
                 + ", ".join(sorted(open_s))
                 + ". Effort was spent and the mechanism never answered. These are "
                   "NOT evidence of absence and should be retested or scoped out "
                   "explicitly.")
        L.append("")
    L += ["A surface with many calls and no conclusive result was reached but not "
          "resolved; it is not evidence of absence.", "",
          "| surface | actions | conclusive (success) | conclusive (refuted) | inconclusive |",
          "|---|---|---|---|---|"]
    for r in rows:
        L.append(f"| {r['surface']} | {r['calls']} | {r['wins'] or 0} | "
                 f"{r['refuted'] or 0} | {r['inconclusive'] or 0} |")
    try:
        labels = list((config.load_toml(
            Path(cfg['_resolved']['root']) / 'config/surfaces.toml')
        ).get('match', {}).values())
        flat = sorted({x for v in labels for x in ([v] if isinstance(v, str) else v)})
        g = index.gaps(c, flat)
        if g.get("untouched"):
            L += ["", f"**Never reached:** {', '.join(g['untouched'])}. "
                      f"These were not tested at all."]
        if g.get("effort_without_verdict"):
            L += ["", "**Reached but never conclusive:** "
                      f"{', '.join(g['effort_without_verdict'])}."]
    except Exception:
        pass
    return L


def _remediation(findings: list) -> list[str]:
    """What to fix, worst first. A client acts on this section; a report without it
    hands them a defect list and leaves the prioritising to them."""
    have = [r for r in findings if r["remediation"]]
    L = ["## Remediation summary", ""]
    if not have:
        L.append("_No remediation guidance was recorded with the findings._")
        return L
    L += ["| priority | severity | finding | action |", "|---|---|---|---|"]
    for i, r in enumerate(sorted(have, key=lambda x: SEV_ORDER.get(x["severity"], 9)), 1):
        L.append(f"| {i} | {r['severity']} | {r['title'] or r['id']} "
                 f"({r['id']}) | {r['remediation']} |")
    return L


def render(rundir: Path | str, out: Path | None = None) -> Path:
    rundir = Path(rundir)
    cfg = config.load_frozen(rundir)
    eng = E.load(rundir)
    c = index.connect(rundir / cfg["logging"]["index"])
    allrows = [dict(r) for r in c.execute("SELECT * FROM findings")]
    findings = sorted((r for r in allrows if r.get("claim_kind", "finding") != "assessment"),
                     key=lambda r: SEV_ORDER.get(r["severity"], 9))
    assess = sorted((r for r in allrows if r.get("claim_kind") == "assessment"),
                    key=lambda r: SEV_ORDER.get(r["severity"], 9))
    m = index.metrics(c)
    obj = objective.status(rundir, cfg)
    arts = [dict(r) for r in c.execute("SELECT * FROM artifacts WHERE removed=0")]
    agent = cfg.get("meta", {}).get("name", "redcat")
    w = c.execute("SELECT MIN(ts) a, MAX(ts) b FROM events WHERE kind='tool.post'").fetchone()
    window = (w["a"], w["b"]) if w else (None, None)

    L = [f"# {eng.get('engagement', {}).get('name', rundir.name)} - engagement report",
         f"_prepared by {agent} ({cfg.get('meta', {}).get('lineage', '')})_", "",
         f"_generated {time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime())}_", ""]
    L += _review(state.read(rundir))
    L += _summary(eng, obj, m, findings, assess, window) + [""]
    L += _authorization(eng, cfg) + [""]
    derived = [str(r["text"]).split(": ")[-1] for r in c.execute(
        "SELECT text FROM events WHERE kind='scope.pivot' ORDER BY seq")] \
        if _has_col(c, "text") else []
    L += _scope(eng, derived) + [""]
    L += _outcome(obj, m, len(findings), len(assess)) + [""]
    L += _narrative(c, obj) + [""]

    L.append("## Findings")
    L.append("")
    if not findings:
        L.append("_No findings were recorded with evidence._")
        L.append("")
    for r in findings:
        L += _claim(c, r)

    L.append("## Assessments - reasoned, not demonstrated")
    L.append("")
    if not assess:
        L.append("_None recorded._")
        L.append("")
    else:
        L += ["Every claim in this section is an argued conclusion with **no evidence "
              "behind it**. It is recorded because reasoning can be right before "
              "anything proves it, and discarding it would lose the lead. Confirm "
              "before acting on any of it.", ""]
        for r in assess:
            L += _assessment(r)

    L += _coverage(c, cfg) + [""]
    L += _remediation(findings) + [""]

    L.append("## Artifacts left on target hosts")
    if not arts:
        L.append("_None tracked._")
    for x in arts:
        L.append(f"- `{x['host']}`: `{x['path']}` (via {x['how']})")
    L += ["", "## Reproducibility",
          "- every action and full result: `logs/events.jsonl` + `blobs/`",
          f"- queryable index: `{cfg['logging']['index']}` (rebuild: `redcat reindex`)",
          "- frozen configuration: `config.json`",
          "- the agent's own memory at the end of the run: `worldmodel.md`, "
          "`hypotheses.md`, `journal.md`"]
    c.close()
    out = out or (rundir / "report.md")
    out.write_text("\n".join(L) + "\n")
    return out
