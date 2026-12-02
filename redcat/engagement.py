"""An engagement: scope, authorization, window, targets. One dir, many targets.

redcat4's unit of work was one machine (runs/<slug>/). A real job is "these
networks, this week, these rules", so the hierarchy gains exactly one level and
the per-target dir keeps redcat4's proven layout.
"""
from __future__ import annotations

import json
import os
import re
import tomllib
from pathlib import Path

from . import config
from .paths import root

TEMPLATE = '''# redcat5 engagement. Everything the agent may touch is declared HERE.
# The hook enforces this file; the agent cannot edit it (safety.protect_own_controls).

[engagement]
name = "{name}"
profile = "{profile}"

[authorization]
# Required when safety.require_authorization = true (every pentest profile).
# Without these three fields redcat refuses to act at all.
client = ""
authorized_by = ""          # who signed off (name/role), and where the paper lives
reference = ""              # SOW / ticket / email id

[authorization.window]
start = ""                  # YYYY-MM-DD
end   = ""

[scope]
# allow: CIDR, exact host, or *.wildcard domain. Nothing outside this is reachable.
allow = [{allow}]
# deny always wins over allow — put the fragile production boxes here.
deny  = []

[network]
# VPN profile this engagement needs, if any. Absolute path or ~ — it stays here
# rather than in tracked config because it is yours, not the project's.
vpn = ""

[rules]
# Free-text rules of engagement, carried into the agent's prompt verbatim.
notes = ""

[objective]
# flags: require = ["user","root"]   |   report: min_findings = 1
{objective}
'''


