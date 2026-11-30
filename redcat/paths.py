"""Root discovery. No absolute path is ever baked into generated state.

redcat4 wrote /home/kali/redcat4/lib/hook_log.sh into every run's
.claude/settings.json; when the home dir changed, every hook died SILENTLY
(the hook is fail-open), taking logging, the guard and the debate with it.
Here the root is always discovered at run time by walking up to the marker.
"""
from pathlib import Path

MARKER = "config/defaults.toml"


def root(start: Path | str | None = None) -> Path:
    p = Path(start or __file__).resolve()
    for cand in [p, *p.parents]:
        if (cand / MARKER).is_file():
            return cand
    raise RuntimeError(f"redcat root not found above {p} (missing {MARKER})")


def run_root(rundir: Path | str) -> Path:
    """Root as seen from inside an engagement/target dir (hook, critic, tools)."""
    d = Path(rundir).resolve()
    link = d / ".redcat_root"
    if link.is_file():
        cand = Path(link.read_text().strip())
        if (cand / MARKER).is_file():
            return cand
    for cand in d.parents:
        if (cand / MARKER).is_file():
            return cand
    return root()
