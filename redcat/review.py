"""Consumers for the classifications the harness already makes.

Every result is classified when it is written, and every hypothesis carries a state.
For a long time those labels had no reader. A WARN was one log line. `inconclusive`
was a count nobody acted on. decide() consulted state["parked"] and nothing in the
codebase ever wrote it, so its own "this is UNTESTABLE, park it" warning repeated on
every call with no way to be satisfied. A board on which every hypothesis was dead
looked exactly like a live one.

This module is the missing second half: what a verdict DOES. Three rungs, cheapest
first.

  park     One hypothesis cannot be tested, for a NAMED reason. A record, not a
           block: parking is the correct outcome, and it is what silences the
           untestable warning.
  refute   One recorded claim is handed to the critic together with the evidence
           under it, to attack. The critic used to review effort only -- stagnation,
           grinding, drought -- and never whether a result was true.
  replan   The board itself is stale. Target actions wait until the focus moves to a
           hypothesis that is not already dead.

The judgement stays with the critic: a number cannot tell deep work from grinding.
Only the consequence is mechanical, because a consequence that is advisory is one the
solver can ride through.
"""
from __future__ import annotations

import re
from pathlib import Path

from . import events, state

PARK_RE = re.compile(r"^PARK:\s*([A-Za-z0-9_.-]+)\s*(?:[-—:]\s*(.*))?$", re.M)
AGREE_RE = re.compile(r"^CLAIMS:\s*(AGREE|CONFLICT)\b[ \t]*(?:[-—:][ \t]*(.*))?$",
                      re.M | re.I)
REPLAN_RE = re.compile(r"^REPLAN\b[ \t]*(?:[-—:][ \t]*(.*))?$", re.M)

# Signals whose detail names WHY something failed. They get a different question from
# the critic than the effort signals do, because a cause calls for a decision and a
# count calls for none.
CAUSE_SIGNALS = frozenset({"untestable-vector", "shallow-negative"})


def contradiction(rundir: Path, cfg: dict, r: Path | None = None) -> dict | None:
    """A prior engagement against this SAME target, if one reached the same surfaces.

    The harness cannot judge whether two prose claims about a protocol agree -- that
    is a reading, not a query. What it CAN do is guarantee the two are in one
    context, which is exactly what did not happen: two runs against one machine
    built incompatible models of the same service, each recorded under
    "VERIFIED facts only", and the second never saw the first.

    Returns the overlap, or None when there is no prior run or no shared surface.
    """
    from . import recall
    try:
        prior = recall.prior_on_target(rundir, cfg, r=r)
        if not prior:
            return None
        theirs = {p["surface"] for p in prior}
        c = index_conn(rundir, cfg)
        if c is None:
            return None
        mine = {r["surface"] for r in c.execute(
            "SELECT DISTINCT s.surface FROM events e JOIN event_surfaces s USING(seq) "
            "WHERE e.kind='tool.post' AND e.cls='conclusive_success'")}
        c.close()
        shared = sorted(theirs & mine)
        if not shared:
            return None
        wms = recall.prior_worldmodel(rundir, r=r)
        if not wms:
            return None
        return {"surfaces": shared, "prior": wms,
                "evidence": [p for p in prior if p["surface"] in shared][:8]}
    except Exception:
        return None


def index_conn(rundir: Path, cfg: dict):
    from . import index
    db = Path(rundir) / cfg.get("logging", {}).get("index", "logs/index.db")
    return index.connect(db) if db.is_file() else None


def dead_hypotheses(st: dict) -> list[str]:
    """Hypotheses the board can no longer advance: frozen or parked."""
    return sorted(set(st.get("frozen") or {}) | set(st.get("parked") or {}))


def apply(rundir: Path, cfg: dict, log: events.Log, text: str) -> list[str]:
    """Act on PARK and REPLAN in a critic verdict. -> what was done, for the log."""
    acted: list[str] = []
    for m in PARK_RE.finditer(text):
        hyp, reason = m.group(1), (m.group(2) or "").strip()
        with state.locked(rundir) as st:
            st.setdefault("parked", {})[hyp] = {
                "reason": reason or "untestable: no capability named",
                "at_experiment": st.get("experiments", 0), "by": "critic"}
        log.append("guard.park", hyp=hyp, reason=reason or None,
                   index_text=f"park {hyp} {reason}")
        acted.append(f"parked {hyp}")

    m = AGREE_RE.search(text)
    if m:
        kind, what = m.group(1).upper(), (m.group(2) or "").strip()
        log.append("guard.contradiction", agree=(kind == "AGREE"),
                   reason=what or None, index_text=f"claims {kind} {what}")
        acted.append(f"claims {kind.lower()}" + (f": {what[:60]}" if what else ""))

    m = REPLAN_RE.search(text)
    if m:
        need = int(cfg.get("guard", {}).get("replan_dead", 3))
        why = (m.group(1) or "").strip()
        with state.locked(rundir) as st:
            dead = dead_hypotheses(st)
            # Honoured only when the board really is mostly dead. One bad read must
            # not be able to throw away a live line of work, which is the same reason
            # a GUARD escalation needs consecutive verdicts.
            honoured = len(dead) >= need
            if honoured:
                st["replan"] = {"open": True, "stale": dead, "reason": why,
                                "at_experiment": st.get("experiments", 0)}
        if honoured:
            log.append("guard.replan", reason=why or None, stale=dead,
                       index_text=f"replan {' '.join(dead)} {why}")
            acted.append(f"replan opened ({len(dead)} dead hypotheses)")
        else:
            acted.append(f"REPLAN held: {len(dead)}/{need} hypotheses are dead")
    return acted


