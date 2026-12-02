#!/usr/bin/env bash
# =============================================================================
#  run_loop.sh — a shim. The launcher's logic lives in redcat/launch.py.
#
#  It moved because this file computed in bash and reasoned in Python, passing data
#  across that seam over pipes and command substitution. Three defects in one
#  afternoon all came from it, and none named its own cause: a provider's progress
#  line on stdout made the prep JSON unparseable (the run then died on
#  `cd: null directory`); the watchdog read an uninitialised counter and `set -u`
#  killed it on the first pass of every run, silently disabling the hang-kill, the
#  hook-alive gate and the objective-met stop; and nothing assembling an argv array
#  in bash could know that the CLI refuses stream-json without --verbose.
#
#  The path stays callable so an operator, and eval/replay/test_run_loop.sh, can
#  still invoke the launcher by file.
# =============================================================================
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec python3 -c 'import sys; sys.path.insert(0, sys.argv[1])
from redcat.launch import main
sys.exit(main(sys.argv[2:]))' "$ROOT" "$@"
