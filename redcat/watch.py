"""Background watchers: flag submission and target health. One process, one loop.

redcat4 ran these as four separate backgrounded shell functions whose PIDs the
launcher tracked and killed by hand, all coordinating through a logs/.stop file
that was NOT cleared on resume — so on every relaunch each watcher saw the stale
flag at its first check and exited at t=0, silently disabling flag submission,
the guard and the health signal. Here they are threads in one process that read
the single state object.
"""
from __future__ import annotations

import socket
import sys
import threading
import time
from pathlib import Path

from . import config, events, index, objective, state


def _provider(cfg: dict):
    name = cfg["profile"].get("provider", "generic")
    return __import__(f"providers.{name}", fromlist=["*"]), name


def _target(rundir: Path) -> dict:
    from . import engagement as E
    return E.target_env(rundir)   # engagement writes target.env, so it parses it


# objective owns logs/.accepted: it is the module that decides what "done" means
from .objective import accepted as _accepted, mark_accepted as _mark_accepted


def flag_watcher(rundir: Path, cfg: dict, log: events.Log, stop: threading.Event) -> None:
    """Submit captured proof through the provider, once per kind, with an
    integrity check: user and root values are never equal on a real lab, so a
    mis-written flags.txt that repeats one value would otherwise be ACCEPTED by
    the API as a false win."""
    mod, pname = _provider(cfg)
    tenv = _target(rundir)
    mid = tenv.get("target_id") or ""
    rejected: set[str] = set()
    while not stop.is_set():
        try:
            flags = objective._flags(rundir)
            if flags.get("user") and flags.get("user") == flags.get("root"):
                log.append("note", text="INTEGRITY: user and root values are identical — "
                                        "refusing to submit; fix flags.txt")
            else:
                for kind, val in flags.items():
                    if kind in _accepted(rundir) or f"{kind}:{val}" in rejected:
                        continue
                    if not mid:
                        _mark_accepted(rundir, kind)   # no channel: presence is the record
                        log.append("flag", kind=kind, value=val, submitted=False,
                                   note="no provider submission channel")
                        continue
                    ok, msg = mod.submit_proof({"id": int(mid)}, kind, val, cfg)
                    log.append("flag", kind=kind, value=val, submitted=True,
                               accepted=ok, response=msg[:300])
                    if ok:
                        _mark_accepted(rundir, kind)
                    else:
                        rejected.add(f"{kind}:{val}")   # never hammer a rejected value
                        # a rejected flag is a RESULT, not noise: the operator needs
                        # to know the proof was not accepted
                        sys.stderr.write(f"[flags] {kind} REJECTED by the provider: "
                                         f"{msg[:160]}\n")
        except Exception as e:
            # A swallowed submission failure costs the operator a result, which is
            # the one place in this file where silence is not acceptable.
            msg = f"flag submission FAILED: {type(e).__name__}: {e}"
            log.append("note", actor="watcher", level="error", text=msg)
            sys.stderr.write(f"[flags] {msg}\n")
            try:
                (Path(rundir) / "logs/.flag_errors").open("a").write(
                    f"{events.utc()} {msg}\n")
            except Exception:
                pass
        stop.wait(20)


def _up(host: str, ports: list[int], timeout: float = 3.0) -> bool:
    for p in ports:
        try:
            with socket.create_connection((host, int(p)), timeout=timeout):
                return True
        except Exception:
            continue
    return False


def _record_route(rundir: Path, ip: str, log: events.Log) -> dict:
    """Keep target.env's tun_dev/tun_ip true. The interface that reaches a target is
    per-target, and more than one tunnel is normal — a lab and a client VPN, or a
    Pro Lab and a machine, can be up at the same time."""
    from . import route
    r = route.write_tun(rundir, ip)
    log.append("health", state="route", ip=ip, dev=r.get("dev") or None,
               src=r.get("src") or None,
               index_text=route.describe(ip))
    return r


def health_watcher(rundir: Path, cfg: dict, log: events.Log, stop: threading.Event) -> None:
    """A box that rebooted or respawned on a new IP makes every command fail. Without
    this signal the agent reads that as a broken exploit and refutes a live path."""
    h = cfg["health"]
    if not h.get("enabled", True):
        return
    mod, pname = _provider(cfg)
    tenv = _target(rundir)
    ip = tenv.get("target_ip", "")
    ports = [int(x) for x in h.get("ports", [22, 80, 443])]
    last = None
    down_since = 0.0
    last_dev = None
    while not stop.is_set() and ip:
        up = _up(ip, ports)
        from . import route as _route
        dev = (_route.route_for(ip) or {}).get("dev")
        if dev != last_dev:
            # the link to this target changed: a tunnel came up, went down, or
            # another one took the route. A handler bound to the old interface is
            # now listening on the wrong link.
            r = _record_route(rundir, ip, log)
            if last_dev is not None:
                (rundir / "target_health.md").write_text(
                    f"# target health\nstate: ROUTE CHANGED\nip: {ip}\n"
                    f"interface: {last_dev} -> {r.get('dev') or 'none'}\n"
                    f"our address on it: {r.get('src') or '?'}\n"
                    f"checked: {events.utc()}\n\n"
                    f"Rebind any listener or handler to {r.get('dev') or 'the new interface'} "
                    f"and use {r.get('src') or 'the new address'} as the callback "
                    f"address. A shell cannot come back on an interface that no "
                    f"longer carries the route.\n")
            last_dev = dev
        if up != last:
            (rundir / "target_health.md").write_text(
                f"# target health\nstate: {'UP' if up else 'DOWN'}\nip: {ip}\n"
                f"checked: {events.utc()}\nports probed: {ports}\n"
                + ("" if up else "\nEvery command against this host is INCONCLUSIVE "
                                 "while it is DOWN. Do not refute a hypothesis on a "
                                 "result collected now.\n"))
            log.append("health", state="up" if up else "down", ip=ip)
            last = up
            down_since = 0.0 if up else time.time()
        if not up and down_since and time.time() - down_since > int(h.get("ip_recheck_s", 90)):
            down_since = time.time()
            try:
                mid = tenv.get("target_id")
                if mid and pname != "generic":
                    a = mod.active(cfg).get("info") or {}
                    new = a.get("ip")
                    if new and new != ip:
                        (rundir / "target.env").write_text(
                            (rundir / "target.env").read_text().replace(
                                f'target_ip="{ip}"', f'target_ip="{new}"'))
                        (rundir / "target_health.md").write_text(
                            f"# target health\nstate: MOVED\nold ip: {ip}\nnew ip: {new}\n"
                            f"checked: {events.utc()}\n\nTARGET MOVED — target.env is "
                            f"updated. Stop acting on the old address.\n")
                        log.append("health", state="moved", ip=new, old_ip=ip)
                        ip = new
                        last = None
                        last_dev = None   # force a re-resolve for the new address
            except Exception:
                pass
        stop.wait(int(h.get("interval_s", 30)))


