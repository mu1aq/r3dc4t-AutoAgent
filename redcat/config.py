"""Config spine: defaults -> profile -> env -> CLI, frozen to one JSON file.

Why frozen: redcat4 kept 82 knobs in the environment, which meant (a) three
places to edit per knob (default, `export` list, docs), (b) the per-call hook
only saw what it happened to inherit, and (c) an operator override on resume was
ignored because a watcher read a stale number out of accounting.json. Here the
resolved config is written ONCE to <engagement>/config.json and every process
reads that file.
"""
from __future__ import annotations

import json
import os
import tomllib
from pathlib import Path
from typing import Any

from .paths import root

ENV_PREFIX = "REDCAT_"


def _deep_merge(base: dict, over: dict) -> dict:
    out = dict(base)
    for k, v in over.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def _coerce(sample: Any, raw: str) -> Any:
    if isinstance(sample, bool):
        return raw.strip().lower() in ("1", "true", "yes", "on")
    if isinstance(sample, int):
        return int(raw)
    if isinstance(sample, float):
        return float(raw)
    if isinstance(sample, list):
        return [x.strip() for x in raw.split(",") if x.strip()]
    return raw


def load_toml(p: Path) -> dict:
    with open(p, "rb") as fh:
        return tomllib.load(fh)


def defaults(r: Path | None = None) -> dict:
    r = r or root()
    return load_toml(r / "config/defaults.toml")


def env_overrides(base: dict) -> dict:
    """REDCAT_<SECTION>_<KEY>=value. Typed against the default it overrides."""
    out: dict[str, dict] = {}
    for env_key, raw in os.environ.items():
        if not env_key.startswith(ENV_PREFIX):
            continue
        rest = env_key[len(ENV_PREFIX):].lower()
        for section, body in base.items():
            if not isinstance(body, dict):
                continue
            if rest.startswith(section + "_"):
                key = rest[len(section) + 1:]
                if key in body:
                    out.setdefault(section, {})[key] = _coerce(body[key], raw)
    return out


def resolve(profile: str | None = None, cli: dict | None = None,
            r: Path | None = None) -> dict:
    r = r or root()
    cfg = defaults(r)
    used = []
    if profile:
        pf = r / "config/profiles" / f"{profile}.toml"
        if not pf.is_file():
            raise SystemExit(f"no such profile: {profile} ({pf})")
        cfg = _deep_merge(cfg, load_toml(pf))
        used.append(profile)
    cfg = _deep_merge(cfg, env_overrides(cfg))
    if cli:
        cfg = _deep_merge(cfg, cli)
    cfg.setdefault("profile", {})
    cfg["profile"].setdefault("name", profile or "default")
    cfg["_resolved"] = {"root": str(r), "profiles": used}
    return cfg


def freeze(cfg: dict, dest: Path) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(cfg, indent=2, sort_keys=True) + "\n")
    return dest


def load_frozen(engagement_dir: Path | str, strict: bool = False) -> dict:
    """What every in-run process calls.

    The fallback to a live resolve() is for CLI convenience outside a run. Inside
    a run it is a correctness hazard: the hook would enforce a config the launch
    never froze, so a knob changed mid-engagement would take effect silently and
    the run's own config.json would no longer describe what happened. strict=True
    refuses instead, and the frozen dict records when a fallback happened.
    """
    p = Path(engagement_dir).resolve()
    for cand in [p, *list(p.parents)[:4]]:
        f = cand / "config.json"
        if f.is_file():
            return json.loads(f.read_text())
    if strict:
        raise SystemExit(
            f"no frozen config.json at or above {p} — this process must run inside a "
            f"target directory created by `redcat run`, not resolve its own config")
    cfg = resolve()
    cfg["_resolved"]["fallback"] = str(p)
    return cfg


def diff_from_default(cfg: dict, r: Path | None = None) -> dict:
    base = defaults(r)
    out: dict[str, dict] = {}
    for section, body in cfg.items():
        if section.startswith("_") or not isinstance(body, dict):
            continue
        for k, v in body.items():
            if base.get(section, {}).get(k, "\0__absent__") != v:
                out.setdefault(section, {})[k] = {
                    "default": base.get(section, {}).get(k), "effective": v}
    return out


def check(cfg: dict, r: Path | None = None) -> list[tuple[str, str, str]]:
    """-> [(severity, what, detail)]. severity: blocker | warn | ok"""
    r = r or root()
    base = defaults(r)
    out: list[tuple[str, str, str]] = []
    # type drift against the schema
    for section, body in cfg.items():
        if section.startswith("_") or not isinstance(body, dict):
            continue
        for k, v in body.items():
            if section in base and k in base[section]:
                want, got = type(base[section][k]), type(v)
                if want is not got and not (want is float and got is int):
                    out.append(("blocker", f"{section}.{k}",
                                f"type {got.__name__}, schema says {want.__name__}"))
    g = cfg.get("guard", {})
    b = cfg.get("budget", {})
    if b.get("warn_at", 0) >= b.get("ceiling", 1):
        out.append(("blocker", "budget", "warn_at must be below ceiling"))
    if g.get("mode") not in ("off", "warn", "block"):
        out.append(("blocker", "guard.mode", f"{g.get('mode')!r} not in off|warn|block"))
    if cfg.get("prompt", {}).get("mode") == "replace":
        # Claude Code's default system prompt is NOT retrievable locally (not in
        # stream-json, --debug or the transcript; --system-prompt-snapshot records
        # it server-side). So replace mode cannot fork it — it must restate the
        # conventions it discards, which is prompt/harness.md.
        sup = r / cfg["prompt"].get("harness", "prompt/harness.md")
        if not sup.is_file():
            out.append(("blocker", "prompt.mode=replace",
                        f"missing {sup} — replace mode discards Claude Code's tool-use "
                        f"conventions and must restate them"))
        if not cfg["prompt"].get("replace_acknowledged"):
            out.append(("blocker", "prompt.replace_acknowledged",
                        "replace mode drops the default system prompt wholesale and is "
                        "not eval-validated; set prompt.replace_acknowledged = true to "
                        "accept that trade explicitly"))
    if not os.environ.get("CLAUDE_CODE_OAUTH_TOKEN") and not (r / ".env").is_file():
        out.append(("blocker", "CLAUDE_CODE_OAUTH_TOKEN",
                    "missing — run `claude setup-token` and put it in .env"))
    s = cfg.get("safety", {})
    if cfg.get("claude", {}).get("dangerously_skip_permissions") and not s.get("enforce_scope"):
        out.append(("warn", "safety.enforce_scope",
                    "permissions are bypassed and scope is NOT enforced — the hook is your only control"))
    if s.get("require_authorization") is False and cfg["profile"].get("name", "").startswith("pentest"):
        out.append(("blocker", "safety.require_authorization",
                    "a pentest profile must require an authorization record"))
    return out


def load_dotenv(r: Path | None = None) -> dict[str, str]:
    """Secrets only. Never written by redcat."""
    r = r or root()
    p = r / ".env"
    out: dict[str, str] = {}
    if not p.is_file():
        return out
    for line in p.read_text(errors="replace").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        out[k.strip()] = v.strip().strip('"').strip("'")
    return out
