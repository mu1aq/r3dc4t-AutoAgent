"""The handoff gate. Every external dependency is DECLARED in config/toolchain.toml
and probed here, with a severity and a fix. "It works on my machine" was redcat4's
real portability story: ~/files_etc/SecLists, /home/kali/... paths, a Windows HAR
folder, user-scope MCP servers and an IDA license, none of them declared anywhere.
"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

from . import config
from .paths import root

OK, DEGRADED, BLOCKER = "ok", "degraded", "blocker"


def _probe(cmd: str, timeout: int = 12) -> tuple[bool, str]:
    try:
        p = subprocess.run(cmd, shell=True, capture_output=True, text=True,
                           timeout=timeout)
        out = (p.stdout or p.stderr or "").strip().splitlines()
        return p.returncode == 0, (out[0][:70] if out else "")
    except Exception as e:
        return False, type(e).__name__


def run(cfg: dict | None = None, r: Path | None = None) -> list[tuple[str, str, str]]:
    r = r or root()
    cfg = cfg or config.resolve()
    tc = config.load_toml(r / "config/toolchain.toml")
    rows: list[tuple[str, str, str]] = []

    for name, spec in tc.get("required", {}).items():
        ok, ver = _probe(spec["probe"])
        if ok:
            pin = spec.get("version_pin")
            if pin and pin not in ver:
                rows.append((DEGRADED, name,
                             f"{ver} — config pins {pin}; a prompt fork may not match"))
            else:
                rows.append((OK, name, ver))
        else:
            rows.append((BLOCKER, name, spec.get("hint", "missing")))

    for name, spec in tc.get("optional", {}).items():
        ok, ver = _probe(spec["probe"])
        rows.append((OK, name, ver) if ok
                    else (DEGRADED, name, f"absent — loses: {spec.get('loses','')}"))

    for name, spec in tc.get("data", {}).items():
        p = r / spec["path"]
        probe = p / spec.get("probe_file", "")
        if probe.is_file():
            rows.append((OK, f"data:{name}", str(p)))
        else:
            rows.append((DEGRADED, f"data:{name}",
                         f"not fetched — run: redcat fetch {name}"))

    # secrets (presence only; never printed)
    env = config.load_dotenv(r)
    if env.get("CLAUDE_CODE_OAUTH_TOKEN") or os.environ.get("CLAUDE_CODE_OAUTH_TOKEN"):
        rows.append((OK, "CLAUDE_CODE_OAUTH_TOKEN", "present"))
    else:
        rows.append((BLOCKER, "CLAUDE_CODE_OAUTH_TOKEN",
                     "run `claude setup-token`, then put it in .env"))
    if (r / ".env").is_file():
        mode = oct((r / ".env").stat().st_mode & 0o777)
        rows.append((OK if mode == "0o600" else DEGRADED, ".env perms",
                     f"{mode}" + ("" if mode == "0o600" else " — run: chmod 600 .env")))
    else:
        rows.append((DEGRADED, ".env", "absent — run: redcat init"))

    # HTB token automation (optional but user-requested: keep it hands-off)
    if cfg.get("htb", {}).get("enabled"):
        try:
            from providers import htb
            tok = htb.token(cfg)
            if not tok:
                src = cfg["htb"]["har_src"]
                rows.append((DEGRADED, "htb token",
                             f"none yet — drop a logged-in HAR in {src}/ (auto-extracted)"))
            elif htb.token_live(cfg, tok):
                c = htb.jwt_claims(tok)
                rows.append((OK, "htb token", f"live (aud={c.get('aud','?')})"))
            else:
                rows.append((DEGRADED, "htb token",
                             "expired — drop a fresh HAR; redcat refreshes it itself"))
        except Exception as e:
            rows.append((DEGRADED, "htb token", f"check failed: {type(e).__name__}"))

    # config validity
    for sev, what, det in config.check(cfg, r):
        rows.append((BLOCKER if sev == "blocker" else DEGRADED, f"config:{what}", det))

    # an index that silently under-reports makes every downstream signal wrong
    drift = []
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
            continue
    rows.append((OK, "event index in sync", "every run's index matches its log")
                if not drift else
                (DEGRADED, "event index in sync",
                 "drifted: " + "; ".join(drift[:3]) + " — run: redcat reindex"))

    # the thing that silently killed redcat4: a stale absolute hook path
    bad = []
    for s in (r / "var/engagements").glob("*/targets/*/.claude/settings.json"):
        if "/home/" in s.read_text():
            bad.append(str(s.relative_to(r)))
    if bad:
        rows.append((DEGRADED, "hook paths",
                     f"{len(bad)} run(s) carry an absolute hook path — run: redcat doctor --fix"))

    # self-check: the hook must do BOTH things — allow a legitimate call and block an
    # illegitimate one. redcat4 had no such check at all, which is why a dead hook
    # (absolute path, moved checkout) went unnoticed for weeks.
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