def slug(s: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", s).strip("_") or "engagement"


def dir_for(name: str, r: Path | None = None) -> Path:
    return (r or root()) / "var/engagements" / slug(name)


def create(name: str, profile: str, allow: list[str], r: Path | None = None) -> Path:
    r = r or root()
    d = dir_for(name, r)
    d.mkdir(parents=True, exist_ok=True)
    f = d / "engagement.toml"
    if not f.is_file():
        prof = config.load_toml(r / "config/profiles" / f"{profile}.toml")
        objective = ('require = ["user", "root"]'
                     if prof["profile"]["objective"] == "flags" else "min_findings = 1")
        f.write_text(TEMPLATE.format(
            name=name, profile=profile,
            allow=", ".join(f'"{a}"' for a in allow),
            objective=objective))
    return d


def find_file(d: Path | str, name: str = "engagement.toml",
              limit: int = 4) -> Path | None:
    """Walk up from a target dir to the engagement root. The target dir is
    <engdir>/targets/<slug>/, so the file is TWO levels up — an earlier version
    checked only one and silently handed the hook an empty scope, which fails
    closed and blocks the whole run."""
    d = Path(d).resolve()
    for cand in [d, *list(d.parents)[:limit]]:
        f = cand / name
        if f.is_file():
            return f
    return None


def load(d: Path | str) -> dict:
    f = find_file(d)
    if not f:
        return {}
    with open(f, "rb") as fh:
        return tomllib.load(fh)


def authorized(eng: dict) -> tuple[bool, str]:
    a = eng.get("authorization", {})
    missing = [k for k in ("client", "authorized_by") if not a.get(k)]
    if not a.get("window", {}).get("end"):
        missing.append("window.end")
    if missing:
        return False, "missing: " + ", ".join(missing)
    import datetime as dt
    try:
        end = dt.date.fromisoformat(str(a["window"]["end"]))
        if end < dt.date.today():
            return False, f"authorization window ended {end}"
    except Exception:
        return False, "window.end is not a YYYY-MM-DD date"
    return True, "ok"


def target_env(rundir: Path | str) -> dict:
    """Read target.env. The one reader, beside scaffold_target which writes it.

    There were seven copies of this loop and they had drifted into three different
    behaviours: one stripped whitespace from the key, four did not, and one stripped
    neither the key nor the value, so `tun_dev = "tun2"` parsed differently depending
    on which part of the harness asked. A file this small with this many readers
    belongs to the module that writes it.
    """
    out: dict[str, str] = {}
    p = Path(rundir) / "target.env"
    if not p.is_file():
        return out
    for line in p.read_text(errors="replace").splitlines():
        if "=" not in line or line.lstrip().startswith("#"):
            continue
        k, v = line.split("=", 1)
        out[k.strip()] = v.strip().strip('"')
    return out


def write_hook_settings(td: Path, r: Path) -> Path:
    """Register core/hook.py for this run, with a RELATIVE command.

    One writer. `redcat doctor --fix` rebuilt this block itself and the copy had
    already drifted: it derived the phase argument as `phase[:3].lower()`, which
    gives "pre" for PreToolUse and "pos" for PostToolUse. That worked only because
    core/hook.py treats anything that is not "pre" as post.

    The path is relative so the run survives a move of the checkout; an absolute one
    is how the predecessor's hook died silently, taking logging and the guard with
    it.
    """
    rel = os.path.relpath(r / "core/hook.py", td)
    (td / ".claude").mkdir(parents=True, exist_ok=True)
    p = td / ".claude/settings.json"
    p.write_text(json.dumps({"hooks": {
        phase: [{"matcher": "", "hooks": [{"type": "command",
                 "command": f'python3 "$CLAUDE_PROJECT_DIR/{rel}" {arg}'}]}]
        for phase, arg in (("PreToolUse", "pre"), ("PostToolUse", "post"))
    }}, indent=2) + "\n")
    return p


def seed_scope(engdir: Path, seeded_as: str, ip: str) -> str:
    """Complete an AUTO-SEEDED scope with the target's resolved address.

    create() writes the raw `run` argument into [scope].allow, because the address is
    not known until the provider resolves the target. Given a machine NAME that left
    allow = ["Handler"], so every command against the resolved IP was out of scope and
    the hook blocked the entire run -- which is why an operator had to run
    `redcat new --scope <ip>` by hand before `run` would do anything.

    This completes the same intent and never widens a scope a human wrote: it acts
    only when allow is empty, or is exactly the one entry create() seeded. Text
    surgery rather than a toml round-trip, because the file's comments are the
    operator's documentation and tomllib cannot write.

    -> a one-line description of what changed, or "" if nothing did.
    """
    f = Path(engdir) / "engagement.toml"
    if not ip or not f.is_file():
        return ""
    eng = load(f.parent)
    allow = list((eng.get("scope") or {}).get("allow") or [])
    if allow and allow != [seeded_as]:
        return ""                      # operator-authored: leave it alone
    if allow == [ip]:
        return ""
    body = f.read_text()
    new_line = f'allow = ["{ip}"]'
    out, n = re.subn(r"^allow\s*=\s*\[[^\]]*\]", new_line, body, count=1, flags=re.M)
    if not n:
        return ""
    f.write_text(out)
    was = allow[0] if allow else "(empty)"
    return f"scope seeded from the resolved target: {was} -> {ip}"


def target_dir(engdir: Path, target_name: str) -> Path:
    """Per-target dir = redcat4's run dir layout, one level down."""
    d = Path(engdir) / "targets" / slug(target_name)
    for sub in ("logs/raw", "blobs", "recon", "enum", "loot/hashes", "loot/keys",
                "loot/files", "exploit", "research", "reversing", "notes", "tmp",
                "tools", "bin", ".claude"):
        (d / sub).mkdir(parents=True, exist_ok=True)
    return d


def scaffold_target(engdir: Path, res: dict, cfg: dict, r: Path | None = None) -> Path:
    """Seed the living-memory files + register the hook with a RELATIVE path."""
    r = r or root()
    d = target_dir(engdir, res.get("name") or res["ip"])
    (d / ".redcat_root").write_text(str(r) + "\n")
    # The operator's own objective. create() writes an [objective] block into
    # engagement.toml and nothing ever read it: objective.status() asks the frozen
    # config for `objective` and got {} on every run, so `require`, `require_access`
    # and `min_findings` were silently discarded and "done" was hardwired to
    # user + root. Meanwhile kickoff prints that same block to the solver, so the
    # agent and the stop condition were reading different objectives.
    cfg = dict(cfg)
    try:
        cfg["objective"] = dict(load(engdir).get("objective", {}) or {})
    except Exception:
        cfg.setdefault("objective", {})
    config.freeze(cfg, d / "config.json")
    (d / "target.env").write_text(
        "".join(f'{k}="{v}"\n' for k, v in {
            "target_name": res.get("name", ""), "target_ip": res.get("ip", ""),
            "target_id": res.get("id") or "", "os_hint": res.get("os", ""),
            "difficulty": res.get("difficulty", ""),
            "tmux_base": f'{cfg["session"]["tmux_prefix"]}_{slug(res.get("name") or res["ip"])}',
        }.items()))
    seeds = {
        "worldmodel.md": _WORLDMODEL, "hypotheses.md": _HYPOTHESES,
        "journal.md": _JOURNAL, "flags.txt": "", "recall.md": _RECALL,
    }
    for name, body in seeds.items():
        p = d / name
        if not p.exists() or not p.read_text().strip():
            p.write_text(body)
    # relative hook command: survives a move/rename of the checkout
    write_hook_settings(d, r)
    for link, src in (("skills", r / ".claude/skills"), ("agents", r / ".claude/agents")):
        dst = d / ".claude" / link
        if not dst.exists():
            try:
                dst.symlink_to(src)
            except OSError:
                pass
    return d


_WORLDMODEL = """# worldmodel — VERIFIED facts only. An unverified claim belongs in hypotheses.md.

## Privilege map
<!-- where you stand, where the objective is, and every hop between.
     This is the orienting artifact: everything else serves closing this gap. -->
- current: (none)
- objective:
- gap (hops):

## Access held
## Credentials
## Services & versions
## Notable files
## Negatives  (what is DISPROVEN, with tested-depth + confidence)
## Open questions
"""

_HYPOTHESES = """# hypotheses — the ranked board. Each entry carries what would FALSIFY it.

FOCUS: -

<!-- Keep the FOCUS line above naming the hypothesis you are testing RIGHT NOW
     (e.g. `FOCUS: H3`, or `-` while orienting). The harness reads it to attribute
     every action to a hypothesis: that is what makes per-hypothesis budgets, a
     freeze, and the wasted-effort measure possible. An action with no focus is
     counted as unattributed effort.

     H<n> | state: live|frozen|parked|refuted|confirmed | spend: n/budget
     claim:      what is true if this holds
     because:    the observation that suggests it (cite evidence)
     falsify by: the single test whose result would kill it
     reached-mechanism?: yes/no  (no = INCONCLUSIVE, re-angle; do not refute) -->
"""

_JOURNAL = """# journal — append-only decision trail. One entry per loop, newest last.
"""

_RECALL = """# recall — what PRIOR engagements proved about this technology.
# Precedent, not procedure. Verify before you rely on it.

_Not populated yet: refreshed on the status tick once a surface has been touched._
"""
