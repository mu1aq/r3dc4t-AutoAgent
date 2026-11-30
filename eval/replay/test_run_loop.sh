#!/usr/bin/env bash
# =============================================================================
#  test_run_loop.sh — execute every branch of core/run_loop.sh and core/critic.sh.
#
#  The audit's last open gap: both files were syntax-checked and dry-run only, so
#  relaunch, the usage-limit backoff, the dead-attempt stop, the hook-alive abort,
#  journal rotation, sidecar teardown and the surrender audit had NEVER executed.
#  A stub `claude` on PATH drives each path with no model, no network and no target.
#
#  Offline. Creates engagements named t-runloop-* under var/ and removes them.
# =============================================================================
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
G=$'\033[32m'; R=$'\033[31m'; Y=$'\033[33m'; N=$'\033[0m'
PASS=0; FAIL=0; NAMES=()
ok(){ PASS=$((PASS+1)); printf '  %sok%s   %s\n' "$G" "$N" "$1"; }
bad(){ FAIL=$((FAIL+1)); NAMES+=("$1"); printf '  %sFAIL%s %s\n' "$R" "$N" "$1"
       [ -n "${2:-}" ] && printf '       %s%s%s\n' "$Y" "$2" "$N"; return 0; }
has(){ grep -qF "$2" "$1"; }

command -v tmux >/dev/null 2>&1 || echo "  (tmux absent: sidecars are no-ops here)"

# a disposable .env so the launcher's precondition passes; never a real token
ENV_RESTORE=0
if [ ! -f "$ROOT/.env" ]; then
  sed 's/^CLAUDE_CODE_OAUTH_TOKEN=$/CLAUDE_CODE_OAUTH_TOKEN=stub-for-branch-tests/' \
    "$ROOT/.env.example" > "$ROOT/.env"; chmod 600 "$ROOT/.env"; ENV_RESTORE=1
fi
cleanup(){ [ "$ENV_RESTORE" = "1" ] && rm -f "$ROOT/.env"
           rm -rf "$ROOT"/var/engagements/t-runloop-* 2>/dev/null
           rm -rf "$ROOT"/var/proposals/t-runloop-* 2>/dev/null
           tmux ls -F '#{session_name}' 2>/dev/null | grep -E '^rc_10\.9\.9\.9' \
             | while read -r s; do tmux kill-session -t "$s" 2>/dev/null; done; }
trap cleanup EXIT INT TERM HUP

# run_loop with the stub in front of PATH. $1 = engagement suffix, $2 = STUB_MODE
drive(){
  local name="t-runloop-$1" mode="$2"; shift 2
  local td="$ROOT/var/engagements/$name/targets/10.9.9.9"
  rm -rf "$ROOT/var/engagements/$name"
  mkdir -p "$td/logs"
  # belt and braces: if the harness is killed before cleanup, this marker keeps the
  # leftover out of the capability score
  echo "stub-driven launcher branch test" > "$td/logs/.synthetic"
  OUT="$(mktemp)"
  # env, not a bare prefix: an expanded "$@" is not treated as an assignment
  env STUB_MODE="$mode" STUB_DIR="$td" STUB_ROOT="$ROOT" \
      PATH="$ROOT/eval/replay/stub:$PATH" \
      REDCAT_RUN_USAGE_BACKOFF_S=1 REDCAT_RUN_MAX_RESTARTS=4 \
      REDCAT_RUN_DEAD_ATTEMPTS_STOP=2 REDCAT_RUN_HANG_KILL_S=600 \
      REDCAT_HEALTH_ENABLED=false REDCAT_SESSION_STATUS_INTERVAL_S=3600 \
      REDCAT_NET_VPN_ENABLED=false "$@" \
      timeout 180 bash core/run_loop.sh 10.9.9.9 --profile ctf --engagement "$name" \
        >"$OUT" 2>&1
  RC=$?
  TD="$td"
}

