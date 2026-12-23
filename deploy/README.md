# Containment

The gap between "runs on my Kali box" and "a firm can run it".

```sh
# one engagement
docker compose -f deploy/compose.yml run --rm agent --loop

# two at once, which is the thing a firm does
docker compose -p acme  -f deploy/compose.yml run --rm agent --loop
docker compose -p other -f deploy/compose.yml run --rm agent --loop
```

Four properties, each of which is a thing that goes wrong without it:

| Property | Without it |
|---|---|
| a non-root worker | the containment check in `decide()` is code; a uid is the kernel |
| a read-only filesystem | it makes containment true of the processes `decide()` never sees |
| no capabilities | a toolchain asks for `NET_RAW` and `NET_BIND_SERVICE`; both are granted deliberately or not at all |
| a per-task network | two engagements on one machine must not share a route |

## What is deliberately NOT in it

**The VPN.** A tunnel inside the container needs `/dev/net/tun` and `NET_ADMIN`,
which is a larger grant than everything else here combined. The supported posture
is that the route is brought up on the HOST and the container joins that network.

**`NET_RAW`.** A SYN scan needs it. A connect scan does not, is what an
unprivileged container should be doing, and is the only kind a proxy can carry —
see `src/egress.ts`, which refuses a raw-socket scan when a way out is declared.

**Writable anything but the run directory.** `./deploy/engagement` is the mount,
and it is the same path an operator tars to hand over and deletes to end the
engagement.
