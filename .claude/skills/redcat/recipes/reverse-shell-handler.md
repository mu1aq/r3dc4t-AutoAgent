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

```bash
# in the run's tmux session, never in the foreground
tmux new-session -d -s hdl -x 200 -y 50
tmux send-keys -t hdl 'penelope -p 4444' Enter
```

Verify the handler is listening **independently of whether a shell arrived** — that
separation is the whole point, because "no shell yet" and "the handler never
started" look identical from the outside:

```bash
tmux capture-pane -pt hdl | tail -5      # the handler's own output
ss -lntp | grep ':4444'                  # it is actually bound
```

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

Only the second row says anything about the target.
