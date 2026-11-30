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
import subprocess
import time
from pathlib import Path

from . import config, events, index, state
from .paths import run_root

VERDICT_TAGS = ("DEBATE: PASS", "DEBATE: OPEN", "RESOLVED", "ON-TRACK")


# ── digest: what the critic reads instead of the whole log ───────────────────
def digest(rundir: Path, cfg: dict, limit: int = 40) -> str:
    rundir = Path(rundir)
    st = state.read(rundir)
    db = rundir / cfg["logging"]["index"]
    out: list[str] = []
    out.append(f"# experiments={st['experiments']}/{cfg['budget']['ceiling']} "
               f"guard={cfg['guard']['mode']}/{st.get('guard_live','off')}")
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
def ask(cfg: dict, system_file: Path, prompt: str, timeout: int = 600) -> tuple[int, str]:
    model = cfg["model"]["critic"]
    argv = ["claude", "-p", prompt, "--model", model,
            "--append-system-prompt", system_file.read_text(),
            "--setting-sources", "project",
            "--disable-slash-commands"]
    env = dict(os.environ)
    env.pop("ANTHROPIC_API_KEY", None)
    try:
        p = subprocess.run(argv, capture_output=True, text=True, timeout=timeout, env=env)
        return p.returncode, (p.stdout or p.stderr or "").strip()
    except subprocess.TimeoutExpired:
        return 124, "critic call timed out"
    except Exception as e:
        return 1, f"{type(e).__name__}: {e}"


# ── debate ───────────────────────────────────────────────────────────────────
def claim_debate(rundir: Path, signal: str, message: str) -> bool:
    """Atomic ownership claim. Two signals can fire at once; one debate runs."""
    with state.locked(rundir) as st:
        d = st["debate"]
        if d.get("open"):
            return False
        exp = st.get("experiments", 0)
        cool = d.get("last_close_experiment", -10 ** 6)
        if exp - cool < 0:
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
        rc, text = ask(cfg, sysf, prompt)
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


# ── main loop (one tmux sidecar) ─────────────────────────────────────────────
def loop(rundir: str | Path, once: bool = False) -> int:
    rundir = Path(rundir).resolve()
    root = run_root(rundir)
    cfg = config.load_frozen(rundir, strict=True)
    log = events.Log(rundir, cfg)
    sysf = root / "prompt/roles/critic.md"
    interval = int(cfg["critic"]["interval_s"])
    tick = 0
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
        signals = []
        if db.exists():
            try:
                c = index.connect(db)
                signals = index.stuck_signals(c, st, cfg)
                c.close()
            except Exception:
                signals = []
        dg = digest(rundir, cfg)
        if signals:
            names = ", ".join(s["signal"] for s in signals)
            detail = "\n".join(f"- {s['signal']}: {s['detail']}" for s in signals)
            prompt = (
                f"A context-blind prefilter tripped: {names}\n{detail}\n\n"
                "A threshold cannot tell deep enumeration from grinding, so YOU decide. "
                "Read the evidence below. If the solver is genuinely stuck, reply with "
                "'DEBATE: OPEN' then ONE question — the strongest one — citing the specific "
                "evidence behind it. If this is legitimately deep work, reply "
                "'DEBATE: PASS' and one line saying what convinced you.\n\n" + dg)
            rc, text = ask(cfg, sysf, prompt)
            log.append("verdict.critic", tick=tick, signals=names, text=text[:2000],
                       rc=rc)
            (rundir / "critic.md").write_text(
                f"CRITIC_TICK: {tick}  ({events.utc()} · {names})\n\n{text}\n")
            if rc == 0 and "DEBATE: OPEN" in text.upper():
                q = text.split("DEBATE: OPEN", 1)[-1].strip() or text
                if claim_debate(rundir, names, q[:4000]):
                    (rundir / "logs/debate.md").open("a").write(
                        f"\n## opened @ {events.utc()} signal={names}\n{q}\n")
                    log.append("debate.open", signal=names, question=q[:2000])
                    drive_debate(rundir, cfg, log, sysf)
        else:
            prompt = ("Routine review. Find the WEAKEST claim in the evidence below and ask "
                      "about it. Do not praise; an unconditional 'on track' teaches nothing. "
                      "If nothing is weak, answer 'ON-TRACK' plus the one assumption you would "
                      "most want tested next.\n\n" + dg)
            rc, text = ask(cfg, sysf, prompt)
            log.append("verdict.critic", tick=tick, signals="", text=text[:2000], rc=rc)
            (rundir / "critic.md").write_text(
                f"CRITIC_TICK: {tick}  ({events.utc()} · routine)\n\n{text}\n")
        if once:
            return 0
        time.sleep(interval)
