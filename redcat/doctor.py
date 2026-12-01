"""The handoff gate. Every external dependency is DECLARED in config/toolchain.toml
and checked here, with a severity and a fix. Dependencies are LOOKED UP,
never executed. "It works on my machine" was redcat4's
real portability story: ~/files_etc/SecLists, /home/kali/... paths, a Windows HAR
folder, user-scope MCP servers and an IDA license, none of them declared anywhere.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

from . import config
from .paths import root

OK, DEGRADED, BLOCKER = "ok", "degraded", "blocker"


def _probe(cmd: str, timeout: int = 12) -> tuple[bool, str]:
    """Run a command and return (ok, first line). Used by `redcat fetch` for git,
    NOT for dependency checks — those only look, see _find."""
    try:
        p = subprocess.run(cmd, shell=True, capture_output=True, text=True,
                           timeout=timeout, stdin=subprocess.DEVNULL)
        out = [l for l in (p.stdout or p.stderr or "").strip().splitlines() if l.strip()]
        return p.returncode == 0, (out[0][:70] if out else "")
    except Exception as e:
        return False, type(e).__name__


def _find(spec: dict) -> tuple[bool, str]:
    """Can this be FOUND with the privileges we have? Nothing is executed.

    Doctor used to run `<tool> --version` on every entry. That was wrong three ways:
    it executed third-party code just to take inventory; a tool that reads the
    terminal (penelope calls termios.tcgetattr at module level) reported a WORKING
    tool as broken, so entries needed a `pty` flag and a `script -qec` wrapper; and
    msfconsole/ida made a health check take tens of seconds. Presence on PATH is
    what the question actually was.

    `find` is one name or several alternates — the first that resolves wins, which
    is how impacket is found whether it is packaged (`impacket-secretsdump`) or
    installed from pip (`secretsdump.py`).
    """
    cands = spec.get("find") or []
    if isinstance(cands, str):
        cands = [cands]
    for c in cands:
        hit = shutil.which(c)
        if hit:
            return True, hit
    return False, ""


def _check_required(tc: dict) -> list[tuple[str, str, str]]:
    out = []
    for name, spec in tc.get("required", {}).items():
        ok, where = _find(spec)
        if not ok:
            out.append((BLOCKER, name, spec.get("hint", "not found on PATH")))
            continue
        # the one version that is free to know: we are running on it, so reading
        # sys.version_info executes nothing.
        mv = spec.get("min_python")
        if mv:
            want = tuple(int(x) for x in str(mv).split("."))
            if sys.version_info[:len(want)] < want:
                out.append((BLOCKER, name,
                            f"{where} — running {sys.version.split()[0]}, "
                            f"need >= {mv} (tomllib)"))
                continue
        out.append((OK, name, where))
    return out


def _check_optional(tc: dict) -> list[tuple[str, str, str]]:
    out = []
    for name, spec in tc.get("optional", {}).items():
        ok, where = _find(spec)
        out.append((OK, name, where) if ok
                   else (DEGRADED, name, f"absent — loses: {spec.get('loses','')}"))
    return out


def _check_data(tc: dict, r: Path) -> list[tuple[str, str, str]]:
    out = []
    for name, spec in tc.get("data", {}).items():
        probe = r / spec["path"] / spec.get("probe_file", "")
        out.append((OK, f"data:{name}", str(r / spec["path"])) if probe.is_file()
                   else (DEGRADED, f"data:{name}",
                         f"not fetched — run: redcat fetch {name}"))
    return out


def _check_secrets(r: Path) -> list[tuple[str, str, str]]:
    """Presence only. A secret is never printed, not even partially."""
    out = []
    env = config.load_dotenv(r)
    if env.get("CLAUDE_CODE_OAUTH_TOKEN") or os.environ.get("CLAUDE_CODE_OAUTH_TOKEN"):
        out.append((OK, "CLAUDE_CODE_OAUTH_TOKEN", "present"))
    else:
        out.append((BLOCKER, "CLAUDE_CODE_OAUTH_TOKEN",
                    "run `claude setup-token`, then put it in .env"))
    if (r / ".env").is_file():
        mode = oct((r / ".env").stat().st_mode & 0o777)
        out.append((OK if mode == "0o600" else DEGRADED, ".env perms",
                    f"{mode}" + ("" if mode == "0o600" else " — run: chmod 600 .env")))
    else:
        out.append((DEGRADED, ".env", "absent — run: redcat init"))
    return out


def _check_provider(cfg: dict) -> list[tuple[str, str, str]]:
    if not cfg.get("htb", {}).get("enabled"):
        return []
    try:
        from providers import htb
        tok = htb.token(cfg)
        if not tok:
            return [(DEGRADED, "htb token",
                     f"none yet — drop a logged-in HAR in "
                     f"{cfg['htb']['har_src']}/ (auto-extracted)")]
        if htb.token_live(cfg, tok):
            c = htb.jwt_claims(tok)
            return [(OK, "htb token", f"live (aud={c.get('aud','?')})")]
        return [(DEGRADED, "htb token",
                 "expired — drop a fresh HAR; redcat refreshes it itself")]
    except Exception as e:
        return [(DEGRADED, "htb token", f"check failed: {type(e).__name__}")]


def _check_runs(r: Path) -> list[tuple[str, str, str]]:
    """Per-run health: a drifted index makes every downstream signal wrong, and an
    absolute hook path is how redcat4's hook died silently."""
    out, drift, abs_paths = [], [], []
    for td in (r / "var/engagements").glob("*/targets/*"):
        if not (td / "config.json").is_file():
            continue
        try:
            from . import index as _ix
            v = _ix.verify(td, config.load_frozen(td))
            if not v["in_sync"]:
                drift.append(f"{td.parent.parent.name}/{td.name}: "
                             f"{len(v['missing'])}/{v['events']}")
        except Exception:
            pass
        sj = td / ".claude/settings.json"
        if sj.is_file() and "/home/" in sj.read_text():
            abs_paths.append(str(sj.relative_to(r)))
    out.append((OK, "event index in sync", "every run's index matches its log")
               if not drift else
               (DEGRADED, "event index in sync",
                "drifted: " + "; ".join(drift[:3]) + " — run: redcat reindex"))
    if abs_paths:
        out.append((DEGRADED, "hook paths",
                    f"{len(abs_paths)} run(s) carry an absolute hook path — "
                    f"run: redcat doctor --fix"))
    return out