def status_writer(rundir: Path, cfg: dict, log: events.Log, stop: threading.Event) -> None:
    """status.md plus recall.md. recall was defined and never called, so the file
    prompt/system.md tells the agent to read did not exist during a run."""
    last_terms: list[str] = []
    while not stop.is_set():
        try:
            write_status(rundir, cfg)
        except Exception:
            pass
        try:
            from . import recall
            terms = recall.terms_for(rundir, cfg)
            # only rewrite when the observed surfaces changed: redcat4 regenerated
            # this every tick regardless, which is noise in the run dir
            if terms and terms != last_terms:
                recall.write_recall(Path(rundir), terms)
                last_terms = terms
        except Exception:
            pass
        stop.wait(int(cfg["session"].get("status_interval_s", 120)))


def _board_line(st: dict) -> str:
    """The board in one line. Evidence counts classified tool RESULTS, so it read
    zero while six hypotheses had been refuted on their own merits: a refutation
    is a verdict on a question, and since the board moved into the log that is
    where it lives."""
    board = st.get("hypotheses") or {}
    if not board:
        return "board: nothing opened yet"
    by: dict = {}
    for r in board.values():
        k = r.get("state", "?")
        by[k] = by.get(k, 0) + 1
    closed = sum(v for k, v in by.items() if k in ("refuted", "confirmed", "parked"))
    parts = ", ".join(f"{k} {v}" for k, v in sorted(by.items()))
    return (f"board: {len(board)} hypotheses ({parts}) — {closed} closed, "
            f"{by.get('live', 0)} live")


def write_status(rundir: Path, cfg: dict) -> Path:
    db = Path(rundir) / cfg["logging"]["index"]
    if db.exists():
        try:
            c = index.connect(db)
            comp = index.complexity(c)
            c.close()
            with state.locked(rundir) as stw:
                stw["complexity"] = comp
        except Exception:
            pass
    st = state.read(rundir)
    obj = objective.status(rundir, cfg)
    tenv = _target(rundir)
    L = [f"# {cfg.get('meta', {}).get('name', 'redcat')} status — {events.utc()}", "",
         f"target: {tenv.get('target_name','?')} ({tenv.get('target_ip','?')})",
         f"objective ({obj['kind']}): {'MET' if obj['done'] else 'open'} "
         f"need={obj['need']} have={obj['have']}",
         f"experiments: {st['experiments']}/{cfg['budget']['ceiling']}",
         f"evidence: win={st['conclusive'].get('success',0)} "
         f"refuted={st['conclusive'].get('failure',0)} "
         f"inconclusive={st['conclusive'].get('inconclusive',0)}",
         # The board, which is where a refutation lives now. Evidence counts
         # classified tool results and so reported nothing while six hypotheses
         # had been refuted on their own merits.
         _board_line(st)]
    cx = st.get("complexity") or {}
    if cx:
        L.append(f"complexity: {cx.get('band')} (score {cx.get('score')}: "
                 f"{cx.get('hosts')} hosts, {cx.get('subnets')} subnets, "
                 f"{cx.get('domains')} domains, {cx.get('surfaces')} surfaces)")
    if st.get("halted"):
        L.append("HALTED by operator")
    if st.get("debate", {}).get("open"):
        L.append(f"DEBATE open: round {st['debate']['round']} turn={st['debate']['turn']}")
    db = Path(rundir) / cfg["logging"]["index"]
    if db.exists():
        try:
            c = index.connect(db)
            L += ["", "## surfaces (calls / wins / inconclusive)"]
            for r in index.surface_coverage(c):
                L.append(f"  {r['surface']:14} {r['calls']:4} / {r['wins'] or 0:3} / "
                         f"{r['inconclusive'] or 0:3}")
            c.close()
        except Exception:
            pass
    p = Path(rundir) / "status.md"
    p.write_text("\n".join(L) + "\n")
    return p


def run(rundir: str | Path) -> int:
    rundir = Path(rundir).resolve()
    cfg = config.load_frozen(rundir, strict=True)
    log = events.Log(rundir, cfg)
    stop = threading.Event()
    ts = [threading.Thread(target=f, args=(rundir, cfg, log, stop), daemon=True)
          for f in (flag_watcher, health_watcher, status_writer)]
    for t in ts:
        t.start()
    # the ONE exit condition, read from state — not a dotfile left over from a prior run
    while True:
        s = state.read(rundir)
        if s.get("watchers_stop"):
            break
        if objective.complete(rundir, cfg):
            break
        time.sleep(5)
    stop.set()
    return 0
