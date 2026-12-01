# Catching a reverse shell with a handler

Admitted under the recipes rule: the failure this prevents is **mechanical** — a
handler that dies at import because there is no controlling terminal, and a raw
shell with no PTY that then breaks on every interactive command. Neither is a
judgement about the target. Which vector gets you execution is still yours.

## The mechanic that breaks it

You have no controlling terminal. A handler that reads the terminal at startup dies
before listening:

```
termios.error: (25, 'Inappropriate ioctl for device')
```

So it goes in tmux, always. The same command works there.

## Start the handler

`penelope` is the handler on a current Kali (`/usr/bin/penelope`). Confirm what
this host has rather than assuming — `redcat doctor` lists handlers and says what
their absence costs.

**Bind the interface that carries the route, never every interface.** `target.env`
holds `tun_dev` and `tun_ip`, resolved from `ip route get <target>` at launch and
rewritten if the route changes. More than one tunnel is normal — a Pro Lab and a
machine VPN can be up together — so an unbound listener can take the callback on the
wrong link, and on a client network it also listens on the LAN. The harness warns
when a listener has no interface.

```bash
. ./target.env          # tun_dev, tun_ip

# in the run's tmux session, never in the foreground
tmux new-session -d -s hdl -x 200 -y 50
tmux send-keys -t hdl "penelope -i $tun_dev -p 4444" Enter
```

`$tun_ip` is the address the target must call back to. `penelope -l` lists the
interfaces it can see if you need to confirm.

Verify the handler is listening **independently of whether a shell arrived** — that
separation is the whole point, because "no shell yet" and "the handler never
started" look identical from the outside:

```bash
tmux capture-pane -pt hdl | tail -5      # the handler's own output
ss -lntp | grep ':4444'                  # bound, and on WHICH address
```

Read the address in the `ss` output, not just the port: `10.129.14.9:4444` is bound
to the tunnel, `0.0.0.0:4444` is bound to everything.

If the port is not bound, your payload never had anywhere to land and any
conclusion about the payload is void.

## Drive it

```bash
tmux send-keys -t hdl '<command>' Enter
sleep 2
tmux capture-pane -pt hdl | tail -20
```

Read the pane; do not assume the command ran. A handler that has sessions shows
them — list them before acting on one.

## Falling back to a bare listener

With no handler available, `nc -lvnp 4444` catches the connection but gives you no
PTY, so `su`, `sudo`, `ssh`, `vi` and tab-completion all misbehave. Upgrade it, in
tmux:

```bash
python3 -c 'import pty;pty.spawn("/bin/bash")'   # on the target
# then, locally: Ctrl-Z
stty raw -echo; fg                                # restore with: stty sane
export TERM=xterm; stty rows 50 cols 200
```

Each of those is mechanics, not strategy. If `stty raw -echo` leaves your terminal
unusable, `stty sane` puts it back.

## How to tell this apart from a failed vector

| what you see | what it means |
|---|---|
| `termios.error` / `Inappropriate ioctl` | no PTY. Classified `inconclusive / no-pty`. Use tmux |
| handler running, port bound, nothing connects | the payload or the egress path failed, not the handler |
| connection then immediate drop | often a shell that needs a PTY, or an egress filter |
| handler never appeared in the pane | it was started outside tmux, or the binary is missing |
| bound to `0.0.0.0` with two tunnels up | the callback may land on the other link; rebind to `$tun_dev` |
| route changed mid-run (`target_health.md` says so) | a tunnel moved. Rebind and reissue the payload with the new `$tun_ip` |

Only the second row says anything about the target.
