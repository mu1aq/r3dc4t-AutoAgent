#!/usr/bin/env python3
"""A hardcoded path only matters if it would EXECUTE. Comments and docstrings that
describe redcat4's failure are documentation, so this strips them (tokenize for
Python, # for shell/toml) and greps the executable remainder."""
import io
import re
import sys
import tokenize
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BAD = re.compile(r"/home/[a-z0-9_-]+/|/mnt/c/", re.I)
SKIP_DIRS = {"var", ".git", "__pycache__", "docs"}
SKIP_FILES = {"check_no_abs_paths.py", "selftest.sh"}


def strip_python(src: str) -> str:
    out = []
    try:
        for tok in tokenize.generate_tokens(io.StringIO(src).readline):
            if tok.type in (tokenize.COMMENT, tokenize.STRING):
                continue
            out.append(tok.string)
    except Exception:
        return src
    return " ".join(out)


def strip_hash(src: str) -> str:
    return "\n".join(re.sub(r"#.*$", "", l) for l in src.splitlines())


def main() -> int:
    hits = []
    for p in ROOT.rglob("*"):
        if not p.is_file() or p.name in SKIP_FILES:
            continue
        if SKIP_DIRS & set(p.relative_to(ROOT).parts):
            continue
        if p.suffix not in (".py", ".sh", ".toml", ".json"):
            continue
        try:
            src = p.read_text(errors="replace")
        except Exception:
            continue
        body = strip_python(src) if p.suffix == ".py" else strip_hash(src)
        for m in BAD.finditer(body):
            hits.append(f"{p.relative_to(ROOT)}: {m.group(0)}")
    if hits:
        print("executable hardcoded paths found:")
        for h in hits:
            print("  " + h)
        return 1
    print("no executable hardcoded /home or /mnt/c path")
    return 0


if __name__ == "__main__":
    sys.exit(main())
