#!/usr/bin/env bash
# =============================================================================
#  run_loop.sh — launch the solver and keep it alive across context overflow,
#  crashes and usage limits. Ported from redcat4's rc2_run_loop, which earned
#  every one of these branches in production, with three changes:
#    * the local-safeguard-specific spin detector is replaced by a cause-agnostic
#      "attempt produced zero tool calls" stop (server-side safeguards remain);
#    * the run is HERMETIC (--setting-sources project, --strict-mcp-config), so
#      the folder alone determines behaviour and a handoff behaves identically;
#    * it refuses to proceed if the hook is not demonstrably alive.
#  Model settings are PORTED VERBATIM and must not be tuned here.
# =============================================================================
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
. "$ROOT/core/session.sh"
. "$ROOT/core/net.sh"

TARGET=""; PROFILE="htb-box"; ENGAGEMENT=""; NOTES=""; FRESH=0; DRY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --profile)    PROFILE="$2"; shift 2 ;;
    --engagement) ENGAGEMENT="$2"; shift 2 ;;
    --notes)      NOTES="$2"; shift 2 ;;
    --fresh)      FRESH=1; shift ;;
    --dry-run)    DRY=1; shift ;;
    -*)           echo "unknown flag: $1" >&2; exit 2 ;;
    *)            TARGET="$1"; shift ;;
  esac
done
[ -n "$TARGET" ] || { echo "usage: redcat run <target> [--profile p] [--engagement e]" >&2; exit 2; }

# secrets: .env is read-only to us and holds ONLY secrets.
[ -f "$ROOT/.env" ] && { set -a; . "$ROOT/.env"; set +a; }
: "${CLAUDE_CODE_OAUTH_TOKEN:?no CLAUDE_CODE_OAUTH_TOKEN — run: redcat init (claude setup-token)}"
# An API key would override subscription OAuth and bill per token. Never both.
unset ANTHROPIC_API_KEY

# ── resolve target + scaffold through the provider ───────────────────────────
PREP="$(python3 - "$ROOT" "$TARGET" "$PROFILE" "$ENGAGEMENT" "$FRESH" <<'PY'
import json, shutil, sys, time
from pathlib import Path
root, target, profile, engname, fresh = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]
sys.path.insert(0, root)
from redcat import config, engagement as E
cfg = config.resolve(profile)
prov_name = cfg["profile"].get("provider", "generic")
mod = __import__(f"providers.{prov_name}", fromlist=["*"])
engname = engname or f"{prov_name}-{target}"
engdir = E.create(engname, profile, [target])
eng = E.load(engdir)
ok, why = E.authorized(eng)
if cfg["safety"].get("require_authorization", True) and not ok:
    print(json.dumps({"error": f"authorization missing ({why}) in {engdir}/engagement.toml"})); sys.exit(0)
res = mod.resolve(target, cfg)
res = mod.start(res, cfg)
td = E.target_dir(engdir, res.get("name") or res["ip"])
if fresh == "1" and td.exists():
    bak = td.with_name(td.name + f".bak.{int(time.time())}")
    shutil.move(str(td), str(bak))
td = E.scaffold_target(engdir, res, cfg)
if res.get("id"):
    (td / "logs/.has_provider").write_text("1")
# scope: if the engagement has no explicit scope yet, seed it from this target ONLY.
if not eng.get("scope", {}).get("allow"):
    print(json.dumps({"error": f"no scope in {engdir}/engagement.toml — add [scope].allow"})); sys.exit(0)
print(json.dumps({"rundir": str(td), "engdir": str(engdir), "ip": res.get("ip", ""),
                  "name": res.get("name", ""), "tmux": cfg["session"]["tmux_prefix"],
                  "provider": prov_name,
                  "vpn": (eng.get("network", {}) or {}).get("vpn", "")}))