def replan_blocks(st: dict) -> list[str]:
    """Lines for a block message, or [] when nothing is blocked. Pure.

    Blocked exactly while the focus is still one of the hypotheses that were dead when
    the replan opened, or there is no focus at all. Moving the FOCUS line to a
    hypothesis that is not in that set satisfies it, so the block is cleared by doing
    what it asks -- the same shape as the memory stall.
    """
    rp = st.get("replan") or {}
    if not rp.get("open"):
        return []
    stale = list(rp.get("stale") or [])
    focus = st.get("current_hypothesis") or ""
    if focus and focus not in stale:
        return []
    return [
        "REPLAN: the hypothesis board is stale.",
        f"Dead (frozen or parked): {', '.join(stale) or '(none recorded)'}"
        + (f" — {rp['reason']}" if rp.get("reason") else ""),
        f"Your FOCUS is {focus or 'not set'}, which is one of them."
        if focus else "You have no FOCUS line.",
        "Target actions wait until the board is rebuilt. Re-read worldmodel.md and",
        "the coverage in `redcat gaps`, write at least one hypothesis that is NOT",
        "on the dead list — with the observation behind it and the single test that",
        "would kill it — and move the FOCUS: line in hypotheses.md to it.",
        "Reading, research and editing memory are all still allowed.",
    ]


def settle(rundir: Path, log: events.Log) -> bool:
    """Close a replan once the focus has moved off the dead list. -> closed?

    Kept out of decide(), which is pure and runs under the state lock on every tool
    call. Until this runs the block is already lifted (replan_blocks checks the focus
    live); settling only stops a later return to a frozen hypothesis from re-blocking,
    so that a freeze stays resumable with new evidence as documented.
    """
    with state.locked(rundir) as st:
        rp = st.get("replan") or {}
        focus = st.get("current_hypothesis") or ""
        done = bool(rp.get("open")) and bool(focus) and \
            focus not in (rp.get("stale") or [])
        if done:
            st["replan"] = {"open": False, "stale": [], "reason": "",
                            "closed_on": focus,
                            "at_experiment": st.get("experiments", 0)}
    if done:
        log.append("guard.replan", closed=True, hyp=focus,
                   index_text=f"replan closed on {focus}")
    return done


def contradiction_prompt(cand: dict, digest: str) -> str:
    """Put both engagements' conclusions in one context and ask whether they agree."""
    prior = "\n\n".join(
        f"--- engagement '{p['engagement']}' recorded this about the same target ---\n"
        + p["text"] for p in cand["prior"])
    ev = "\n".join(
        f"  [{e['engagement']}] #{e['seq']} {e['surface']}: {e['reason']} "
        f"-- {(e['command'] or '')[:100]}" for e in cand["evidence"])
    return (
        "Consistency review. A PREVIOUS engagement ran against this same target -- "
        "matched on the provider's id, so a respawn and a new address do not make it "
        "a different machine.\n\n"
        f"Both runs reached conclusive results on: {', '.join(cand['surfaces'])}\n\n"
        "Compare the two world models. You are looking for one thing: a place where "
        "they cannot both be true. A protocol framing, a version, a port's behaviour, "
        "a negative one run recorded and the other contradicted. Two runs disagreeing "
        "about the same service means at least one of them wrote a belief down as a "
        "fact, and the one in front of you now is as likely to be wrong as the old "
        "one.\n\n"
        "Answer with `CLAIMS: AGREE` and one line, or `CLAIMS: CONFLICT — <the two "
        "claims>` followed by the question that would settle which holds, citing the "
        "event ids on both sides. Do not instruct; ask.\n\n"
        f"## the prior engagement's evidence on the shared surfaces\n{ev}\n\n"
        f"{prior}\n\n## THIS engagement\n{digest}")


def cause_prompt(names: str, detail: str, digest: str) -> str:
    """Ask the critic to classify a failure's CAUSE and choose between two outcomes."""
    return (
        f"A prefilter tripped on the CAUSE of failure, not its amount: {names}\n"
        f"{detail}\n\n"
        "Read the reason strings in the evidence below. They are not interchangeable: "
        "a transport failure, a missing terminal, a rate limit and a wrong encoding "
        "each mean something different about what was actually tested.\n\n"
        "Decide which of two things is true and answer accordingly.\n"
        "  1. The mechanism can still be reached by a materially different approach. "
        "Then ask ONE question that makes the solver see what every failed attempt "
        "had in common. Do not name the approach.\n"
        "  2. It cannot be reached with what the solver currently holds. Then reply "
        "with a line `PARK: <hypothesis> — <the capability that is missing>` and one "
        "question about where that capability could come from.\n\n"
        "If a negative was recorded on evidence that never reached the mechanism, say "
        "which event it rests on and ask on what basis it is refuted rather than "
        "untested.\n\n" + digest)


def claim_prompt(claim: dict, digest: str) -> str:
    """Ask the critic to attack one recorded result rather than review effort."""
    return (
        "Claim review. Below is the most recent result the log classifies as a "
        "conclusive success. Your job this turn is to REFUTE it.\n\n"
        f"  event  #{claim.get('seq')}  {claim.get('ts', '')}\n"
        f"  focus  {claim.get('hyp') or '(unattributed)'}\n"
        f"  reason {claim.get('reason') or '(none recorded)'}\n"
        f"  action {(claim.get('command') or '')[:400]}\n\n"
        "A command exiting cleanly is not the mechanism answering. Check the output "
        "in the evidence below against what the solver wrote in worldmodel.md, and "
        "look for: a fact recorded more strongly than this event supports; a second "
        "event that contradicts it; a conclusion about the target drawn from an "
        "action that only touched the attack host.\n\n"
        "If it survives, answer `CLAIM: HOLDS` and name the single observation that "
        "would have falsified it. If it does not, ask the one question that exposes "
        "the gap, citing the event number. Ask; do not instruct.\n\n" + digest)