echo "── the hook-alive abort: refuse to run blind ──"
drive hooknever hooknever REDCAT_CRITIC_ENABLED=false NO_SURRENDER=1
[ "$RC" = "3" ] && ok "aborts with exit 3 when the hook never fires" \
  || bad "aborts with exit 3 when the hook never fires" "got $RC"
has "$OUT" "ABORT: hook never executed" \
  && ok "and says nothing was logged or enforced" \
  || bad "and says nothing was logged or enforced" "$(tail -3 "$OUT")"

echo "── clean exit without the objective, surrender audit STANDS ──"
drive stand clean STUB_AUDIT=stand
has "$OUT" "solver exited cleanly without meeting the objective" \
  && ok "detects a clean exit short of the objective" \
  || bad "detects a clean exit short of the objective" "$(tail -3 "$OUT")"
has "$OUT" "blocker stands" && ok "STAND accepts the blocker and stops" \
  || bad "STAND accepts the blocker and stops" "$(tail -5 "$OUT")"
[ "$(grep -c 'attempt [0-9]*/4' "$OUT")" = "1" ] \
  && ok "STAND does not relaunch" \
  || bad "STAND does not relaunch" "$(grep -c 'attempt' "$OUT") attempts"

echo "── surrender audit REOPENS: relaunch once more ──"
drive reopen clean STUB_AUDIT=reopen
has "$OUT" "surrender audit re-opened the blocker" \
  && ok "REOPEN relaunches" || bad "REOPEN relaunches" "$(tail -4 "$OUT")"
[ "$(grep -c 'attempt [0-9]*/4' "$OUT")" -ge 2 ] \
  && ok "and a second attempt actually starts" \
  || bad "and a second attempt actually starts" "$(grep -c 'attempt' "$OUT")"
# bounded by critic.surrender_max, or it would relaunch until MAX_RESTARTS
[ "$(grep -c 'attempt [0-9]*/4' "$OUT")" -le 3 ] \
  && ok "bounded by surrender_max, not by MAX_RESTARTS" \
  || bad "bounded by surrender_max, not by MAX_RESTARTS" \
         "$(grep -c 'attempt' "$OUT") attempts"

echo "── usage limit: back off, resume, do NOT consume a restart ──"
drive usage usagelimit REDCAT_CRITIC_ENABLED=false NO_SURRENDER=1
has "$OUT" "usage limit — backing off" && ok "recognises a usage limit" \
  || bad "recognises a usage limit" "$(tail -4 "$OUT")"
has "$OUT" "wait 1/" && ok "counts the wait against usage_max_waits" \
  || bad "counts the wait against usage_max_waits" "$(grep -i wait "$OUT" | head -2)"
# attempt is decremented, so the counter must not climb past the restart budget
[ "$(grep -oE 'attempt [0-9]+/4' "$OUT" | sort -u | wc -l)" -le 2 ] \
  && ok "a limit stop does not consume a restart attempt" \
  || bad "a limit stop does not consume a restart attempt" \
         "$(grep -oE 'attempt [0-9]+/4' "$OUT" | sort -u | tr '\n' ' ')"

echo "── an attempt that produces no tool calls ──"
drive dead dead REDCAT_CRITIC_ENABLED=false NO_SURRENDER=1
has "$OUT" "produced no tool calls" && ok "detects a dead attempt" \
  || bad "detects a dead attempt" "$(tail -4 "$OUT")"
has "$OUT" "consecutive dead attempts — stopping" \
  && ok "stops at dead_attempts_stop instead of spinning" \
  || bad "stops at dead_attempts_stop instead of spinning" "$(tail -4 "$OUT")"

echo "── objective met: stop the solver and tear down ──"
drive solve solve REDCAT_CRITIC_ENABLED=false NO_SURRENDER=1
has "$OUT" "OBJECTIVE MET" && ok "recognises the objective being met" \
  || bad "recognises the objective being met" "$(tail -4 "$OUT")"
has "$OUT" "objective flags: MET" && ok "the retrospective agrees" \
  || bad "the retrospective agrees" "$(grep -i objective "$OUT" | tr '\n' ' ')"
