#!/usr/bin/env bash
# tmux session helpers. tmux stays the only session layer — it is zero-dependency,
# already in the agent's shell env, and the operator can attach to anything live.
rc_tmux_up() {   # <session> — idempotent
  tmux has-session -t "$1" 2>/dev/null || tmux new-session -d -s "$1" -x 220 -y 50 2>/dev/null || true
}
rc_tmux_down() { tmux kill-session -t "$1" 2>/dev/null || true; }
rc_tmux_kill_prefix() {
  tmux ls -F '#{session_name}' 2>/dev/null | grep -E "^$1(_|$)" | while read -r s; do
    tmux kill-session -t "$s" 2>/dev/null || true; done
}
# rc_sidecar <session> <cmd...> — run a long-lived helper in its own tmux session
rc_sidecar() { local s="$1"; shift; rc_tmux_down "$s"; tmux new-session -d -s "$s" "$*" 2>/dev/null || true; }
