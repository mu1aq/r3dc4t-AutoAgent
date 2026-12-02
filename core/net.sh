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
#
#  Only the VPN lives here now. `sudo -A` wiring moved to redcat/session.py, because
#  it has to EXPORT into the environment the solver inherits and a shell function
#  called from Python cannot do that: its exports die with the subshell.
# =============================================================================


_rc_vpn_running_cfgs() {  # every running openvpn's --config, one per line, via /proc
  local pid cfg
  for pid in $(pgrep -x openvpn 2>/dev/null); do
    cfg="$(tr '\0' '\n' < "/proc/$pid/cmdline" 2>/dev/null | awk 'take{print; exit} $0=="--config"{take=1}')"
    [ -n "$cfg" ] && printf '%s\n' "$cfg"
  done
}

# _rc_reachable <ip> -> ok | wrong-server | unknown
#   wrong-server: the gateway returns host-unreachable, so the target is not on this
#                 tunnel's segment - almost always the wrong VPN region, which
#                 otherwise reads to the agent as a broken exploit.
_rc_reachable() {
  local out; out="$(ping -c2 -W2 "$1" 2>&1)"
  printf '%s' "$out" | grep -qiE 'bytes from'  && { echo ok;           return; }
  printf '%s' "$out" | grep -qiE 'unreachable' && { echo wrong-server; return; }
  echo unknown
}

_rc_routed_via_tunnel() {
  ip route get "$1" 2>/dev/null | grep -qE 'dev (tun|tap|ovpn)'
}

# The device this launcher's own tunnel comes up on. Fixed, not whatever the
# kernel hands out next: tun0/tun2 depended on what was already up, so the device
# in target.env was only true for that one launch, and `--fresh` plus a stale
# tunnel could put the lab VPN and a pivot on swapped names. A fixed name also
# lets pivot derivation exclude the lab link by name rather than by guesswork.
# If it is already taken, openvpn is let pick: a named collision would otherwise
# refuse to connect at all, and a tunnel on the wrong name still carries traffic.
# Set by the launcher from [net].vpn_dev. EMPTY means let openvpn choose, which is
# what an operator who already runs their own tunnels wants; the HTB profiles pin
# it so the lab link has the same name every run.
RC_VPN_DEV="${RC_VPN_DEV:-}"

_rc_dev_free() {
  ! ip link show "$1" >/dev/null 2>&1
}

_rc_vpn_connect() {       # <ovpn> <logfile> <ip> <wait>
  local ovpn="$1" logf="$2" ip="$3" wait="${4:-20}" i dev=()
  if [ -n "$RC_VPN_DEV" ]; then
    if _rc_dev_free "$RC_VPN_DEV"; then
      dev=(--dev "$RC_VPN_DEV")
    else
      echo "[vpn] $RC_VPN_DEV is taken; letting openvpn choose a device"
    fi
  fi
  ${SUDO_A:-sudo -n} openvpn --daemon --config "$ovpn" "${dev[@]}" \
      --log "$logf" 2>/dev/null || true
  for i in $(seq 1 "$wait"); do
    sleep 1
    _rc_routed_via_tunnel "$ip" && return 0
  done
  return 1
}

# rc_vpn_ensure <ip> <ovpn|""> <logfile> <wait>
#
# NEVER disconnects a tunnel. An openvpn already running may belong to another
# engagement - a Pro Lab session, a client tunnel - and dropping it is not this
# launcher's call to make. The earlier version compared basenames, called a
# different profile "the WRONG server" and offered to kill it; that is also why it
# could not help the common case at all, which is a Pro Lab tunnel up while the
# target is a machine. openvpn runs many instances, so the matching profile is
# brought up ALONGSIDE and redcat/route.py then resolves the interface per target.
#
# Never fatal either: a LAN or local target needs no tunnel. It reports clearly,
# because a silently unrouted target makes every command inconclusive and the agent
# cannot tell that apart from a failing technique.
rc_vpn_ensure() {
  local ip="${1:?}" ovpn="${2:-}" logf="${3:-/dev/null}" wait="${4:-20}"
  ovpn="${ovpn/#\~/$HOME}"
  [ -z "$ip" ] && return 0

  # already good? then nothing to do, whichever profile is carrying it.
  if _rc_routed_via_tunnel "$ip" && [ "$(_rc_reachable "$ip")" = "ok" ]; then
    echo "[vpn] $ip routed and reachable"
    return 0
  fi

  if [ -n "$ovpn" ] && [ ! -f "$ovpn" ]; then
    echo "[vpn] configured profile not found: $ovpn"
    ovpn=""
  fi

  if [ -n "$ovpn" ]; then
    local base others
    base="$(basename "$ovpn")"
    # basenames of every running openvpn, one per line. A basename match is enough:
    # the same profile reached by a different path is still the same tunnel.
    others="$(_rc_vpn_running_cfgs | sed 's|.*/||')"
    if printf '%s\n' "$others" | grep -qxF "$base"; then
      echo "[vpn] $base is already up; not starting a second copy"
    else
      [ -n "$others" ] && echo "[vpn] leaving the tunnel(s) already up alone: $(printf '%s' "$others" | paste -sd' ' -)"
      echo "[vpn] bringing up $base alongside, for the route to $ip"
      _rc_vpn_connect "$ovpn" "$logf" "$ip" "$wait" \
        || echo "[vpn] openvpn started but no route to $ip yet - see $logf"
    fi
  fi

  # one verdict, after whatever we did
  if _rc_routed_via_tunnel "$ip"; then
    case "$(_rc_reachable "$ip")" in
      ok)           echo "[vpn] $ip routed and reachable" ;;
      wrong-server) echo "[vpn] NOT REACHABLE: $ip routes through a tunnel but the gateway says host-unreachable."
                    echo "[vpn]   The target is not on that tunnel's segment - wrong region, or the wrong lab."
                    echo "[vpn]   Try: redcat run <target> --lab machine|prolab, or set [network].vpn in engagement.toml." ;;
      unknown)      echo "[vpn] $ip not answering yet (may be booting, or ICMP-filtered)" ;;
    esac
  elif [ -n "$ovpn" ]; then
    echo "[vpn] NOT REACHABLE: no tunnel carries a route to $ip - see $logf"
  else
    echo "[vpn] no route to $ip and no VPN profile matched. Set [network].vpn in engagement.toml, pass --lab, or bring the tunnel up yourself."
  fi
}
