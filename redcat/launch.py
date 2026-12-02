"""Launch the solver and keep it alive across context overflow, crashes and usage
limits.

Ported from core/run_loop.sh, which was ported from redcat4's rc2_run_loop. Every
branch here was earned in production; the shape is unchanged. What changed is the
language, and the reason is a class of defect rather than taste.

The shell version computed in bash and reasoned in Python, passing data between them
over pipes and command substitution. Three failures in one afternoon all came from
that seam, and none of them named its own cause:

  * a provider printed one progress line to stdout, so `PREP="$(python3 - ...)"`
    captured it with the JSON, json.loads failed, rundir came back empty, and the run
    died further down with `cd: null directory` and a missing /config.json;
  * the watchdog read `idle` before assigning it, and `set -u` killed that subshell
    on its first pass of every run -- silently taking the hang-kill, the hook-alive
    gate and the objective-met stop with it;
  * the CLI refuses `--output-format stream-json` without `--verbose`, and nothing
    assembling an argv array in bash could check that, so claude exited in under a
    second and the only message was the launcher's own "hook never executed".

Here the data never leaves the process: config is a dict, the watchdog is a thread,
and the argv list is validated before anything runs. Shell remains for the two jobs
that are genuinely OS verbs -- tmux sessions and the VPN -- where the interface is an
exit code, not a structure.

Model settings are PORTED VERBATIM and must not be tuned here.
"""
from __future__ import annotations

import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

from . import config, engagement as E, index, learn, objective, report, state
from .kickoff import (build_kickoff, claude_args, pin_model,
                      roll_journal, target_env)
from .session import (askpass_setup, record_route, sidecar, tmux_alive, tmux_down,
                      tmux_kill_prefix, tmux_up, vpn_ensure)
from .paths import root as _root

USAGE_RE = re.compile(
    r"usage limit|rate limit exceeded|quota exceeded|too many requests|limit reached",
    re.I)
# The transport failed, so the attempt never got to try. stream-json reports this as
# terminal_reason=api_error; the human-readable line is "API Error: Can't reach the
# API server". Distinct from a usage limit, which means the API answered and said no.
API_ERR_RE = re.compile(
    r'"terminal_reason"\s*:\s*"api_error"|"api_error"\s*:\s*"[a-z_]+"'
    r"|API Error: Can't reach the API server|EAI_AGAIN|ENOTFOUND|ECONNREFUSED",
    re.I)
HOOK_GRACE_S = 120
POLL_S = 10


def _say(m: str = "") -> None:
    print(m, flush=True)


def prepare(r: Path, target: str, profile: str, engname: str, fresh: bool,
            lab: str) -> dict:
    """Resolve the target through its provider and scaffold the run directory."""
    cfg = config.resolve(profile)
    prov_name = cfg["profile"].get("provider", "generic")
    mod = __import__(f"providers.{prov_name}", fromlist=["*"])
    engname = engname or f"{prov_name}-{target}"
    engdir = E.create(engname, profile, [target])
    eng = E.load(engdir)
    ok, why = E.authorized(eng)
    if cfg["safety"].get("require_authorization", True) and not ok:
        raise SystemExit(f"[redcat] authorization missing ({why}) in "
                         f"{engdir}/engagement.toml")
    res = mod.start(mod.resolve(target, cfg), cfg)
    td = E.target_dir(engdir, res.get("name") or res["ip"])
    if fresh and td.exists():
        td.rename(td.with_name(td.name + f".bak.{int(time.time())}"))
    if fresh:
        # tmux sessions are named per TARGET, not per engagement, so a fresh run
        # against a machine someone already worked inherits the old sessions —
        # scrollback, running jobs and a cwd that no longer exists (the first fresh
        # run opened `rc_Handler_main` and got `getcwd() failed`). A session the
        # solver did not create is not a fresh start.
        base = f'{cfg["session"]["tmux_prefix"]}_{E.slug(res.get("name") or res["ip"])}'
        tmux_kill_prefix(base)
    td = E.scaffold_target(engdir, res, cfg)
    if res.get("id"):
        (td / "logs/.has_provider").write_text("1")
    if fresh:
        # Read mid-run by the watchers and the critic, which never saw argv. It
        # keeps recall off this machine's own history: suppressing the kickoff's
        # prior world model and leaving the corpus open would measure nothing.
        (td / "logs/.fresh").write_text("1\n")
    # One command, one target: complete the scope create() seeded with the raw
    # argument now that an address is known. Never widens an operator's own scope.
    note = E.seed_scope(engdir, target, res.get("ip", ""))
    if note:
        _say(f"[scope] {note}")
        eng = E.load(engdir)
    allow = (eng.get("scope") or {}).get("allow") or []
    if not allow:
        raise SystemExit(f"[redcat] no scope in {engdir}/engagement.toml — "
                         f"add [scope].allow")
    # Refuse rather than launch a run the hook will block on every call. A lab
    # machine gets a NEW address each time it is spawned, so an engagement written
    # against yesterday's address silently puts today's target out of scope. The
    # scope is the operator's, so this does not rewrite it -- but starting anyway
    # would burn the machine's clock producing nothing but scope denials.
    ip = res.get("ip", "")
    if ip and not any(_covers(a, ip) for a in allow):
        raise SystemExit(
            f"[redcat] {target} resolved to {ip}, which is NOT in this "
            f"engagement's scope ({', '.join(allow)}).\n"
            f"[redcat] A spawned lab machine changes address, so the scope is "
            f"stale. Every tool call would be blocked.\n"
            f"[redcat] Fix it in {engdir}/engagement.toml, or:\n"
            f"[redcat]   sed -i 's|^allow = .*|allow = [\"{ip}\"]|' "
            f"{engdir}/engagement.toml")
    vpn = (eng.get("network", {}) or {}).get("vpn", "")
    if not vpn and hasattr(mod, "vpn_profile"):
        vpn = mod.vpn_profile(cfg, lab)
    return {"cfg": cfg, "rundir": td, "engdir": engdir, "eng": eng, "res": res,
            "provider": prov_name, "vpn": vpn,
            "lab": lab or cfg.get("htb", {}).get("lab_kind", ""),
            # read back, never recomputed: scaffold_target already derived this from
            # slug(name or ip) and wrote it. Rebuilding it here from td.name agreed
            # only by coincidence, and a change to either would have silently given
            # the launcher a different session name than the one the kickoff hands
            # the solver.
            "tmux_base": E.target_env(td).get("tmux_base")
            or f'{cfg["session"]["tmux_prefix"]}_{td.name}'}


