"""No lab API: you supply the scope, redcat does the work, the report is the output."""
from __future__ import annotations

from pathlib import Path

NAME = "generic"


def resolve(target: str, cfg: dict) -> dict:
    return {"name": target, "ip": target, "id": None, "os": "", "difficulty": ""}


def start(res: dict, cfg: dict) -> dict:
    return res


def stop(res: dict, cfg: dict) -> bool:
    return True


def submit_proof(res: dict, kind: str, value: str, cfg: dict) -> tuple[bool, str]:
    return (True, "no submission channel (generic provider) — recorded locally")


def info(target: str, cfg: dict) -> dict:
    return {"name": target, "note": "generic provider: no platform API"}


def active(cfg: dict) -> dict:
    return {}


def reset(res: dict, cfg: dict) -> tuple[bool, str]:
    return (False, "generic provider: nothing to reset")


def is_complete(rundir: Path, cfg: dict) -> bool:
    """Objective-driven, not flag-driven: complete when the objective says so."""
    from redcat.objective import complete
    return complete(rundir, cfg)