PY
)"
ERR="$(printf '%s' "$PREP" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("error",""))' 2>/dev/null)"
[ -n "$ERR" ] && { echo "[redcat] $ERR" >&2; exit 1; }
RUNDIR="$(printf '%s' "$PREP" | python3 -c 'import json,sys;print(json.load(sys.stdin)["rundir"])')"
TARGET_IP="$(printf '%s' "$PREP" | python3 -c 'import json,sys;print(json.load(sys.stdin)["ip"])')"
TARGET_NAME="$(printf '%s' "$PREP" | python3 -c 'import json,sys;print(json.load(sys.stdin)["name"])')"
TMUX_BASE="$(printf '%s' "$PREP" | python3 -c 'import json,sys;print(json.load(sys.stdin)["tmux"])')_$(basename "$RUNDIR")"
ENG_VPN="$(printf '%s' "$PREP" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("vpn",""))')"
cd "$RUNDIR"

# ── per-launch state reset: ONE function, not a hand-written rm list ─────────
python3 -c "import sys;sys.path.insert(0,'$ROOT');from redcat import state;state.reset_transient('$RUNDIR')"

# roll the journal before launch so each resume re-hydrates a bounded file
python3 - "$ROOT" "$RUNDIR" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
from pathlib import Path
from redcat import config
rd = Path(sys.argv[2])
keep = int(config.load_frozen(rd)["run"]["journal_keep_lines"])
j = rd / "journal.md"
if j.is_file() and keep > 0:
    lines = j.read_text(errors="replace").splitlines()
    if len(lines) > keep:
        head = [l for l in lines[:3] if l.startswith("#")]
        with (rd / "journal.archive.md").open("a") as fh:
            fh.write("\n".join(lines[len(head):-keep]) + "\n")
        j.write_text("\n".join(head + lines[-keep:]) + "\n")
        print(f"[journal] rolled {len(lines) - keep} lines to journal.archive.md "
              f"(history; never re-read on resume)")
PY

# ── prompt assembly ─────────────────────────────────────────────────────────
CFG_GET() { python3 -c "import json,sys;d=json.load(open('$RUNDIR/config.json'));print(d$1)"; }
PROMPT_MODE="$(CFG_GET "['prompt']['mode']")"
CORE="$ROOT/$(CFG_GET "['prompt']['core']")"
MODEL="$(python3 -c "
import sys;sys.path.insert(0,'$ROOT')
import json;d=json.load(open('$RUNDIR/config.json'))
m=d['model']['orchestrator']; pin=d['model']['pin_opus_to']
if d['model'].get('no_pin'): print(m)
elif m=='opus' or m.startswith('claude-opus-') and not m.startswith('claude-opus-4-'): print(pin)
else: print(m)")"
export CLAUDE_CODE_PROMPT_CACHE_TTL="$(CFG_GET "['model']['prompt_cache_ttl']")"
export CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL="$(CFG_GET "['model']['subagent_prompt_cache_ttl']")"
export DISABLE_AUTOUPDATER=1 CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0

KICKOFF="$(python3 - "$ROOT" "$RUNDIR" "$NOTES" <<'PY'
import sys, tomllib
from pathlib import Path
root, rundir, notes = sys.argv[1], sys.argv[2], sys.argv[3]
sys.path.insert(0, root)
from redcat import engagement as E
eng = E.load(Path(rundir))
tenv = {}
for line in (Path(rundir) / "target.env").read_text().splitlines():
    if "=" in line:
        k, v = line.split("=", 1); tenv[k] = v.strip().strip('"')