def _covers(pattern: str, ip: str) -> bool:
    """Does a scope entry cover this address? Delegated to the enforcing code.

    redcat/scope.py is what the hook actually uses, so asking it here means the
    launcher's pre-flight and the gate can never disagree about what is in scope.
    """
    from .scope import Scope
    return Scope(allow=[pattern], deny=[]).verdict(ip) == "allow"


def _experiments(rundir: Path) -> int:
    try:
        return int(state.read(rundir)["experiments"])
    except Exception:
        return 0


def watchdog(proc: subprocess.Popen, log: Path, rundir: Path, cfg: dict,
             hang_kill: int, first: bool, stop: threading.Event) -> None:
    """Kill a wedged attempt, refuse to run blind, and stop a finished solver.

    A thread, not a subshell: the shell version read an uninitialised counter on its
    first pass and died under `set -u`, so none of these three guards ever ran.
    """
    last, idle = -1, 0
    deadline = time.time() + HOOK_GRACE_S
    alive = rundir / "logs/.hook_alive"
    while not stop.wait(POLL_S):
        if proc.poll() is not None:
            return
        sz = log.stat().st_size if log.exists() else 0
        idle = 0 if sz != last else idle + POLL_S
        last = sz
        if idle >= hang_kill:
            _append(log, f"[redcat] no output for {hang_kill}s — killing attempt")
            proc.terminate()
            return
        if first and not alive.exists() and time.time() > deadline:
            _append(log, "[redcat] FATAL: the hook never fired — logging, scope "
                         "enforcement and the guard are DEAD. Run: redcat doctor --fix")
            proc.terminate()
            return
        try:
            if objective.complete(rundir, config.load_frozen(rundir)):
                _append(log, "[redcat] objective met — stopping the solver")
                proc.terminate()
                return
        except Exception:
            pass


def _append(p: Path, line: str) -> None:
    with p.open("a") as fh:
        fh.write(line + "\n")


def _provider_stop(rundir: Path, cfg: dict) -> None:
    prov = cfg["profile"].get("provider", "generic")
    if prov == "generic" or not cfg.get("htb", {}).get("stop_on_solve"):
        return
    tenv = target_env(rundir)
    if not tenv.get("target_id"):
        return
    mod = __import__(f"providers.{prov}", fromlist=["*"])
    _say(f"[redcat] provider stop: {mod.stop({'id': int(tenv['target_id'])}, cfg)}")


