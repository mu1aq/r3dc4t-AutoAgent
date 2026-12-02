"""Pace: the brake that must FAIL OPEN.

Split from decide.py because the two brakes have opposite failure directions and
should never share a function. A bug in scope handling must not let a packet out,
so authority fails closed; a bug in grind detection must not stop a hunt, so pacing
fails open. decide.py held both, and the file carried two contradictory policies in
one try block — which is also how the per-hypothesis budget came to warn on 110
consecutive calls without ever stopping anything.

Everything here is accounting: experiment ceiling, per-hypothesis budget and its
hard stop, frozen hypotheses, identical results, near-identical retries, rate and
burst limits, untestable parking, journal stall. Nothing here decides whether an
action is PERMITTED — only whether it is still worth taking.

Order is priority and the first non-ALLOW verdict wins, so each stage is its own
function and the rule you are reading is the whole rule.
"""
from __future__ import annotations

import time

from .verdicts import (ALLOW, BLOCK, DEBATE_SAFE, WARN, _msg, clears_a_brake,
                       effective_guard as _effective_guard,
                       fingerprint as _fp)

STAGES = ("ceiling", "hypothesis", "escape", "frozen", "repeats", "rate",
          "serial", "untestable", "memory")


def pace(tool: str, cmd: str, cfg: dict, st: dict, g: dict,
         sf: dict | None = None) -> tuple[str, str]:
    """-> (verdict, message). Never raises: any bookkeeping error is ALLOW."""
    sf = cfg.get("safety", {}) if sf is None else sf
    try:
        mode = _effective_guard(cfg, st)
        for stage in (_ceiling, _hypothesis, _escape, _frozen, _repeats, _rate,
                      _serial, _untestable, _memory):
            v, m = stage(tool, cmd, cfg, st, g, sf, mode)
            if v != ALLOW:
                return v, m
    except Exception as e:  # accounting must never break the hunt
        return ALLOW, f"[guard] accounting skipped: {type(e).__name__}"
    return ALLOW, ""


def _ceiling(tool, cmd, cfg, st, g, sf, mode) -> tuple[str, str]:
    exp = int(st.get("experiments", 0))
    ceil = int(cfg["budget"]["ceiling"])
    if exp >= ceil and mode != "off":
        return BLOCK, _msg(
            f"EXPERIMENT CEILING {exp}/{ceil} reached.",
            "Write your blocker (what is unproven and what capability is missing),",
            "then stop. A ceiling is not a failure — it is the end of this budget.")
    return ALLOW, ""


def budget(cfg: dict, st: dict) -> tuple[int, int, str, float]:
    """-> (cap, hard, band, mult). Scaled by OBSERVED complexity, never by a
    difficulty label: a five-host two-domain environment earns more attempts per
    hypothesis than a single web host. The band is recomputed on the status tick."""
    band = str(st.get("complexity", {}).get("band", "medium"))
    mult = float(cfg["budget"]["complexity_scale"].get(band, 1.0))
    cap = max(1, round(int(cfg["budget"]["per_hypothesis"]) * mult))
    # .get, not [], because a run that started before this knob existed carries a
    # frozen config.json without it — and a resumed engagement must not die on a
    # KeyError in the brake that is supposed to fail open.
    hard = max(cap + 2, round(cap * float(cfg["budget"].get("per_hypothesis_hard", 1.5))))
    return cap, hard, band, mult


def _hypothesis(tool, cmd, cfg, st, g, sf, mode) -> tuple[str, str]:
    hyp = str(st.get("current_hypothesis") or "")
    if not hyp or mode == "off":
        return ALLOW, ""
    spent = int(st.get("per_hypothesis", {}).get(hyp, {}).get("spent", 0))
    cap, hard, band, mult = budget(cfg, st)
    if spent >= hard and not clears_a_brake(tool, cmd):
        # Enforcement, not the thirtieth nudge. One hypothesis took 146 calls against
        # a cap of 36 while this warned on every one of them; a budget that only
        # warns is a log line. Cleared the way MEMORY STALL is, by doing what it
        # asks: moving the FOCUS: line changes the per-hypothesis key, so `spent`
        # starts again at zero — and every tool that can WRITE that file stays
        # allowed, so this cannot deadlock.
        return BLOCK, _msg(
            f"{hyp} is {spent}/{cap} over its attempt budget "
            f"(hard stop at {hard}; complexity {band}, x{mult}).",
            "Target actions are blocked until the board moves. Either move the",
            "FOCUS: line in hypotheses.md to another hypothesis, or record in that",
            f"file what NEW information the next attempt would produce and why the",
            f"last {spent} did not produce it.",
            "Parking a hypothesis is a result. Repeating it is not.")
    if spent >= cap:
        m = _msg(
            f"{hyp} has used {spent}/{cap} of its attempt budget "
            f"(complexity {band}, x{mult}); hard stop at {hard}.",
            "A budget is not a wall you push through: it is the point at which",
            "continuing costs more than re-reading the board. Either state what",
            "NEW information the next attempt would produce, or switch.")
        # Under guard.mode="block" this blocked the memory writes too, so the one
        # action that clears it was itself refused. Same exemption as the hard stop.
        return (BLOCK if mode == "block" and not clears_a_brake(tool, cmd)
                else WARN), m
    return ALLOW, ""


