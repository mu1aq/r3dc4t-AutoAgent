#!/usr/bin/env bash
# =============================================================================
#  net.sh — non-interactive sudo and VPN pre-flight. Ported from redcat4's
#  rc2_ensure_vpn and the hunt launcher's askpass block, which redcat5 dropped and
#  should not have: without them a lab target is simply unreachable and every
#  privileged command the prompt tells the agent to run with `sudo -A` fails.
#
#  The .ovpn path is per-engagement (engagement.toml [network].vpn) or a fallback
#  in .env (HTB_OVPN). It is deliberately NOT in config/defaults.toml, which is
#  tracked in git — an operator's VPN profile is not a project default.
# =============================================================================

# rc_askpass_setup <tmpdir> — make `sudo -A` work without a TTY.
# Sets SUDO_A to the sudo invocation callers should use. Two sources, in order:
# SUDO_PASS from .env (we write the askpass), or an askpass the operator already
# exported. The password reaches sudo through the askpass, never argv, so it cannot
# appear in `ps` or a tool log.
rc_askpass_setup() {
  local tmp="${1:?rc_askpass_setup needs a tmpdir}"
  if [ -n "${SUDO_PASS:-}" ]; then
    mkdir -p "$tmp"
    local ap="$tmp/.askpass"
    printf '#!/bin/sh\nprintf "%%s\\n" "$SUDO_PASS"\n' > "$ap"
    chmod 700 "$ap"
    export SUDO_PASS SUDO_ASKPASS="$ap"
    SUDO_A="sudo -A"
    echo "[sudo] askpass wired (sudo -A available to the agent)"
  elif [ -n "${SUDO_ASKPASS:-}" ] && [ -x "${SUDO_ASKPASS:-}" ]; then
    # The operator wired their own askpass. Reuse it instead of making a second
    # copy of the password in .env. It reaches the agent's own `sudo -A` anyway,
    # because the launcher unsets only ANTHROPIC_API_KEY — so honour it here too,
    # otherwise net.sh's VPN bring-up is the one caller left on `sudo -n`.
    export SUDO_ASKPASS
    SUDO_A="sudo -A"
    echo "[sudo] askpass already exported by the operator ($SUDO_ASKPASS)"
  else
    SUDO_A="sudo -n"
    echo "[sudo] no SUDO_PASS and no usable SUDO_ASKPASS — privileged commands need NOPASSWD sudo or they will fail"
  fi
  export SUDO_A
}

_rc_vpn_running_cfg() {   # --config of the running openvpn, via /proc (no pattern can match this shell)
  local pid cfg
  for pid in $(pgrep -x openvpn 2>/dev/null); do
    cfg="$(tr '\0' '\n' < "/proc/$pid/cmdline" 2>/dev/null | awk 'take{print; exit} $0=="--config"{take=1}')"
    [ -n "$cfg" ] && { printf '%s\n' "$cfg"; return 0; }
  done
  return 1
}

# _rc_reachable <ip> -> ok | wrong-server | unknown
#   wrong-server: the gateway returns host-unreachable, so the target is not on this
#                 tunnel's segment — almost always the wrong VPN region, which
#                 otherwise reads to the agent as a broken exploit.
_rc_reachable() {
  local out; out="$(ping -c2 -W2 "$1" 2>&1)"
  printf '%s' "$out" | grep -qiE 'bytes from'  && { echo ok;           return; }
  printf '%s' "$out" | grep -qiE 'unreachable' && { echo wrong-server; return; }
  echo unknown
}

_rc_vpn_connect() {       # <ovpn> <logfile> <ip> <wait>
  local ovpn="$1" logf="$2" ip="$3" wait="${4:-20}" i
  ${SUDO_A:-sudo -n} openvpn --daemon --config "$ovpn" --log "$logf" 2>/dev/null || true
  for i in $(seq 1 "$wait"); do
    sleep 1
    ip route get "$ip" 2>/dev/null | grep -qE 'dev (tun|tap|ovpn)' && return 0
  done
  return 1
}

# rc_vpn_ensure <ip> <ovpn|""> <logfile> <autofix 0|1> <wait>
# Never fatal: a LAN or local target needs no tunnel. It reports clearly, because a
# silently unrouted target makes every command inconclusive and the agent cannot
# tell that from a failing technique.
rc_vpn_ensure() {
  local ip="${1:?}" ovpn="${2:-}" logf="${3:-/dev/null}" autofix="${4:-0}" wait="${5:-20}"
  ovpn="${ovpn/#\~/$HOME}"
  [ -z "$ip" ] && return 0

  if [ -n "$ovpn" ]; then
    local running; running="$(_rc_vpn_running_cfg || true)"
    if [ -n "$running" ] && [ "$(basename "$running")" != "$(basename "$ovpn")" ]; then
      echo "[vpn] WARNING: openvpn is running '$(basename "$running")' but the engagement names '$(basename "$ovpn")' — likely the WRONG server. (net.vpn_autofix = true to reconnect automatically.)"
      if [ "$autofix" = "1" ] && [ -f "$ovpn" ]; then
        echo "[vpn] autofix: reconnecting to $(basename "$ovpn")"
        local p; for p in $(pgrep -x openvpn 2>/dev/null); do ${SUDO_A:-sudo -n} kill "$p" 2>/dev/null; done
        sleep 3; _rc_vpn_connect "$ovpn" "$logf" "$ip" "$wait" || true
      fi
    fi
  fi

  if ip route get "$ip" 2>/dev/null | grep -qE 'dev (tun|tap|ovpn)'; then
    case "$(_rc_reachable "$ip")" in
      ok)           echo "[vpn] $ip routed and reachable" ;;
      wrong-server) echo "[vpn] WARNING: $ip routes through the tunnel but the gateway says host-unreachable — you are almost certainly on the wrong VPN server or region."
                    if [ "$autofix" = "1" ] && [ -f "$ovpn" ]; then
                      local p; for p in $(pgrep -x openvpn 2>/dev/null); do ${SUDO_A:-sudo -n} kill "$p" 2>/dev/null; done
                      sleep 3; _rc_vpn_connect "$ovpn" "$logf" "$ip" "$wait" || true
                      echo "[vpn] after autofix: $(_rc_reachable "$ip")"
                    fi ;;
      unknown)      echo "[vpn] $ip not answering yet (may be booting, or ICMP-filtered)" ;;
    esac
    return 0
  fi

  if [ -n "$ovpn" ] && [ -f "$ovpn" ]; then
    echo "[vpn] no route to $ip — connecting $(basename "$ovpn")"
    if _rc_vpn_connect "$ovpn" "$logf" "$ip" "$wait"; then
      echo "[vpn] tunnel up; $ip: $(_rc_reachable "$ip")"
    else
      echo "[vpn] openvpn started but no route yet — see $logf"
    fi
  elif [ -n "$ovpn" ]; then
    echo "[vpn] configured profile not found: $ovpn"
  else
    echo "[vpn] no route to $ip and no VPN profile configured. Set [network].vpn in engagement.toml, or bring the tunnel up yourself."
  fi
}