def finish(rundir: Path, cfg: dict, tmux_base: str, target: str,
           profile: str) -> None:
    try:
        index.reindex(rundir, cfg)
    except Exception:
        pass
    st = objective.status(rundir, cfg)
    _say(f"[redcat] objective {st['kind']}: {'MET' if st['done'] else 'NOT met'} "
         f"(need {st['need']}, have {st['have']})")
    try:
        with state.locked(rundir) as s:
            s["watchers_stop"] = True
    except Exception:
        pass
    tmux_down(f"{tmux_base}_critic")
    tmux_down(f"{tmux_base}_watch")
    for name, fn in (("report", report.render), ("proposals", learn.write)):
        try:
            _say(f"[redcat] {name} -> {fn(rundir)}")
        except Exception as e:
            _say(f"[redcat] {name} skipped: {type(e).__name__} {e}")
    _say(f"[redcat] state preserved for resume: {rundir}")
    _say(f"[redcat] re-run:  redcat run {target} --profile {profile}")


def _usage_backoff(rundir: Path, secs: int) -> None:
    slept = 0
    while slept < secs:
        try:
            if state.read(rundir).get("halted"):
                return
        except Exception:
            pass
        time.sleep(min(30, secs - slept))
        slept += 30


def _watch_cmd(r: Path, rundir: Path) -> str:
    return (f"python3 -c \"import sys;sys.path.insert(0,'{r}');"
            f"from redcat.watch import run;run('{rundir}')\"")


def _revive_watchers(r: Path, rundir: Path, base: str, deaths: int) -> int:
    """Put the watchers back. Same argument as the critic, one layer down.

    The flag watcher submits proof, the health watcher notices the box went away,
    and the status watcher writes status.md -- the file an operator reads and the
    board's own freshness check. One run lost all three and nothing said so: the
    only symptom was a status.md that stopped at minute two while the run went on
    for an hour, and the launcher revived the critic and not these.
    """
    if tmux_alive(f"{base}_watch"):
        return deaths
    deaths += 1
    _say(f"[redcat] the watchers are NOT running (death {deaths}) — restarting. "
         f"While they are down no flag is submitted and status.md is stale.")
    sidecar(f"{base}_watch", _watch_cmd(r, rundir), rundir)
    return deaths


def _revive_critic(r: Path, rundir: Path, cfg: dict, base: str, deaths: int) -> int:
    """Put the critic back, and keep saying so if it will not stay.

    It stops itself after critic.MAX_CONSECUTIVE_FAILURES failed model calls, which is
    right -- a critic that cannot reach a model is not a critic -- but it then wrote
    ONE note event and the launcher never looked. One engagement lost its reviewer
    four minutes in and ran for hours with no debate and no surrender audit, while a
    wrong "RULED OUT" stood unchallenged in its world model the whole time. An
    unattended run cannot afford a silent reviewer, so this reports on every attempt
    rather than once.
    """
    if not cfg["critic"]["enabled"] or tmux_alive(f"{base}_critic"):
        return deaths
    deaths += 1
    _say(f"[redcat] the critic is NOT running (death {deaths}) — restarting it. "
         f"While it is down there is no debate and no surrender audit.")
    sidecar(f"{base}_critic", f"bash '{r}/core/critic.sh' '{rundir}'", rundir)
    return deaths