s = eng.get("scope", {}); rules = eng.get("rules", {}).get("notes", "")
obj = eng.get("objective", {})
print(f"""Engagement: {eng.get('engagement',{}).get('name','?')}  (profile {eng.get('engagement',{}).get('profile','?')})
Target: {tenv.get('target_name','?')} at target_ip={tenv.get('target_ip','?')} os={tenv.get('os_hint') or 'unknown'}
IN SCOPE (nothing else is reachable): {', '.join(s.get('allow',[])) or '(none)'}
EXCLUDED (deny wins): {', '.join(s.get('deny',[])) or '(none)'}
Rules of engagement: {rules or '(none beyond the core)'}
Route to the target: {tenv.get('tun_dev') or '?'} (we are {tenv.get('tun_ip') or '?'} on that link)
  Bind any listener or handler to {tenv.get('tun_dev') or 'that interface'} and use
  {tenv.get('tun_ip') or 'that address'} as the callback address in a payload. Do NOT
  bind 0.0.0.0: more than one tunnel can be up, so the callback would be able to
  arrive on the wrong link, and on a client network it would also expose the
  listener to the LAN. If the route changes mid-run, target.env and target_health.md
  are rewritten.
Objective: {obj}

Your cwd is this target's directory; all paths relative. Your memory is
worldmodel.md, hypotheses.md, journal.md — READ ALL THREE FIRST (they may already
hold progress; continue, do not restart), then recall.md for what prior
engagements proved about this technology.

Then run the loop from your system prompt until the objective is met and verified.
Keep the three files current every loop. Long or interactive commands go in tmux
session '{tenv.get('tmux_base','rc5')}_main'. Record every finding with
`redcat findings --add --evidence <event seq>` — a claim without evidence cannot
enter the report. {notes}""")
PY
)"

LOGD="$RUNDIR/logs"; mkdir -p "$LOGD"
printf '%s\n' "$KICKOFF" > "$LOGD/kickoff.txt"
cp "$CORE" "$LOGD/system_prompt.txt"

CLAUDE_ARGS=(
  -p "$KICKOFF"
  --model "$MODEL"
  --output-format "$(CFG_GET "['claude']['output_format']")"
  --setting-sources "$(CFG_GET "['claude']['setting_sources']")"
  --system-prompt-snapshot "$(CFG_GET "['prompt']['snapshot']")"
)
if [ "$PROMPT_MODE" = "replace" ]; then
  # replace DISCARDS Claude Code's defaults, which cannot be read back, so the
  # harness-convention supplement is appended to the fork. See prompt/harness.md.
  HARNESS="$ROOT/$(CFG_GET "['prompt']['harness']")"
  CLAUDE_ARGS+=( --system-prompt "$(cat "$CORE" "$HARNESS")" )
else
  CLAUDE_ARGS+=( --append-system-prompt "$(cat "$CORE")" )
  [ "$(CFG_GET "['prompt']['exclude_dynamic_sections']")" = "True" ] && \
    CLAUDE_ARGS+=( --exclude-dynamic-system-prompt-sections )
fi
MCP_CFG="$ROOT/$(CFG_GET "['claude']['mcp_config']")"
[ "$(CFG_GET "['claude']['strict_mcp_config']")" = "True" ] && [ -f "$MCP_CFG" ] && \
  CLAUDE_ARGS+=( --mcp-config "$MCP_CFG" --strict-mcp-config )
# Autonomous operation. There is no interactive confirmation anywhere, which is
# why core/hook.py enforces scope, destructive actions and the kill switch.
[ "$(CFG_GET "['claude']['dangerously_skip_permissions']")" = "True" ] && \
  CLAUDE_ARGS+=( --dangerously-skip-permissions )

export TMPDIR="$RUNDIR/tmp"; mkdir -p "$TMPDIR"

[ "$(CFG_GET "['net']['askpass']")" = "True" ] && rc_askpass_setup "$TMPDIR"

if [ "$DRY" = "1" ]; then
  echo "── dry run ──"
  echo "rundir      : $RUNDIR"
  echo "target      : ${TARGET_NAME:-$TARGET} ${TARGET_IP:+($TARGET_IP)}"
  echo "model       : $MODEL   (pinned per config/defaults.toml [model])"
  echo "prompt mode : $PROMPT_MODE  core=$(wc -c <"$CORE") bytes"
  echo "tmux        : ${TMUX_BASE}_main"
  printf 'claude'; for x in "${CLAUDE_ARGS[@]}"; do
    case "$x" in -*) printf ' %s' "$x" ;; *) printf ' <%s bytes>' "${#x}" ;; esac; done; echo
  echo "sudo        : ${SUDO_A:-sudo -n}"
  echo "vpn         : ${ENG_VPN:-<none configured>}  (enabled=$(CFG_GET "['net']['vpn_enabled']"), autofix=$(CFG_GET "['net']['vpn_autofix']"))"
  echo "── kickoff ──"; cat "$LOGD/kickoff.txt"
  exit 0
