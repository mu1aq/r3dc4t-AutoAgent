#!/usr/bin/env python3
"""PreToolUse / PostToolUse hook — force-logging + the only enforcement point.

Registered per-run in <rundir>/.claude/settings.json with a RELATIVE command, so
moving or renaming the checkout cannot silently kill it (redcat4 baked
/home/kali/redcat4/... into every run and the hook died, unnoticed, when the home
dir changed — taking logging, the guard and the debate with it).

It also writes logs/.hook_alive on the first call; the launcher refuses to keep
running if that file never appears. Silent logging death is the worst failure
mode in a system whose only control is this hook.

Stdlib only, and no imports beyond what is needed — this runs twice per tool call.
Usage:  hook.py pre|post   (hook JSON on stdin)
"""
import json
import os
import re
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from redcat import classify, config, events, index, state  # noqa: E402
from redcat.decide import ALLOW, BLOCK, Ctx, WARN, _fp, decide  # noqa: E402
from redcat.scope import Scope  # noqa: E402

FLAG_RE = re.compile(r"\b[0-9a-f]{32}\b", re.I)
# hypotheses.md used to be the source of truth and these were the two regexes that
# read it. It is a PROJECTION now -- `redcat hypothesis` owns the board and writes
# the file -- so the hook reads state, and the FOCUS regex survives only to migrate
# a run that started before the change.
FOCUS_RE = re.compile(r"^FOCUS:\s*([A-Za-z0-9_.-]+)\s*$", re.M)
TARGET_WRITE = re.compile(
    r"(?:curl\s[^|]*-o\s+(\S+)|wget\s[^|]*-O\s+(\S+)|"
    r"(?:smbclient|smbmap)[^|]*\bput\s+(\S+)|"
    r"(?:scp|rsync)\s+\S+\s+\S+:(\S+)|"
    r"(?:echo|cat|printf)[^|]*>\s*(/tmp/\S+|/dev/shm/\S+|C:\\\\\S+)|"
    r"certutil\s[^|]*-urlcache[^|]*\s(\S+)$)", re.I)


def _read_stdin() -> dict:
    try:
        return json.loads(sys.stdin.read() or "{}")
    except Exception:
        return {}


def _target_env(rundir: Path) -> dict:
    """target.env in one read: the name for the spoiler check, and the interface and
    address for the listener check. engagement owns the parser; it writes the file."""
    from redcat import engagement as E
    return E.target_env(rundir)


def _focus(rundir: Path) -> str:
    """The hypothesis the solver says it is testing, from hypotheses.md.

    Without this the per-hypothesis layer was dead: decide() read
    state["current_hypothesis"] and state["frozen"], and nothing ever wrote them,
    so freezes and per-hypothesis budgets could never fire and
    wasted_effort_ratio was structurally always 0.
    """
    p = rundir / "hypotheses.md"
    if not p.is_file():
        return ""
    try:
        m = FOCUS_RE.search(p.read_text(errors="replace")[:8000])
    except Exception:
        return ""
    v = (m.group(1) if m else "").strip()
    return "" if v in ("", "-", "none", "None") else v





def _scope_with_pivot(rundir: Path, cfg: dict, eng: dict, log) -> Scope:
    """The operator's scope, plus any range the run's own tunnel routes.

    Off unless the profile says otherwise, because on a client engagement the far
    side of a pivot routinely holds hosts the client never authorised. Each newly
    derived range is logged once, so a report can say which ranges were entered by
    derivation rather than by declaration.
    """
    scope = Scope.from_engagement(eng)
    if not cfg.get("scope", {}).get("follow_pivot", False):
        return scope
    try:
        from redcat import pivot
        tenv = _target_env(rundir)
        nets = pivot.networks(rundir, exclude_devs=(tenv.get("tun_dev", ""),))
        if nets:
            scope = Scope(allow=list(scope.allow), deny=list(scope.deny), pivot=nets)
            known = set()
            with state.locked(rundir) as st:
                known = set(st.get("pivot_nets") or [])
                fresh = [str(n) for n in nets if str(n) not in known]
                if fresh:
                    st["pivot_nets"] = sorted(known | set(fresh))
            for n in fresh:
                log.append("scope.pivot", text=f"derived from the route table: {n}",
                           reason="routed through an interface this run created")
    except Exception as e:
        # fail CLOSED: a derivation bug must not widen anything
        log.append("note", actor="hook",
                   text=f"pivot scope derivation skipped: {type(e).__name__}")
        return Scope.from_engagement(eng)
    return scope


