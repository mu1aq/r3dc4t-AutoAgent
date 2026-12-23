# ARTEX, and what it changes about this plan

Read on 2026-12-23 from the repository rather than from write-ups: the README
(most of it), `docs/ARCHITECTURE.md`, `docs/SANDBOX.md` and `SECURITY.md`. The Go
source, the issues and the other linked docs were not read, so "absent" below
means absent from those four pages.

ARTEX is an open-source multi-agent autonomous pentest system: Go backend,
Next.js UI, AGPL-3.0, PostgreSQL for all state, self-hosted with your own LLM
endpoint. Roles are `goals`, `planner`, `worker`, `mainagent`, `retester`. State
is two linked graphs -- an asset graph of what exists, and a per-task exploration
graph of what was tried, with node types goal, intent, fact, finding and hint.

The short version: **it has built the half this plan ranked last, and it does not
have the half this plan thinks is the point.**

## What it has built that we have not

```
  CONTAINMENT              artex-runner is the only service that mounts the
                           Docker socket. Workers run as uid 10001, read-only,
                           no capabilities, on a per-task `internal: true`
                           network, with one egress proxy per task. We run
                           everything as the operator on the attack box.

  EGRESS, MECHANICALLY     a deny-by-default proxy with domain-suffix and CIDR
                           allowlists, deny rules applied BEFORE the allowlists,
                           a "never" list covering RFC1918, loopback, metadata
                           endpoints and the management ranges -- and DNS checked
                           AT DIAL TIME. Only rows with
                           `approved_by_operator = true` grant egress.

                           That last detail closes something our design cannot:
                           we read the TEXT of a command to find its
                           destination, so a name that resolves somewhere else
                           at dial time is invisible to us. They check the
                           connection. This is our Phase 15, last on the list,
                           shipping there.

  EVIDENCE AS CAPTURE      a recording MITM proxy with a generated CA captures
                           Bash and HTTP tool traffic, and a finding is
                           `verified` only when a bound proof/response and
                           verbatim evidence quotes support it. Evidence
                           snapshots survive traffic pruning. Our equivalent is
                           a convention -- a finding needs evidence event ids --
                           and it is not ported yet.

  AN OPERATOR CHANNEL      `ask_operator` and a sidequestion package that
                           SUSPENDS an intent until a human answers; steering is
                           queued and drained by a PreToolUse hook before the
                           next tool call. Mid-run, our only operator channel is
                           HALT.

  A COVERAGE LEDGER        tested/untested per asset, on an asset graph shared
                           across tasks. That is our Phase 4, built.
```

## What this plan has that it does not

```
  THE EVIDENCE AXIS        there is no "did the mechanism ANSWER" separate from
                           "was the answer yes". The nearest concepts are fact
                           and hint nodes and a retester verdict of "Cannot
                           confirm", with the README advising the operator to
                           read the transcript to tell a denied target from a
                           missing dependency. A graph of facts does not prevent
                           the failure that produced our axis: 282 recorded wins
                           that were commands exiting zero.

  REFUTATION AS THE ENGINE goals close via `prove_goal`. Nothing there shrinks
                           the search by KILLING a hypothesis, and refutation is
                           what shrinks an enumeration.

  NEVER-ARRIVED           the distinction between a mechanism that refused and a
                           test that never reached it is absent, and it is the
                           single most common way this work fails.

  STRICT BY DEFAULT        their target gate is on only for tasks with a linked
                           company, budgets are unlimited when unset, and the
                           noise governor is off by default and documented as
                           "best effort, not a security boundary" -- raw nmap is
                           not paced. Our defaults are the real engagement and a
                           lab profile turns things off, which is an inversion we
                           paid for once already.

  DESTRUCTION, SPLIT       no dedicated destructive-action handling found. We
                           separate irreversible from disruptive, refuse to let
                           any profile relax the irreversible ones in a cloud
                           tenancy, and treat audit-trail tampering as
                           destroying the deliverable rather than the target.

  BEYOND THE WEB           asset types are root_domain, subdomain, ip, service,
                           app and endpoint; the worker's nmap shim is TCP
                           connect only, with no -sV, -sC or -O; Active
                           Directory and cloud accounts are absent from the
                           repo. It is a web-first system. Our bar names AD,
                           cloud, busybox and embedded -- unbuilt, but named.
```

## Where it confirms a worry of ours

Its own `SECURITY.md` is the most useful part of the comparison, because it
admits the same shapes:

```
  "when a task has no allow-list, there is no allow rule to apply", so any
  in-scope host from a scanner event enters the graph. That is our
  `untargeted -> allowed` default, in their vocabulary.

  the shared Chromium runs with --no-sandbox, and a renderer exploit is
  "contained only by the container and the executor uid, which can read every
  task's transcripts and workspaces". Several root-by-path reads and symlink
  races are listed as "Residual, not closed here".

  no per-client isolation claim anywhere. The asset graph is company-scoped and
  shared across tasks, and workers can read each other's traces. Our
  per-client-deletable requirement is open there too.
```

A December 2026 review calls ARTEX a research-grade proof of concept. redcat6 has
never met a target. Neither of these is a product yet, and the comparison is
between two plans more than between two products.

## What to take from it

```
  1  SPECIFY EGRESS AS THEY BUILT IT, AND MOVE IT UP. Deny before allow, a
     never-list, and DNS resolved AT DIAL TIME. A text-reading scope gate cannot
     see a name that resolves elsewhere when the socket opens, so this is not
     only an OPSEC control -- it closes a correctness hole in the control we
     already rely on most.

  2  CAPTURE THE TRAFFIC. A recording proxy makes "a finding needs evidence"
     mechanical instead of a convention, and it is the same component as (1).
     One proxy, two jobs.

  3  AN OPERATOR QUESTION THAT SUSPENDS. A run that can ASK rather than guess or
     stop. Our brakes can block and can warn; they cannot ask.

  4  CONTAINMENT. Non-root worker, read-only filesystem, no capabilities, a
     per-task network. This is also what the Claude containment guidance asks
     for, and it is the gap between "runs on my Kali box" and "a firm can run it".
```

The first two are one component and they answer three of our open items at once:
egress, evidence binding, and the scope hole we cannot close by reading text.
That is a stronger argument for building them early than their position on the
checklist implies.