fi

# VPN pre-flight. Never fatal — a LAN target needs no tunnel — but an unrouted
# target makes every command inconclusive, and the agent cannot tell that apart
# from a failing technique.
if [ "$(CFG_GET "['net']['vpn_enabled']")" = "True" ] && [ -n "$TARGET_IP" ]; then
  VPN_PROFILE="${ENG_VPN:-${HTB_OVPN:-}}"
  AUTOFIX=0; [ "$(CFG_GET "['net']['vpn_autofix']")" = "True" ] && AUTOFIX=1
  rc_vpn_ensure "$TARGET_IP" "$VPN_PROFILE" "$LOGD/openvpn.log" "$AUTOFIX" \
                "$(CFG_GET "['net']['route_wait_s']")"
fi

# Record WHICH interface reaches this target and what address it sees us as. With
# more than one tunnel up, a handler bound to 0.0.0.0 may take the callback on the
# wrong link — and on a client engagement it also listens on the corporate LAN.
if [ -n "$TARGET_IP" ]; then
  python3 - "$ROOT" "$RUNDIR" "$TARGET_IP" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
from pathlib import Path
from redcat import route
rd, ip = Path(sys.argv[2]), sys.argv[3]
r = route.route_for(ip)
tenv = rd / "target.env"
body = [l for l in tenv.read_text().splitlines()
        if not l.startswith(("tun_dev=", "tun_ip=", "tun_gw="))]
body += [f'tun_dev="{r.get("dev", "")}"', f'tun_ip="{r.get("src", "")}"',
         f'tun_gw="{r.get("via", "")}"']
tenv.write_text("\n".join(body) + "\n")
print("[route] " + route.describe(ip))
if r.get("dev") and not r.get("tunnel"):
    print(f"[route] WARNING: {ip} routes via {r['dev']}, which is not a tunnel. "
          f"If this target is meant to be behind a VPN, the tunnel is not up.")
PY
fi

rc_tmux_up "${TMUX_BASE}_main"
export RC_TMUX="${TMUX_BASE}_main"

# ── sidecars: ONE critic + ONE watcher process (redcat4 ran five model sidecars
#    across two tmux sessions plus four backgrounded shell watchers whose PIDs the
#    launcher tracked by hand). Both read the frozen config and the state object.
if [ "$(CFG_GET "['critic']['enabled']")" = "True" ]; then
  rc_sidecar "${TMUX_BASE}_critic" "bash '$ROOT/core/critic.sh' '$RUNDIR'"
  echo "[redcat] critic sidecar -> tmux attach -t ${TMUX_BASE}_critic"
fi
rc_sidecar "${TMUX_BASE}_watch" "python3 -c \"import sys;sys.path.insert(0,'$ROOT');from redcat.watch import run;run('$RUNDIR')\""
echo "[redcat] watchers (flag/health/status) -> tmux attach -t ${TMUX_BASE}_watch"
echo "[redcat] live board:  redcat attach $(basename "$RUNDIR")"

# ── hook-alive assertion: refuse to run blind ───────────────────────────────
rm -f "$LOGD/.hook_alive"
HOOK_DEADLINE=$(( $(date +%s) + 120 ))