def _engagement(rundir: Path) -> dict:
    from redcat import engagement as E
    return E.load(rundir)


def _authorized(eng: dict) -> bool:
    a = eng.get("authorization", {})
    return bool(a.get("client") and a.get("authorized_by")
                and a.get("window", {}).get("end"))


def _sync_board(st: dict, focus: str) -> None:
    """Reconcile state with the FOCUS: line, without ever letting it create.

    The board is the harness's. A FOCUS: naming an id nobody opened is how the
    budget used to reset itself, so it is adopted ONCE -- for a run that predates
    `redcat hypothesis` -- and never again. After that an unknown id changes
    nothing: the previous focus keeps accruing, and pacing._escape names anything
    left open over budget.
    """
    board = st.setdefault("hypotheses", {})
    if focus and focus not in board and not board:
        board[focus] = {"state": "live", "claim": "(adopted from hypotheses.md)",
                        "why": "", "since": ""}
    if not focus:
        st["current_hypothesis"] = ""          # explicit "-": unattributed effort
    elif focus in board:
        st["current_hypothesis"] = focus
    st["hypotheses_live"] = sorted(
        k for k, v in board.items()
        if v.get("state") not in ("refuted", "confirmed", "parked"))


def _pre(data: dict, rundir: Path, cfg: dict, log: events.Log, tool: str,
         tin: dict, cmd: str, eng: dict, scope: Scope, surfaces: list,
         target: str, focus: str, tenv: dict) -> int:
    """Decide, then record. The decision happens under the state lock so two
    concurrent calls cannot both pass a budget or a freeze."""
    with state.locked(rundir) as st:
        _sync_board(st, focus)
        ctx = Ctx(cfg=cfg, state=st, scope=scope, rundir=str(rundir),
                  fresh=(rundir / "logs/.fresh").is_file(),
                  root=cfg["_resolved"]["root"], authorized=_authorized(eng) or
                  not cfg.get("safety", {}).get("require_authorization", True),
                  objective_allows_destructive=not cfg.get("safety", {})
                  .get("block_target_destructive", True),
                  target_name=tenv.get("target_name", ""),
                  tun_dev=tenv.get("tun_dev", ""),
                  tun_ip=tenv.get("tun_ip", ""))
        # BEFORE the verdict, not after. The counter used to be updated further
        # down, so the first call after a journal write was still judged against
        # the stale count: the solver wrote its entry, was blocked anyway, and
        # spent four actions reading the guard's own source to find out why.
        # memory discipline: how long since the journal was written
        jp = rundir / "journal.md"
        try:
            import hashlib as _h
            jh = _h.sha256(jp.read_bytes()).hexdigest()[:16] if jp.is_file() else ""
        except Exception:
            jh = ""
        if jh and jh != st.get("journal_fp"):
            st["journal_fp"] = jh
            st["journal_stall"] = 0
        else:
            st["journal_stall"] = int(st.get("journal_stall", 0)) + 1

        verdict, msg = decide(tool, cmd, tin, ctx)
        st["experiments"] = int(st.get("experiments", 0)) + 1
        if focus:
            ph = st.setdefault("per_hypothesis", {}).setdefault(
                focus, {"spent": 0, "first_experiment": st["experiments"]})
            ph["spent"] = int(ph.get("spent", 0)) + 1
            ph["last_experiment"] = st["experiments"]
        fp = _fp(tool, cmd)
        r = st.setdefault("repeat", {}).setdefault(fp, {"count": 0, "same_result": 0})
        r["count"] += 1
        if target:
            b = st.setdefault("burst", {})
            now = time.time()
            win = int(cfg.get("guard", {}).get("burst_window_s", 60))
            if b.get("target") != target or now - b.get("window_start", 0) > win:
                st["burst"] = {"target": target, "window_start": now, "count": 1}
            else:
                b["count"] = b.get("count", 0) + 1
        exp = st["experiments"]

    log.append("tool.pre", tool=tool, command=cmd or None, target=target or None,
               surfaces=surfaces, exp=exp, hyp=focus or None,
               verdict=None if verdict == ALLOW else verdict)
    if verdict == BLOCK:
        log.append("guard.block", tool=tool, command=cmd or None,
                   target=target or None, surfaces=surfaces, hyp=focus or None,
                   reason=msg.splitlines()[1] if "\n" in msg else msg)
        sys.stderr.write(msg + "\n")
        return 2
    if verdict == WARN and msg:
        log.append("guard.warn", tool=tool, reason=msg)   # verbatim: a verdict cut mid-sentence is unactionable
        sys.stderr.write(msg + "\n")
    return 0