[ -f "$TD/report.md" ] && ok "a report is rendered on exit" \
  || bad "a report is rendered on exit"
ls "$ROOT"/var/proposals/t-runloop-solve-* >/dev/null 2>&1 \
  && ok "learn proposals are written on exit" \
  || bad "learn proposals are written on exit"

echo "── journal rotation at launch ──"
drive journal clean REDCAT_RUN_JOURNAL_KEEP_LINES=5 STUB_AUDIT=stand
python3 -c "
import sys
from pathlib import Path
j = Path('$TD/journal.md')
# seed a long journal, then relaunch and check it was rolled
j.write_text('# journal\n' + '\n'.join(f'- entry {i}' for i in range(40)) + '\n')
" 
drive journal2 clean REDCAT_RUN_JOURNAL_KEEP_LINES=5 STUB_AUDIT=stand
python3 - "$TD" <<'PY'
import sys
from pathlib import Path
td = Path(sys.argv[1])
j = td / "journal.md"
j.write_text("# journal\n" + "\n".join(f"- entry {i}" for i in range(40)) + "\n")
PY
STUB_MODE=clean STUB_DIR="$TD" STUB_ROOT="$ROOT" STUB_AUDIT=stand \
PATH="$ROOT/eval/replay/stub:$PATH" REDCAT_RUN_JOURNAL_KEEP_LINES=5 \
REDCAT_HEALTH_ENABLED=false REDCAT_SESSION_STATUS_INTERVAL_S=3600 \
REDCAT_NET_VPN_ENABLED=false REDCAT_RUN_MAX_RESTARTS=2 \
  timeout 120 bash core/run_loop.sh 10.9.9.9 --profile ctf \
  --engagement t-runloop-journal2 >"$OUT" 2>&1 || true
has "$OUT" "rolled" && ok "the journal is rolled before launch" \
  || bad "the journal is rolled before launch" "$(grep -i journal "$OUT" | head -2)"
[ -f "$TD/journal.archive.md" ] && ok "history goes to journal.archive.md" \
  || bad "history goes to journal.archive.md"
[ "$(wc -l < "$TD/journal.md")" -le 8 ] && ok "and journal.md is bounded" \
  || bad "and journal.md is bounded" "$(wc -l < "$TD/journal.md") lines"

echo "── core/critic.sh ──"
TD2="$ROOT/var/engagements/t-runloop-critic/targets/10.9.9.9"
rm -rf "$ROOT/var/engagements/t-runloop-critic"; mkdir -p "$TD2/logs"
python3 -c "
import sys;sys.path.insert(0,'$ROOT')
from pathlib import Path
from redcat import config
config.freeze(config.resolve('ctf'), Path('$TD2')/'config.json')"
printf '[authorization]\nclient="t"\nauthorized_by="t"\n[authorization.window]\nend="2099-01-01"\n[scope]\nallow=["10.0.0.0/8"]\n' \
  > "$ROOT/var/engagements/t-runloop-critic/engagement.toml"
STUB_MODE=clean STUB_DIR="$TD2" STUB_ROOT="$ROOT" \
PATH="$ROOT/eval/replay/stub:$PATH" timeout 60 bash core/critic.sh "$TD2" --once >"$OUT" 2>&1
CRC=$?
[ "$CRC" != "127" ] && ok "critic.sh runs (not a missing-interpreter error)" \
  || bad "critic.sh runs" "exit 127"
[ -f "$TD2/logs/events.jsonl" ] && grep -q 'verdict.critic' "$TD2/logs/events.jsonl" \
  && ok "critic.sh records a verdict event" \
  || bad "critic.sh records a verdict event" "$(tail -2 "$OUT")"

echo
if [ "$FAIL" -eq 0 ]; then printf '%s%d passed, 0 failed%s\n' "$G" "$PASS" "$N"; exit 0; fi
printf '%s%d passed, %d FAILED%s: %s\n' "$R" "$PASS" "$FAIL" "$N" "${NAMES[*]}"; exit 1