def _escape(tool, cmd, cfg, st, g, sf, mode) -> tuple[str, str]:
    """A hypothesis left over budget and still live, while the focus moved on.

    `spent` is keyed by hypothesis id, so moving the FOCUS to a fresh id restarts
    the count — which is the hard stop's one way out. Opening a new hypothesis is a
    legitimate move and must stay cheap, so this does not block it: it names the
    hypothesis that was abandoned mid-budget and asks for the verdict that closing
    it requires. A hypothesis abandoned without a verdict is effort that bought
    nothing, and it is invisible in every count.
    """
    if mode == "off":
        return ALLOW, ""
    cap, hard, _, _ = budget(cfg, st)
    cur = str(st.get("current_hypothesis") or "")
    board = st.get("hypotheses") or {}
    stranded = [h for h, r in board.items()
                if h != cur and r.get("state") not in ("refuted", "confirmed", "parked")
                and int(st.get("per_hypothesis", {}).get(h, {}).get("spent", 0)) >= hard]
    if not stranded:
        return ALLOW, ""
    names = ", ".join(sorted(stranded))
    return WARN, _msg(
        f"Left over budget and still open: {names}.",
        "Moving the FOCUS restarts the count, so the hard stop those hypotheses hit",
        "no longer applies to them — and neither does a verdict.",
        "Close each one: --refute (the mechanism answered no), --park (name the",
        "capability you lack) or --confirm. `redcat hypothesis` takes the",
        "transition; an abandoned hypothesis is spend with nothing bought.")


def _frozen(tool, cmd, cfg, st, g, sf, mode) -> tuple[str, str]:
    hyp = str(st.get("current_hypothesis") or "")
    if not hyp or hyp not in st.get("frozen", {}):
        return ALLOW, ""
    fr = st["frozen"][hyp]
    if mode == "block":
        return BLOCK, _msg(
            f"{hyp} is FROZEN: {fr.get('reason', '')}",
            "Pick a different hypothesis, or re-open it with NEW evidence in",
            "hypotheses.md explaining what changed.")
    if mode == "warn":
        return WARN, (f"[guard] {hyp} is frozen ({fr.get('reason','')}) — "
                      f"switching is expected.")
    return ALLOW, ""


def _repeats(tool, cmd, cfg, st, g, sf, mode) -> tuple[str, str]:
    rep = st.get("repeat", {}).get(_fp(tool, cmd), {})
    lim = int(g.get("identical_result_limit", 2))
    if rep.get("same_result", 0) >= lim:
        return BLOCK, _msg(
            f"This exact command already returned the SAME result {rep['same_result']}x.",
            f"  {cmd[:160]}",
            "Re-running cannot teach you anything new and may be hammering a stuck",
            f"service. The result is in blobs/{str(rep.get('blob',''))[:12]}. "
            f"Change the approach.")
    if rep.get("count", 0) >= int(g.get("repeat_freeze", 4)) and mode != "off":
        m = _msg(f"{rep['count']} near-identical attempts on this action.",
                 "State what NEW information this attempt would produce, or switch.")
        return (BLOCK if mode == "block" else WARN), m
    return ALLOW, ""


def _rate(tool, cmd, cfg, st, g, sf, mode) -> tuple[str, str]:
    b = st.get("burst", {})
    window = int(g.get("burst_window_s", 60))
    fresh = time.time() - b.get("window_start", 0) < window
    if not fresh:
        return ALLOW, ""
    n = int(b.get("count", 0))
    rl = int(sf.get("rate_limit_per_min", 0))
    if rl and n >= rl:
        return BLOCK, _msg(
            f"RATE LIMIT: {n} requests to {b.get('target','?')} in under {window}s, "
            f"and this engagement caps it at {rl}/min.",
            "Wait for the window, or reduce concurrency. A client agreed to a pace",
            "as well as a scope.")
    if n >= int(g.get("burst_hard", 60)):
        return BLOCK, _msg(
            f"{n} requests to one endpoint in under {window}s — self-DoS guard.",
            "Slow down or change vector; you may be rate-limited already, which",
            "makes every result INCONCLUSIVE and your conclusions worthless.")
    if n >= int(g.get("burst_max", 25)) and mode != "off":
        return WARN, (f"[burst] {n} requests to {b.get('target','?')} in this window. "
                      f"If you are being throttled, every result collected now is "
                      f"INCONCLUSIVE — including the ones you already recorded.")
    return ALLOW, ""