def _account_post(rundir: Path, cfg: dict, tin: dict, tool: str, cmd: str,
                  text: str, cls: str, blob: str | None, surfaces: list,
                  focus: str) -> None:
    """Accounting, separate from recording: counters the guard reads, the
    identical-result fingerprint, the progress stamp, and the debate turn flip."""
    with state.locked(rundir) as st:
        c = st.setdefault("conclusive", {"success": 0, "failure": 0, "inconclusive": 0})
        key = {"conclusive_success": "success", "conclusive_failure": "failure",
               "inconclusive": "inconclusive"}.get(cls)
        if key:
            c[key] = c.get(key, 0) + 1
        # per-hypothesis inconclusive count feeds the untestable-parking rule
        if cls == "inconclusive" and focus:
            ph = st.setdefault("per_hypothesis", {}).setdefault(focus, {"spent": 0})
            ph["inconclusive"] = int(ph.get("inconclusive", 0)) + 1
        elif cls == "conclusive_success" and focus:
            ph = st.setdefault("per_hypothesis", {}).setdefault(focus, {"spent": 0})
            ph["inconclusive"] = 0
        for s in surfaces:
            st.setdefault("surfaces", {})[s] = st.get("surfaces", {}).get(s, 0) + 1
        fp = _fp(tool, cmd)
        r = st.setdefault("repeat", {}).setdefault(fp, {"count": 1, "same_result": 0})
        import hashlib
        rh = hashlib.sha256(text.encode("utf-8", "replace")).hexdigest()[:16]
        r["same_result"] = r.get("same_result", 0) + 1 if r.get("hash") == rh else 0
        r["hash"] = rh
        if blob:
            r["blob"] = blob
        # progress = evidence actually moved (a conclusive win, new loot, a finding)
        if cls == "conclusive_success":
            loot = len(list((rundir / "loot").rglob("*"))) if (rundir / "loot").is_dir() else 0
            sig = f"{st['conclusive']['success']}:{loot}"
            if sig != st.get("progress", {}).get("last_fp"):
                st["progress"] = {"last_fp": sig,
                                  "last_experiment": st.get("experiments", 0)}
        # debate: writing the reply file hands the turn back to the critic
        if st.get("debate", {}).get("open") and st["debate"].get("turn") == "solver":
            fpath = str(tin.get("file_path") or "")
            if fpath.endswith(".debate_reply"):
                st["debate"]["turn"] = "critic"