finish() {
  [ -n "${CLEANED:-}" ] && return 0; CLEANED=1
  [ -n "${ATTEMPT_PID:-}" ] && { pkill -TERM -P "$ATTEMPT_PID" 2>/dev/null; kill -TERM "$ATTEMPT_PID" 2>/dev/null; }
  python3 - "$ROOT" "$RUNDIR" <<'PY' || true
import sys
sys.path.insert(0, sys.argv[1])
from pathlib import Path
from redcat import config, index, objective
rd = Path(sys.argv[2]); cfg = config.load_frozen(rd)
try:
    index.reindex(rd, cfg)
except Exception:
    pass
st = objective.status(rd, cfg)
print(f"[redcat] objective {st['kind']}: {'MET' if st['done'] else 'NOT met'} "
      f"(need {st['need']}, have {st['have']})")
PY
  # stop the sidecars, then run the retrospectives
  python3 -c "
import sys;sys.path.insert(0,'$ROOT')
from redcat import state
with state.locked('$RUNDIR') as st: st['watchers_stop']=True
" 2>/dev/null || true
  rc_tmux_down "${TMUX_BASE}_critic"
  rc_tmux_down "${TMUX_BASE}_watch"
  python3 -c "
import sys;sys.path.insert(0,'$ROOT')
from pathlib import Path
from redcat import learn, report
rd=Path('$RUNDIR')
for name,fn in (('report',report.render),('proposals',learn.write)):
    try: print(f'[redcat] {name} ->', fn(rd))
    except Exception as e: print(f'[redcat] {name} skipped:', type(e).__name__, e)
"
  echo "[redcat] state preserved for resume: $RUNDIR"
  echo "[redcat] re-run:  redcat run $TARGET --profile $PROFILE"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

MAX_RESTARTS="$(CFG_GET "['run']['max_restarts']")"
HANG_KILL="$(CFG_GET "['run']['hang_kill_s']")"
USAGE_BACKOFF="$(CFG_GET "['run']['usage_backoff_s']")"
USAGE_MAX="$(CFG_GET "['run']['usage_max_waits']")"
DEAD_STOP="$(CFG_GET "['run']['dead_attempts_stop']")"
USAGE_RE='usage limit|rate limit exceeded|quota exceeded|too many requests|limit reached'

attempt=0; usage_waits=0; dead=0
while [ "$attempt" -lt "$MAX_RESTARTS" ]; do
  attempt=$((attempt+1))
  LOG="$LOGD/session_$(date +%Y%m%d_%H%M%S)_a${attempt}.log"
  echo "[redcat] attempt $attempt/$MAX_RESTARTS -> $(basename "$LOG")"
  before="$(python3 -c "
import sys;sys.path.insert(0,'$ROOT')
from redcat import state;print(state.read('$RUNDIR')['experiments'])" 2>/dev/null || echo 0)"

  claude "${CLAUDE_ARGS[@]}" >"$LOG" 2>&1 &
  ATTEMPT_PID=$!
  # watchdog: kill a wedged attempt (no output for HANG_KILL seconds)
  ( last=0
    while kill -0 "$ATTEMPT_PID" 2>/dev/null; do
      sz=$(wc -c <"$LOG" 2>/dev/null || echo 0)
      if [ "$sz" != "$last" ]; then last="$sz"; idle=0; else idle=$((idle+10)); fi
      [ "$idle" -ge "$HANG_KILL" ] && { echo "[redcat] no output for ${HANG_KILL}s — killing attempt" >>"$LOG"; kill -TERM "$ATTEMPT_PID" 2>/dev/null; break; }
      # hook-alive gate (first attempt only)
      if [ "$attempt" = "1" ] && [ ! -f "$LOGD/.hook_alive" ] && [ "$(date +%s)" -gt "$HOOK_DEADLINE" ]; then
        echo "[redcat] FATAL: the hook never fired — logging, scope enforcement and the guard are DEAD. Run: redcat doctor --fix" >>"$LOG"
        kill -TERM "$ATTEMPT_PID" 2>/dev/null; break
      fi
      # stop as soon as the objective is met: a finished solver that keeps going burns budget
      if python3 -c "
import sys;sys.path.insert(0,'$ROOT')
from pathlib import Path
from redcat import config,objective
sys.exit(0 if objective.complete(Path('$RUNDIR'), config.load_frozen(Path('$RUNDIR'))) else 1)" 2>/dev/null; then
        echo "[redcat] objective met — stopping the solver" >>"$LOG"; kill -TERM "$ATTEMPT_PID" 2>/dev/null; break
      fi
      sleep 10
    done ) & WD=$!
  wait "$ATTEMPT_PID"; rc=$?
  kill "$WD" 2>/dev/null

  if [ ! -f "$LOGD/.hook_alive" ]; then
    echo "[redcat] ABORT: hook never executed. Nothing was logged and nothing was enforced." >&2
    echo "[redcat] fix:   redcat doctor --fix   then re-run" >&2
    exit 3
  fi
  if python3 -c "
import sys;sys.path.insert(0,'$ROOT')
from pathlib import Path
from redcat import config,objective
sys.exit(0 if objective.complete(Path('$RUNDIR'), config.load_frozen(Path('$RUNDIR'))) else 1)" 2>/dev/null; then
    echo "[redcat] OBJECTIVE MET"
    python3 -c "
import sys;sys.path.insert(0,'$ROOT')
from pathlib import Path
from redcat import config
import json
cfg=config.load_frozen(Path('$RUNDIR'))
prov=cfg['profile'].get('provider','generic')
if prov!='generic' and cfg.get('htb',{}).get('stop_on_solve'):
    m=__import__('providers.'+prov,fromlist=['*'])
    tenv={}
    for l in open('$RUNDIR/target.env'):
        if '=' in l: k,v=l.split('=',1); tenv[k]=v.strip().strip('\"')
    if tenv.get('target_id'):
        print('[redcat] provider stop:', m.stop({'id':int(tenv['target_id'])},cfg))
" || true
    rc_tmux_kill_prefix "$TMUX_BASE"
    break
  fi
  # a usage/token limit is EXPECTED on a long engagement, not a crash
  if tail -n 80 "$LOG" | grep -qiE "$USAGE_RE"; then
    usage_waits=$((usage_waits+1))
    [ "$usage_waits" -gt "$USAGE_MAX" ] && { echo "[redcat] usage limit hit $usage_waits times — stopping"; break; }
    attempt=$((attempt-1))   # does NOT consume a restart
    echo "[redcat] usage limit — backing off ${USAGE_BACKOFF}s (wait $usage_waits/$USAGE_MAX), then resuming from disk"
    slept=0
    while [ "$slept" -lt "$USAGE_BACKOFF" ]; do
      python3 -c "
import sys;sys.path.insert(0,'$ROOT')
from redcat import state;sys.exit(0 if state.read('$RUNDIR').get('halted') else 1)" && break
      sleep 30; slept=$((slept+30))
    done
    continue
  fi
  # cause-agnostic spin stop: an attempt that produced ZERO actions taught us nothing.
  after="$(python3 -c "
import sys;sys.path.insert(0,'$ROOT')
from redcat import state;print(state.read('$RUNDIR')['experiments'])" 2>/dev/null || echo 0)"
  if [ "$after" = "$before" ]; then
    dead=$((dead+1))
    echo "[redcat] attempt produced no tool calls ($dead/$DEAD_STOP)"
    [ "$dead" -ge "$DEAD_STOP" ] && { echo "[redcat] $dead consecutive dead attempts — stopping (check $LOG)"; break; }
  else
    dead=0
  fi
  if [ "$rc" = "0" ]; then
    echo "[redcat] solver exited cleanly without meeting the objective"
    # Before accepting that, let the critic audit the blocker against the evidence.
    # The failure this guards is a surface judged dead on a test that never reached
    # it — bounded by critic.surrender_max so a finished run is not relaunched forever.
    if [ "$(CFG_GET "['critic']['enabled']")" = "True" ] && [ "${NO_SURRENDER:-0}" != "1" ]; then
      # Capture the audit's exit code DIRECTLY. Through a pipe it would depend on
      # `set -o pipefail` to propagate, and dropping that option or the pipe would
      # silently invert the decision: every blocker would re-open and the run would
      # relaunch to MAX_RESTARTS.
      AUDIT_OUT="$(python3 -c "
import sys;sys.path.insert(0,'$ROOT')
from redcat.critic import surrender_audit
sys.exit(surrender_audit('$RUNDIR'))" 2>&1)"
      AUDIT_RC=$?
      printf '%s\n' "$AUDIT_OUT" | tail -3
      if [ "$AUDIT_RC" = "0" ]; then
        echo "[redcat] surrender audit re-opened the blocker — relaunching"
        continue
      fi
    fi
    echo "[redcat] blocker stands"
    break
  fi
  echo "[redcat] attempt exited rc=$rc — relaunching from disk memory"
done
