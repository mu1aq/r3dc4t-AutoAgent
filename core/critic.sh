#!/usr/bin/env bash
# Thin tmux launcher for the single critic. All logic lives in redcat/critic.py
# (it needs the index and the state object, which is Python's side of the house).
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNDIR="${1:?usage: critic.sh <rundir> [--once]}"; shift || true
exec python3 -c "
import sys;sys.path.insert(0,'$ROOT')
from redcat.critic import loop
sys.exit(loop('$RUNDIR', once=('--once' in sys.argv)))
" "$@"