def _serial(tool, cmd, cfg, st, g, sf, mode) -> tuple[str, str]:
    """Several hypotheses live, and all the recent effort on one of them.

    WARN only, and deliberately so: there is no safe way for a brake to decide that
    two hypotheses are independent, and being wrong would stop legitimate work. But
    wall-clock is half of "can it do this well AND fast", and on the run that
    prompted this the solver had three live hypotheses and worked them in series —
    `parallelism` measured 0.14, i.e. the tunnel was idle 86% of the time while one
    hypothesis consumed a third of the budget. The prompt already asks for
    concurrency; nothing ever noticed its absence.
    """
    live = [h for h in (st.get("hypotheses_live") or [])
            if h not in st.get("frozen", {}) and h not in st.get("parked", {})]
    if not live:                                  # board empty: nothing to compare
        return ALLOW, ""
    hyp = str(st.get("current_hypothesis") or "")
    every = int(g.get("serial_nudge_every", 25))
    if mode == "off" or len(live) < 2 or not hyp or not every:
        return ALLOW, ""
    spent = int(st.get("per_hypothesis", {}).get(hyp, {}).get("spent", 0))
    if spent and spent % every == 0:
        others = ", ".join(h for h in live if h != hyp) or "the others"
        return WARN, _msg(
            f"{len(live)} hypotheses are live and the last {spent} actions all went "
            f"to {hyp}.",
            f"Still open: {others}.",
            "Independent work belongs in the same window: a long scan with",
            "run_in_background, a research sub-agent, and a hands-on probe can all",
            "be in flight at once. Serial work on independent questions is the",
            "cheapest wall-clock there is to recover.")
    return ALLOW, ""


def _untestable(tool, cmd, cfg, st, g, sf, mode) -> tuple[str, str]:
    hyp = str(st.get("current_hypothesis") or "")
    if not hyp:
        return ALLOW, ""
    unt = int(st.get("per_hypothesis", {}).get(hyp, {}).get("inconclusive", 0))
    if unt >= int(cfg["budget"].get("untestable_max", 4)) \
            and hyp not in st.get("parked", {}):
        return WARN, _msg(
            f"{hyp}: {unt} materially-different attempts and not one reached the "
            f"mechanism.",
            "That is UNTESTABLE, not refuted. Park it: record in hypotheses.md which",
            "capability you are missing (a credential, a route, a tool, a foothold),",
            "and come back when you have it. Do not write it off.")
    return ALLOW, ""


def _memory(tool, cmd, cfg, st, g, sf, mode) -> tuple[str, str]:
    stall = int(st.get("journal_stall", 0))
    # Enforcement, not a thirty-first nudge. The exemption is what keeps this from
    # deadlocking: every tool that can WRITE the journal stays allowed, so the block
    # is cleared by doing the thing it asks for. core/hook.py resets the counter on a
    # journal write.
    if stall >= int(g.get("journal_stall_block", 40)) \
            and not clears_a_brake(tool, cmd):
        return BLOCK, _msg(
            f"MEMORY STALL: {stall} experiments since the last journal entry.",
            "Target actions are blocked until you write one. This is not a nudge:",
            "disk is your memory across a relaunch, and an unwritten run cannot",
            "survive one — 60 restarts of a run that remembers nothing is 60 first",
            "attempts.",
            "Append to journal.md now: what you tried, what you saw, what it ruled",
            "out, and the single thing you will do next and why. Update the FOCUS:",
            "line in hypotheses.md if it has moved. Then continue.")
    if stall >= int(g.get("journal_stall", 15)):
        return WARN, (f"[memory] {stall} experiments since the last journal entry. "
                      f"Your successor resumes from those files; an unwritten loop is "
                      f"a loop that did not happen.")
    # last, because a ceiling warning must not pre-empt a memory block
    exp = int(st.get("experiments", 0))
    if exp == int(cfg["budget"]["warn_at"]):
        return WARN, (f"[budget] {exp}/{int(cfg['budget']['ceiling'])} experiments. Is "
                      f"the privilege gap smaller than 50 actions ago? If not, the "
                      f"vector is wrong, not the effort.")
    return ALLOW, ""