def attempt_loop(rundir: Path, cfg: dict, args: list[str], env: dict,
                 tmux_base: str, root: Path | None = None) -> None:
    r = cfg["run"]
    logd = rundir / "logs"
    attempt = usage_waits = dead = critic_deaths = watch_deaths = 0
    while attempt < int(r["max_restarts"]):
        attempt += 1
        if root is not None:
            critic_deaths = _revive_critic(root, rundir, cfg, tmux_base, critic_deaths)
            watch_deaths = _revive_watchers(root, rundir, tmux_base, watch_deaths)
        log = logd / f"session_{time.strftime('%Y%m%d_%H%M%S')}_a{attempt}.log"
        _say(f"[redcat] attempt {attempt}/{r['max_restarts']} -> {log.name}")
        before = _experiments(rundir)
        stop = threading.Event()
        with log.open("wb") as fh:
            proc = subprocess.Popen(["claude", *args], stdout=fh, stderr=fh,
                                    cwd=str(rundir), env=env)
        wd = threading.Thread(target=watchdog, daemon=True,
                              args=(proc, log, rundir, cfg, int(r["hang_kill_s"]),
                                    attempt == 1, stop))
        wd.start()
        rc = proc.wait()
        stop.set()
        if not (logd / ".hook_alive").exists():
            print("[redcat] ABORT: hook never executed. Nothing was logged and "
                  "nothing was enforced.", file=sys.stderr, flush=True)
            print("[redcat] fix:   redcat doctor --fix   then re-run",
                  file=sys.stderr, flush=True)
            raise SystemExit(3)
        if objective.complete(rundir, config.load_frozen(rundir)):
            _say("[redcat] OBJECTIVE MET")
            try:
                _provider_stop(rundir, cfg)
            except Exception as e:
                _say(f"[redcat] provider stop skipped: {type(e).__name__} {e}")
            tmux_kill_prefix(tmux_base)
            return
        tail = "\n".join(log.read_text(errors="replace").splitlines()[-80:])
        # Checked BEFORE the dead-attempt count, because an unreachable API is exactly
        # the case that produces zero tool calls through no fault of the solver.
        if API_ERR_RE.search(tail) and not USAGE_RE.search(tail):
            usage_waits += 1
            if usage_waits > int(r["usage_max_waits"]):
                _say(f"[redcat] the API has been unreachable {usage_waits} times — stopping")
                return
            attempt -= 1          # a transport failure does NOT consume a restart
            _say(f"[redcat] the API was unreachable, not the solver — backing off "
                 f"{r['api_error_backoff_s']}s (wait {usage_waits}/{r['usage_max_waits']}). "
                 f"This attempt is NOT counted as dead.")
            _usage_backoff(rundir, int(r["api_error_backoff_s"]))
            continue
        if USAGE_RE.search(tail):
            usage_waits += 1
            if usage_waits > int(r["usage_max_waits"]):
                _say(f"[redcat] usage limit hit {usage_waits} times — stopping")
                return
            attempt -= 1          # a wait does NOT consume a restart
            _say(f"[redcat] usage limit — backing off {r['usage_backoff_s']}s "
                 f"(wait {usage_waits}/{r['usage_max_waits']}), then resuming from disk")
            _usage_backoff(rundir, int(r["usage_backoff_s"]))
            continue
        if _experiments(rundir) == before:
            dead += 1
            _say(f"[redcat] attempt produced no tool calls ({dead}/{r['dead_attempts_stop']})")
            if dead >= int(r["dead_attempts_stop"]):
                _say(f"[redcat] {dead} consecutive dead attempts — stopping (check {log})")
                return
        else:
            dead = 0
        if rc == 0:
            _say("[redcat] solver exited cleanly without meeting the objective")
            if cfg["critic"]["enabled"] and os.environ.get("NO_SURRENDER", "0") != "1":
                if _surrender_reopened(rundir):
                    _say("[redcat] surrender audit re-opened the blocker — relaunching")
                    continue
            _say("[redcat] blocker stands")
            return
        _say(f"[redcat] attempt exited rc={rc} — relaunching from disk memory")


def _surrender_reopened(rundir: Path) -> bool:
    """Let the critic audit the blocker against the evidence.

    The failure this guards is a surface judged dead on a test that never reached it.
    The audit's own return value is used directly: the shell version captured it
    through a pipe, where losing `pipefail` would have inverted the decision and
    relaunched every finished run to max_restarts.
    """
    from .critic import surrender_audit
    try:
        return surrender_audit(str(rundir)) == 0
    except Exception as e:
        _say(f"[redcat] surrender audit skipped: {type(e).__name__} {e}")
        return False


def _dry_run(p: dict, args: list[str], sudo: str, core: Path) -> int:
    cfg, rundir = p["cfg"], p["rundir"]
    _say("── dry run ──")
    _say(f"rundir      : {rundir}")
    _say(f"target      : {p['res'].get('name') or ''} "
         f"({p['res'].get('ip','')})".replace(" ()", ""))
    _say(f"model       : {pin_model(cfg)}   (pinned per config/defaults.toml [model])")
    _say(f"prompt mode : {cfg['prompt']['mode']}  core={core.stat().st_size} bytes")
    _say(f"tmux        : {p['tmux_base']}_main")
    shown = " ".join(a if a.startswith("-") else f"<{len(a)} bytes>" for a in args)
    _say(f"claude {shown}")
    _say(f"sudo        : {sudo}")
    _say(f"lab         : {p['lab'] or '?'}  (--lab machine|prolab)")
    _say(f"vpn         : {p['vpn'] or '<none configured>'}  "
         f"(enabled={cfg['net']['vpn_enabled']}; a dry run connects nothing)")
    _say("── kickoff ──")
    _say((rundir / "logs/kickoff.txt").read_text().rstrip())
    return 0