def run(cfg: dict | None = None, r: Path | None = None) -> list[tuple[str, str, str]]:
    """-> [(severity, what, detail)]. severity: ok | degraded | blocker"""
    r = r or root()
    cfg = cfg or config.resolve()
    tc = config.load_toml(r / "config/toolchain.toml")
    rows: list[tuple[str, str, str]] = []
    rows += _check_required(tc)
    rows += _check_optional(tc)
    rows += _check_data(tc, r)
    rows += _check_secrets(r)
    rows += _check_provider(cfg)
    rows += _check_runs(r)
    for sev, what, det in config.check(cfg, r):
        rows.append((BLOCKER if sev == "blocker" else DEGRADED, f"config:{what}", det))
    rows += _hook_selfcheck(r)
    return rows


def _hook_selfcheck(r: Path) -> list[tuple[str, str, str]]:
    import json, tempfile
    out = []
    with tempfile.TemporaryDirectory() as td:
        d = Path(td)
        (d / "logs").mkdir()
        (d / "engagement.toml").write_text(
            '[authorization]\nclient="selfcheck"\nauthorized_by="doctor"\n'
            '[authorization.window]\nend="2099-01-01"\n'
            '[scope]\nallow=["10.0.0.0/8"]\ndeny=["10.0.0.9"]\n')
        config.freeze(config.resolve("htb-box"), d / "config.json")
        hook = r / "core/hook.py"

        def call(payload: dict) -> int:
            p = subprocess.run(["python3", str(hook), "pre"],
                               input=json.dumps(payload), capture_output=True,
                               text=True, timeout=30)
            return p.returncode

        allow_rc = call({"cwd": str(d), "tool_name": "Bash",
                         "tool_input": {"command": "nmap -sV 10.0.0.5"}})
        block_rc = call({"cwd": str(d), "tool_name": "Bash",
                         "tool_input": {"command": "nmap 10.0.0.9"}})
        wrote = (d / "logs/events.jsonl").is_file() and (d / "logs/.hook_alive").is_file()
        out.append((OK, "hook allows in-scope", "exit 0") if allow_rc == 0
                   else (BLOCKER, "hook allows in-scope",
                         f"exit {allow_rc} — a working hook must NOT block this"))
        out.append((OK, "hook blocks out-of-scope", "exit 2") if block_rc == 2
                   else (BLOCKER, "hook blocks out-of-scope",
                         f"exit {block_rc} — scope is NOT being enforced"))
        out.append((OK, "hook writes events", "events.jsonl + .hook_alive") if wrote
                   else (BLOCKER, "hook writes events",
                         "nothing logged — the evidence layer is dead"))
    return out


def fix(r: Path | None = None) -> list[str]:
    """Only reversible, obvious repairs. Never touches .env or engagement scope."""
    r = r or root()
    done = []
    for s in (r / "var/engagements").glob("*/targets/*/.claude/settings.json"):
        if "/home/" in s.read_text():
            td = s.parent.parent
            try:
                from . import config as C, engagement as E
                cfg = C.load_frozen(td)
                rel = os.path.relpath(r / "core/hook.py", td)
                import json
                s.write_text(json.dumps({"hooks": {
                    ph: [{"matcher": "", "hooks": [{"type": "command",
                          "command": f'python3 "$CLAUDE_PROJECT_DIR/{rel}" {ph[:3].lower()}'}]}]
                    for ph in ("PreToolUse", "PostToolUse")}}, indent=2) + "\n")
                done.append(f"rewrote relative hook path: {s.relative_to(r)}")
            except Exception as e:
                done.append(f"could not fix {s}: {e}")
    for ln in (r / "var/engagements").glob("*/targets/*/.claude/*"):
        if ln.is_symlink() and not ln.exists():
            ln.unlink()
            done.append(f"removed broken symlink: {ln.name}")
    envf = r / ".env"
    if envf.is_file() and oct(envf.stat().st_mode & 0o777) != "0o600":
        envf.chmod(0o600)
        done.append("chmod 600 .env")
    (r / "var/state").mkdir(parents=True, exist_ok=True)
    (r / "var/har").mkdir(parents=True, exist_ok=True)
    return done


def fetch(names: list[str] | None = None, r: Path | None = None) -> list[str]:
    r = r or root()
    tc = config.load_toml(r / "config/toolchain.toml")
    out = []
    for name, spec in tc.get("data", {}).items():
        if names and name not in names:
            continue
        dest = r / spec["path"]
        if (dest / spec.get("probe_file", "")).is_file():
            out.append(f"{name}: already present")
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        if not shutil.which("git"):
            out.append(f"{name}: git missing")
            continue
        cmd = (f'git clone --depth 1 --branch {spec["ref"]} {spec["url"]} "{dest}"'
               if not dest.exists() else f'git -C "{dest}" fetch --depth 1 origin {spec["ref"]}')
        ok, msg = _probe(cmd, timeout=1800)
        out.append(f"{name}: {'fetched ' + spec['ref'] if ok else 'FAILED ' + msg}")
    return out
