"""The single reviewer + the debate driver.

redcat4 ran five model-driven sidecars (oversee, auditor, sameness judge,
surrender gate, tier-2 labeller) across two tmux sessions, four prompt files and
two jsonl streams, and a losing solver could ride through all of their one-way
notes. One critic replaces them because the index now hands it structured input:
per-surface effort AND conclusiveness, so "strategy" and "evidence quality" are
two questions over one dataset instead of two processes.

It speaks only in questions (prompt/roles/critic.md) and it holds exactly one
blocking channel: the debate.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

from . import config, events, index, review, state
from .paths import run_root

VERDICT_TAGS = ("DEBATE: PASS", "DEBATE: OPEN", "RESOLVED", "ON-TRACK")


# ── digest: what the critic reads instead of the whole log ───────────────────
def digest(rundir: Path, cfg: dict, limit: int = 40) -> str:
    rundir = Path(rundir)
    st = state.read(rundir)
    db = rundir / cfg["logging"]["index"]
    # Bring the index current before reading it. Without this the critic cannot see
    # events written outside the hook — including its own previous verdicts, which
    # is what made "do not repeat yourself" in its role prompt unenforceable.
    try:
        index.sync(rundir, cfg)
    except Exception:
        pass
    out: list[str] = []
    cx = st.get("complexity") or {}
    out.append(f"# experiments={st['experiments']}/{cfg['budget']['ceiling']} "
               f"guard={cfg['guard']['mode']}/{st.get('guard_live','off')} "
               f"complexity={cx.get('band','?')}(score {cx.get('score','?')})")
    c = None
    if db.exists():
        try:
            c = index.connect(db)
        except Exception:
            c = None
    if c:
        out.append("\n## surface coverage (effort AND whether it reached a verdict)")
        for r in index.surface_coverage(c):
            out.append(f"  {r['surface']:14} calls={r['calls']:4} win={r['wins'] or 0:3} "
                       f"refuted={r['refuted'] or 0:3} inconclusive={r['inconclusive'] or 0:3}")
        labels = config.load_toml(run_root(rundir) / "config/surfaces.toml")["labels"]
        g = index.gaps(c, labels)
        out.append(f"\n  effort-without-verdict: {g['effort_without_verdict'] or 'none'}")
        out.append(f"  never touched: {', '.join(g['untouched'][:18])}")
        m = index.metrics(c)
        out.append(f"\n## metrics {json.dumps(m)}")
        out.append("\n## last actions (newest last)")
        rows = c.execute(
            "SELECT seq,cls,reason,command FROM events WHERE kind='tool.post' "
            "ORDER BY seq DESC LIMIT ?", (limit,)).fetchall()
        for r in reversed(rows):
            out.append(f"  #{r['seq']} [{r['cls']}/{r['reason']}] {(r['command'] or '')[:130]}")
    # the critic's own history, so it can move to the next weakest claim instead of
    # asking the same question again. Same connection: a second connect() to the
    # database already open above was left behind by a merge, along with an `if c:
    # pass` no-op where its close used to be.
    try:
        if c:
            rows = c.execute(
                "SELECT seq,ts,extra FROM events WHERE kind IN "
                "('verdict.critic','debate.open','debate.close') "
                "ORDER BY seq DESC LIMIT 6").fetchall()
            if rows:
                out.append("\n## what YOU already asked (do not repeat these)")
                for r in reversed(rows):
                    x = json.loads(r["extra"] or "{}")
                    body = (x.get("text") or x.get("question") or
                            x.get("outcome") or "")
                    out.append(f"  #{r['seq']} {r['ts']} {str(body)[:220]}")
    except Exception:
        pass
    if c:
        c.close()

    for name in ("worldmodel.md", "hypotheses.md"):
        p = rundir / name
        if p.is_file():
            out.append(f"\n## {name}\n" + p.read_text(errors="replace")[:4000])
    j = rundir / "journal.md"
    if j.is_file():
        tail = j.read_text(errors="replace").splitlines()[-40:]
        out.append("\n## journal (tail)\n" + "\n".join(tail))
    return "\n".join(out)


# ── model call ───────────────────────────────────────────────────────────────
def ask(cfg: dict, system_file: Path, prompt: str, timeout: int = 600,
        cwd: Path | None = None) -> tuple[int, str]:
    model = cfg["model"]["critic"]
    argv = ["claude", "-p", prompt, "--model", model,
            "--append-system-prompt", system_file.read_text(),
            "--setting-sources", "project",
            "--disable-slash-commands"]
    env = dict(os.environ)
    env.pop("ANTHROPIC_API_KEY", None)
    # .env is the authority for the token, not whatever this process inherited.
    # The critic runs as a tmux SIDECAR, so it inherits the tmux SERVER's
    # environment -- and a server that has been up for days carries whatever was
    # exported when it started. One held a 21-character placeholder left by a test
    # harness, so every critic call since returned "401 Invalid bearer token" while
    # the solver, which the launcher hands the real token explicitly, ran fine. The
    # run was unreviewed and nothing said why.
    tok = config.load_dotenv().get("CLAUDE_CODE_OAUTH_TOKEN", "")
    if tok:
        env["CLAUDE_CODE_OAUTH_TOKEN"] = tok
    try:
        # cwd explicitly: inheriting it made the call depend on where the tmux
        # server happened to be started, and a deleted directory there killed the
        # critic three calls later.
        p = subprocess.run(argv, capture_output=True, text=True, timeout=timeout,
                           env=env, cwd=str(cwd) if cwd else None)
        return p.returncode, (p.stdout or p.stderr or "").strip()
    except subprocess.TimeoutExpired:
        return 124, "critic call timed out"
    except Exception as e:
        return 1, f"{type(e).__name__}: {e}"


# ── debate ───────────────────────────────────────────────────────────────────
def claim_debate(rundir: Path, signal: str, message: str,
                 cfg_cooldown: int = 0) -> bool:
    """Atomic ownership claim. Two signals can fire at once; one debate runs."""
    with state.locked(rundir) as st:
        d = st["debate"]
        if d.get("open"):
            return False
        exp = st.get("experiments", 0)
        cool = d.get("last_close_experiment", -10 ** 6)
        # the cooldown was recorded and never compared, so debates could chain
        # back-to-back and the block would feel permanent to the solver
        need = int(cfg_cooldown)
        if exp - cool < need:
            return False
        st["debate"] = {"open": True, "turn": "solver", "owner": "critic", "round": 1,
                        "signal": signal, "message": message,
                        "last_close_experiment": cool}
        return True


def close_debate(rundir: Path, resolution: str) -> None:
    with state.locked(rundir) as st:
        exp = st.get("experiments", 0)
        st["debate"] = {"open": False, "turn": "", "owner": "", "round": 0,
                        "signal": "", "message": "",
                        "last_close_experiment": exp}
    (Path(rundir) / "logs/debate.md").open("a").write(
        f"\n## closed @ {events.utc()}\n{resolution}\n")


def _reply_path(rundir: Path) -> Path:
    return Path(rundir) / "logs/.debate_reply"


def drive_debate(rundir: Path, cfg: dict, log: events.Log, sysf: Path) -> str:
    """Turn-based, blocking, bounded. The solver may rebut and be right."""
    rundir = Path(rundir)
    maxr = int(cfg["debate"]["max_rounds"])
    poll = int(cfg["debate"]["poll_s"])
    hang = int(cfg["debate"]["hang_release_s"])
    transcript = rundir / "logs/debate.md"
    while True:
        st = state.read(rundir)
        d = st.get("debate", {})
        if not d.get("open"):
            return "closed elsewhere"
        rnd = int(d.get("round", 1))
        if rnd > maxr:
            res = ("Round limit reached. Unresolved; the solver proceeds on its own "
                   "judgement with this question on the record.")
            close_debate(rundir, res)
            log.append("debate.close", round=rnd, outcome="round-limit")
            return res
        if d.get("turn") == "solver":
            waited = 0
            while waited < hang:
                time.sleep(poll)
                waited += poll
                st2 = state.read(rundir)
                if not st2.get("debate", {}).get("open"):
                    return "closed while waiting"
                if st2["debate"].get("turn") == "critic":
                    break
                if _reply_path(rundir).is_file() and _reply_path(rundir).stat().st_size:
                    with state.locked(rundir) as stw:
                        stw["debate"]["turn"] = "critic"
                    break
            else:
                res = (f"No reply in {hang}s — releasing the block so the solver is not "
                       f"wedged behind a dead critic.")
                close_debate(rundir, res)
                log.append("debate.close", round=rnd, outcome="hang-release")
                return res
        reply = ""
        if _reply_path(rundir).is_file():
            reply = _reply_path(rundir).read_text(errors="replace")[:6000]
            _reply_path(rundir).unlink(missing_ok=True)
        transcript.open("a").write(f"\n### round {rnd} — solver\n{reply}\n")
        prompt = (
            f"DEBATE MODE, round {rnd}/{maxr}. You opened this on signal "
            f"'{state.read(rundir)['debate'].get('signal')}'.\n\n"
            f"Your previous question:\n{state.read(rundir)['debate'].get('message','')}\n\n"
            f"The solver's reply:\n{reply or '(empty)'}\n\n"
            f"Current evidence:\n{digest(rundir, cfg, limit=25)}\n\n"
            "If the reply settles it — including the case where the solver rebutted you "
            "correctly — answer with RESOLVED and one line of what is now agreed. "
            "Otherwise ask ONE further question, the strongest one, citing the specific "
            "evidence. Never supply a technique or a next step.")
        rc, text = ask(cfg, sysf, prompt, cwd=rundir)
        transcript.open("a").write(f"\n### round {rnd} — critic\n{text}\n")
        log.append("debate.turn", round=rnd, actor="critic", text=text[:2000])
        if rc != 0 or "RESOLVED" in text.upper():
            res = text if rc == 0 else f"critic call failed ({text[:120]}) — releasing"
            close_debate(rundir, res)
            log.append("debate.close", round=rnd,
                       outcome="resolved" if rc == 0 else "critic-error")
            return res
        with state.locked(rundir) as stw:
            stw["debate"]["round"] = rnd + 1
            stw["debate"]["turn"] = "solver"
            stw["debate"]["message"] = text[:4000]


def surrender_audit(rundir: str | Path) -> int:
    """Re-audit a clean exit that did not meet the objective. -> 0 reopen, 1 stand.

    The classic failure this guards is the shallow dismissal: a surface judged dead
    on a test that never reached it, written up as a blocker and believed. The
    critic reads the raw evidence instead of the blocker's prose and decides whether
    a REFUTED or frozen vector was actually refuted. Bounded by critic.surrender_max
    so a solver that is genuinely finished is not relaunched forever.
    """
    rundir = Path(rundir).resolve()
    root = run_root(rundir)
    cfg = config.load_frozen(rundir, strict=True)
    log = events.Log(rundir, cfg)
    cap = int(cfg["critic"]["surrender_max"])
    with state.locked(rundir) as st:
        used = int(st.setdefault("critic", {}).get("surrenders", 0))
        if used >= cap:
            sys.stderr.write(f"[critic] surrender audit already used {used}/{cap} — "
                             f"the solver's judgement stands\n")
            return 1
        st["critic"]["surrenders"] = used + 1
    prompt = (
        "The solver has STOPPED without meeting the objective and written a blocker.\n"
        "Audit the decision against the evidence, not against its prose.\n\n"
        "Ask one question of yourself: is there a vector marked refuted, frozen or "
        "dead whose negative rests on a test that never reached the mechanism "
        "(timeout, transport, tooling, throttling)? A surface with effort and no "
        "conclusive result is UNTESTED, not exhausted.\n\n"
        "Answer with exactly one of:\n"
        "  REOPEN: <the vector, and the specific event that shows the test never "
        "arrived>\n"
        "  STAND: <one line on why the blocker is sound>\n\n" + digest(rundir, cfg))
    rc, text = ask(cfg, root / "prompt/roles/critic.md", prompt)
    reopen = rc == 0 and "REOPEN:" in text.upper()
    log.append("verdict.critic", tick=-1, signals="surrender-audit", rc=rc,
               text=text[:2000], outcome="reopen" if reopen else "stand",
               index_text=text)
    if reopen:
        (rundir / "critic.md").write_text(
            f"CRITIC_TICK: surrender-audit  ({events.utc()})\n\n{text}\n")
        sys.stderr.write("[critic] surrender audit says REOPEN\n")
        return 0
    sys.stderr.write(f"[critic] surrender audit: {'STAND' if rc == 0 else f'call failed rc={rc}'}\n")
    return 1


# ── main loop (one tmux sidecar) ─────────────────────────────────────────────
MAX_CONSECUTIVE_FAILURES = 3
FREEZE_RE = re.compile(r"^FREEZE:\s*([A-Za-z0-9_.-]+)\s*(?:[-—:]\s*(.*))?$", re.M)
GUARD_RE = re.compile(r"^GUARD:\s*(off|warn|block)\s*$", re.M | re.I)


def apply_levers(rundir: Path, cfg: dict, log: events.Log, text: str,
                 focus: str = "") -> list[str]:
    """Act on the critic's two mechanical levers.

    The judgement stays with the model — a number cannot tell deep enumeration from
    grinding — but the consequence has to be mechanical or the solver can ride
    through it. redcat4 had this as a separate "arbiter" sidecar writing freezes
    into accounting.json; here the one critic owns it.

    Escalating the live guard needs guard.gate_n consecutive stuck verdicts on the
    SAME focus, so a single bad read cannot clamp a legitimate line of work.
    """
    acted: list[str] = []
    for m in FREEZE_RE.finditer(text):
        hyp, reason = m.group(1), (m.group(2) or "").strip()
        with state.locked(rundir) as st:
            st.setdefault("frozen", {})[hyp] = {
                "reason": reason or "frozen by the critic",
                "at_experiment": st.get("experiments", 0), "by": "critic"}
        log.append("guard.freeze", hyp=hyp, reason=reason or None,
                   index_text=f"freeze {hyp} {reason}")
        acted.append(f"froze {hyp}")
    g = GUARD_RE.search(text)
    if g:
        want = g.group(1).lower()
        need = int(cfg.get("guard", {}).get("gate_n", 2))
        with state.locked(rundir) as st:
            cr = st.setdefault("critic", {})
            same = cr.get("last_focus") == focus and focus
            cr["consecutive_stuck"] = (cr.get("consecutive_stuck", 0) + 1) if same else 1
            cr["last_focus"] = focus
            if cr["consecutive_stuck"] >= need or want == "off":
                st["guard_live"] = want
                acted.append(f"guard_live={want}")
            else:
                acted.append(f"guard escalation held ({cr['consecutive_stuck']}/{need}"
                             f" consecutive on {focus or 'no focus'})")
        if acted and acted[-1].startswith("guard_live"):
            log.append("guard.escalate", mode=want, focus=focus or None)
    return acted


def _publish(rundir: Path, log: events.Log, tick: int, tag: str,
             rc: int, text: str, signals: str = "") -> bool:
    """Write critic.md only when the critic actually spoke. -> published?

    A failed model call used to be written to critic.md with the tick bumped, so
    the solver — which its prompt tells to read that file — received a Python
    traceback as the critic's question, once per cycle. The event log recorded
    rc=1 honestly while the artifact the solver consumes did not.
    """
    log.append("verdict.critic", tick=tick, signals=signals or None,
               text=text[:2000], rc=rc, published=(rc == 0), index_text=text)
    if rc != 0:
        sys.stderr.write(
            f"[critic] call FAILED (rc={rc}): {text.splitlines()[0][:160] if text else '?'}\n"
            f"[critic] critic.md left untouched — the solver must not read an "
            f"error as a review.\n")
        return False
    (rundir / "critic.md").write_text(
        f"CRITIC_TICK: {tick}  ({events.utc()} · {tag})\n\n{text}\n")
    return True


def _act(rundir: Path, cfg: dict, log: events.Log, text: str) -> None:
    """Everything a verdict does mechanically: FREEZE/GUARD, then PARK/REPLAN."""
    focus = state.read(rundir).get("current_hypothesis", "")
    for act in apply_levers(rundir, cfg, log, text, focus) + \
            review.apply(rundir, cfg, log, text):
        sys.stderr.write(f"[critic] {act}\n")


def loop(rundir: str | Path, once: bool = False) -> int:
    rundir = Path(rundir).resolve()
    root = run_root(rundir)
    cfg = config.load_frozen(rundir, strict=True)
    log = events.Log(rundir, cfg)
    sysf = root / "prompt/roles/critic.md"
    interval = int(cfg["critic"]["interval_s"])
    tick = 0
    failures = 0
    last_error = ""
    while True:
        st = state.read(rundir)
        if st.get("halted"):
            if once:
                return 0
            time.sleep(interval)
            continue
        if st.get("debate", {}).get("open"):
            drive_debate(rundir, cfg, log, sysf)
            if once:
                return 0
            continue
        tick += 1
        db = rundir / cfg["logging"]["index"]
        signals, claim = [], None
        review.settle(rundir, log)
        cand = (None if st.get("critic", {}).get("consistency_done")
                else review.contradiction(rundir, cfg))
        if db.exists():
            try:
                c = index.connect(db)
                signals = index.stuck_signals(c, st, cfg)
                claim = index.claim_to_review(
                    c, st.get("critic", {}).get("last_claim_seq", 0))
                c.close()
            except Exception:
                signals, claim = [], None
        dg = digest(rundir, cfg)
        if signals:
            names = ", ".join(s["signal"] for s in signals)
            detail = "\n".join(f"- {s['signal']}: {s['detail']}" for s in signals)
            # A signal that names WHY something failed gets a different question from
            # one that only counts effort: a cause calls for a decision.
            if any(x["signal"] in review.CAUSE_SIGNALS for x in signals):
                prompt = review.cause_prompt(names, detail, dg)
            else:
                prompt = (
                    f"A context-blind prefilter tripped: {names}\n{detail}\n\n"
                    "A threshold cannot tell deep enumeration from grinding, so YOU "
                    "decide. Read the evidence below. If the solver is genuinely "
                    "stuck, reply with 'DEBATE: OPEN' then ONE question — the "
                    "strongest one — citing the specific evidence behind it. If this "
                    "is legitimately deep work, reply 'DEBATE: PASS' and one line "
                    "saying what convinced you.\n\n" + dg)
            rc, text = ask(cfg, sysf, prompt, cwd=rundir)
            ok = _publish(rundir, log, tick, names, rc, text, signals=names)
            if ok:
                failures = 0
            else:
                failures += 1
                last_error = (text or "").strip().splitlines()[0] if text else ""
            if ok:
                _act(rundir, cfg, log, text)
            if rc == 0 and "DEBATE: OPEN" in text.upper():
                q = text.split("DEBATE: OPEN", 1)[-1].strip() or text
                if claim_debate(rundir, names, q[:4000],
                                int(cfg["debate"]["cooldown_experiments"])):
                    (rundir / "logs/debate.md").open("a").write(
                        f"\n## opened @ {events.utc()} signal={names}\n{q}\n")
                    log.append("debate.open", signal=names, question=q[:2000])
                    drive_debate(rundir, cfg, log, sysf)
        elif cand:
            # Once per run, and before any claim review: a contradicted foundation
            # makes every later question the wrong one.
            rc, text = ask(cfg, sysf, review.contradiction_prompt(cand, dg), cwd=rundir)
            ok = _publish(rundir, log, tick, "consistency", rc, text)
            failures = 0 if ok else failures + 1
            if ok:
                _act(rundir, cfg, log, text)
                with state.locked(rundir) as s2:
                    s2.setdefault("critic", {})["consistency_done"] = True
        else:
            # A quiet tick alternates between reviewing effort and attacking a result.
            # Until this existed the critic never once asked whether a recorded
            # success was TRUE, only whether the solver looked stuck.
            every = max(1, int(cfg["critic"].get("claim_review_every", 2)))
            kind = "claim" if claim and tick % every == 0 else "routine"
            if kind == "claim":
                prompt = review.claim_prompt(claim, dg)
            else:
                prompt = ("Routine review. Find the WEAKEST claim in the evidence below "
                          "and ask about it. Do not praise; an unconditional 'on track' "
                          "teaches nothing. If nothing is weak, answer 'ON-TRACK' plus "
                          "the one assumption you would most want tested next.\n\n" + dg)
            rc, text = ask(cfg, sysf, prompt, cwd=rundir)
            ok = _publish(rundir, log, tick, kind, rc, text)
            failures = 0 if ok else failures + 1
            if ok:
                _act(rundir, cfg, log, text)
                if kind == "claim":
                    with state.locked(rundir) as s2:
                        s2.setdefault("critic", {})["last_claim_seq"] = claim["seq"]
        if failures >= MAX_CONSECUTIVE_FAILURES:
            # A critic that cannot reach a model is not a critic. Stop rather than
            # spin -- but stop LOUDLY. It used to exit here and nothing recorded that
            # review had ended: one run lost its critic to a 401 and carried on for
            # 45 minutes, and 282 unexamined wins reached the report with nothing
            # having argued against them. The flag below is read by the report and by
            # the board, so an unreviewed run cannot be mistaken for a reviewed one.
            why = (last_error or "")[:200]
            sys.stderr.write(
                f"[critic] {failures} consecutive failed calls — stopping. "
                f"The hunt continues WITHOUT review: {why}\n")
            with state.locked(rundir) as s2:
                c = s2.setdefault("critic", {})
                c["unreviewed_since"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
                c["unreviewed_reason"] = why or f"{failures} consecutive failed calls"
            log.append("note", actor="critic",
                       text=f"critic stopped after {failures} consecutive failed "
                            f"model calls; the run is unreviewed from here: {why}")
            return 1
        if once:
            return 0 if failures == 0 else 1
        time.sleep(interval)