def _parse(argv: list[str]) -> dict:
    a = {"target": "", "profile": "htb-box", "engagement": "", "notes": "",
         "fresh": False, "dry": False, "lab": ""}
    i = 0
    while i < len(argv):
        x = argv[i]
        if x in ("--profile", "--lab", "--engagement", "--notes"):
            if i + 1 >= len(argv):
                raise SystemExit(f"{x} needs a value")
            a[{"--profile": "profile", "--lab": "lab",
               "--engagement": "engagement", "--notes": "notes"}[x]] = argv[i + 1]
            i += 2
        elif x == "--fresh":
            a["fresh"] = True; i += 1
        elif x == "--dry-run":
            a["dry"] = True; i += 1
        elif x.startswith("-"):
            raise SystemExit(f"unknown flag: {x}")
        else:
            a["target"] = x; i += 1
    if not a["target"]:
        raise SystemExit("usage: redcat run <target> [--profile p] [--engagement e]")
    return a


def main(argv: list[str]) -> int:
    a = _parse(argv)
    r = _root()
    # ONE .env parser. The shell sourced this file while config.load_dotenv parsed it
    # line by line, so the same file meant two different things: a token pasted across
    # two lines left bash running its tail as a command and exporting nothing, while
    # the Python reader silently skipped the continuation and reported the truncated
    # value as present. Everything downstream then failed naming something else.
    env = dict(os.environ)
    env.update(config.load_dotenv(r))
    if not env.get("CLAUDE_CODE_OAUTH_TOKEN"):
        raise SystemExit("[redcat] no CLAUDE_CODE_OAUTH_TOKEN — run: redcat init "
                         "(claude setup-token)")
    # An API key would override subscription OAuth and bill per token. Never both.
    env.pop("ANTHROPIC_API_KEY", None)

    p = prepare(r, a["target"], a["profile"], a["engagement"], a["fresh"], a["lab"])
    cfg, rundir = p["cfg"], p["rundir"]
    state.reset_transient(rundir)
    roll_journal(rundir, cfg)

    logd = rundir / "logs"
    logd.mkdir(parents=True, exist_ok=True)
    tmpdir = rundir / "tmp"
    tmpdir.mkdir(parents=True, exist_ok=True)
    env["TMPDIR"] = str(tmpdir)
    env["CLAUDE_CODE_PROMPT_CACHE_TTL"] = str(cfg["model"]["prompt_cache_ttl"])
    env["CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL"] = \
        str(cfg["model"]["subagent_prompt_cache_ttl"])
    env["DISABLE_AUTOUPDATER"] = "1"
    env["CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS"] = "0"
    sudo = askpass_setup(tmpdir, env) if cfg["net"]["askpass"] else "sudo -n"
    env["SUDO_A"] = sudo

    # The kickoff names the interface that carries the route and the address to bind a
    # handler to, both read from target.env — so the route must be resolved BEFORE it
    # is composed. While this ran afterwards, every first run of a target shipped
    # "Route to the target: ?" and the callback advice was blank. A dry run stays
    # offline and says so.
    if not a["dry"] and p["res"].get("ip"):
        if cfg["net"]["vpn_enabled"]:
            vpn_ensure(r, p["res"]["ip"], p["vpn"] or env.get("HTB_OVPN", ""),
                       logd / "openvpn.log", int(cfg["net"]["route_wait_s"]), env,
                       pin=bool(cfg["net"]["pin_target_route"]))
        record_route(rundir, p["res"]["ip"])

    kickoff = build_kickoff(rundir, a["notes"], bool(a.get("fresh")))
    (logd / "kickoff.txt").write_text(kickoff + "\n")
    core = r / cfg["prompt"]["core"]
    (logd / "system_prompt.txt").write_text(core.read_text())
    args = claude_args(r, cfg, kickoff, core)

    if a["dry"]:
        return _dry_run(p, args, sudo, core)

    base = p["tmux_base"]
    tmux_up(f"{base}_main", rundir)
    env["RC_TMUX"] = f"{base}_main"
    # ONE critic + ONE watcher. redcat4 ran five model sidecars across two tmux
    # sessions plus four backgrounded shell watchers whose PIDs it tracked by hand.
    if cfg["critic"]["enabled"]:
        sidecar(f"{base}_critic", f"bash '{r}/core/critic.sh' '{rundir}'", rundir)
        _say(f"[redcat] critic sidecar -> tmux attach -t {base}_critic")
    sidecar(f"{base}_watch", _watch_cmd(r, rundir), rundir)
    _say(f"[redcat] watchers (flag/health/status) -> tmux attach -t {base}_watch")
    _say(f"[redcat] live board:  redcat attach {rundir.name}")

    # refuse to run blind
    (logd / ".hook_alive").unlink(missing_ok=True)
    try:
        attempt_loop(rundir, cfg, args, env, base, root=r)
    finally:
        finish(rundir, cfg, base, a["target"], a["profile"])
    return 0