def _post(data: dict, rundir: Path, cfg: dict, log: events.Log, tool: str,
          tin: dict, cmd: str, surfaces: list, target: str, focus: str) -> int:
    """Record the outcome: classify, store, account, and derive. Never blocks —
    PostToolUse runs after the call, so a failure here must not alter the hunt."""
    resp = data.get("tool_response")
    if isinstance(resp, str):
        text = resp
    elif isinstance(resp, dict):
        text = (resp.get("stdout") or "") + (resp.get("stderr") or "")
        if not text:
            text = json.dumps(resp, ensure_ascii=False)[:200000]
    else:
        text = "" if resp is None else str(resp)
    exit_code = None
    if isinstance(resp, dict):
        exit_code = resp.get("exit_code", resp.get("returncode"))

    root = cfg["_resolved"]["root"]
    cls, reason = classify.outcome(text, exit_code, root, tool)
    blob = None
    inline = None
    if len(text) <= int(cfg.get("logging", {}).get("blob_inline_max", 4096)):
        inline = text
        nbytes = len(text.encode("utf-8", "replace"))
    else:
        blob, nbytes = log.put_blob(text)

    # index_text makes the full result searchable even when it went to a blob;
    # Log.append owns the upsert now, so sidecar writers are covered too.
    ev = log.append("tool.post", index_text=text, tool=tool, command=cmd or None,
                    target=target or None, surfaces=surfaces, hyp=focus or None,
                    exit=exit_code,
                    cls=cls, reason=reason, bytes=nbytes, blob=blob, result=inline,
                    dur_ms=data.get("duration_ms"))

    _account_post(rundir, cfg, tin, tool, cmd, text, cls, blob, surfaces, focus)

    # flags (provider-agnostic: the objective decides what a flag means)
    for m in FLAG_RE.findall(text[:4000]):
        log.append("flag", value=m, target=target or None, source=tool)

    # cleanup ledger: anything written to a target host must be removable later
    if cfg.get("safety", {}).get("track_target_artifacts", True) and cmd:
        mw = TARGET_WRITE.search(cmd)
        if mw and target:
            p = next((g for g in mw.groups() if g), "")
            if p:
                log.append("artifact.written", host=target, path=p, how=tool)

    return 0


def main() -> int:
    phase = (sys.argv[1] if len(sys.argv) > 1 else "post").lower()
    data = _read_stdin()
    rundir = Path(data.get("cwd") or os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd())
    (rundir / "logs").mkdir(parents=True, exist_ok=True)
    (rundir / "logs/.hook_alive").write_text(str(int(time.time())))

    cfg = config.load_frozen(rundir)
    if cfg.get("_resolved", {}).get("fallback"):
        # Loud on purpose: the hook is the ONLY control, so enforcing an unfrozen
        # config means enforcing something the operator never launched.
        sys.stderr.write(
            "[hook] WARNING: no frozen config.json found — falling back to live "
            "defaults. Scope and budgets may not match this run. Fix: relaunch via "
            "`redcat run`, or `redcat doctor --fix`.\n")
    log = events.Log(rundir, cfg)
    tool = data.get("tool_name") or "?"
    tin = data.get("tool_input") or {}
    cmd = tin.get("command") or ""
    eng = _engagement(rundir)
    scope = _scope_with_pivot(rundir, cfg, eng, log)
    surfaces = classify.surfaces(cmd, cfg["_resolved"]["root"], tool)
    target = classify.target_key(cmd, cfg["_resolved"]["root"])
    focus = _focus(rundir)

    if phase == "pre":
        return _pre(data, rundir, cfg, log, tool, tin, cmd, eng, scope,
                    surfaces, target, focus, _target_env(rundir))
    return _post(data, rundir, cfg, log, tool, tin, cmd, surfaces, target, focus)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:      # the hook must never break the hunt
        sys.stderr.write(f"[hook] non-fatal: {type(e).__name__}: {e}\n")
        sys.exit(0)
