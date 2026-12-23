# Where am I, really?

Four questions that are routinely assumed and routinely wrong. Every one of them
has a cheap answer, and getting one wrong invalidates work rather than slowing it
down.

## 1. Which vantage is this fact from?

A reachability fact is a statement about a RELATION — reachable FROM here, over
this route, at this time — not about the world. Recording it as a fact about the
world is what makes it silently wrong after a pivot.

```
  from the attack box     what an external attacker sees
  from a foothold         what that host sees, which is the entire reason the
                          pivot was worth making
```

Nothing from the old vantage becomes false when you move; it stays true *about
that vantage*. What moving requires is **re-enumeration**, because the newly
reachable set is the point.

And: the same machine has different addresses from different vantages. A host
that was `10.10.15.42` from outside is `172.16.3.8` from the foothold. Under
address-keying that is two assets, two coverage rows and two budgets, and a board
that can open the same hypothesis twice without noticing.

## 2. Who am I, and what does that actually permit?

```
  the account              the name is the least useful part
  the groups               membership is authority; on Windows a group SID in
                           the token is the authority, and S-1-5-32-544 is
                           the one that matters
  the privileges           Windows tokens carry privileges that are separate
                           from group membership: SeImpersonate, SeBackup,
                           SeDebug and SeTakeOwnership are each a path, and
                           the system itself reports them
  the integrity level      a medium-integrity admin is not an admin yet
  what the account can
    READ versus WRITE      the useful question. "Can I read this" is a
                           different fact from "am I privileged"
  what it is TRUSTED BY    a service account's value is the services that
                           accept it, not its local rights
```

## 3. What am I running inside?

The container question, which changes everything downstream and is answered by
looking rather than by assuming.

```
  /.dockerenv, /run/.containerenv        a container, announced
  /proc/1/cgroup naming docker/lxc/k8s   same, and which runtime
  PID 1 is not init                      a container, or a chroot
  /proc absent entirely                  distroless, or not Linux
  a mounted docker socket                the host, through the daemon
  capabilities beyond the default set    the container's own escape surface
  a hypervisor string in dmidecode       a VM, which matters for a kernel
                                          exploit and not much else
```

If you are in a container, the host's filesystem, the host's network and the
host's credentials are each a separate question, and a credential found inside is
often a credential FOR something outside.

## 4. What is the blast radius of the thing I am holding?

Before using a capability, know what it touches. This is the control that keeps
an authorised test authorised.

```
  the credential    which services accept it, and whether failures lock the
                    account. A lockout is an incident, not a result.
  the session       whose session, and whether using it disconnects a real
                    user
  the write         what reads that file, and when. A cron, a service
                    restart, a CI job: each is a different timing and a
                    different audience.
  the service       whether the demonstration needs it to keep running. It
                    does.
```

## Our own address, which changes more often than people expect

A new tunnel, a renewed lease, a second interface. Three things depend on it:
the scope exemption for our own address, the listener binding that has to name an
interface, and the callback address a payload is given. Resolve it per PIVOT,
never once per run — more than one tunnel can be up, and an unbound listener can
take the connection on the wrong link.
