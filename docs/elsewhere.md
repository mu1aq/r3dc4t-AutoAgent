# What exists elsewhere that this does not

One question, three places it has been answered: the generation before this one,
the host this one left, and a comparable system built by other people. Each part
says what is absent HERE and what is present here and absent there, because a
plan that only lists its own gaps mistakes every difference for a deficit.

Measured, not recalled. The line counts are checked against `origin/redcat5`,
pi's behaviour against pi 1.11.0, and ARTEX against its repository.

# Part 1 -- redcat5, the generation before

Measured at redcat6 commit `3a5cb60` against `origin/redcat5`. Line counts exclude
`docs/` and `docs.kr/` on both sides.

```
  redcat5                        15,775 lines
    redcat/        8,217    eval/        4,303    config/   698
    providers/       514    core/          511    prompt/   501
    .claude/         489    root           389    other     153

  redcat6                         3,166 lines
```

The gap is not all work to be done. Some of it is work pi has already done, and
rebuilding it would be the main way to waste this restart.

## Status of every redcat5 module


`PORTED` behaviour carried over and tested. `PARTIAL` some of it carried.
`MISSING` must be built. `pi` pi supplies it; rebuilding is the mistake.
`DROPPED` deliberately gone.

| redcat5 | ln | status | where it is in redcat6 |
|---|---:|---|---|
| `redcat/decide.py` | 426 | PORTED | `src/decide.ts`, minus the `replan` stage |
| `redcat/pacing.py` | 271 | PORTED | `src/pacing.ts` |
| `redcat/scope.py` | 439 | PORTED | `src/scope.ts` + `src/ip.ts` + `src/shlex.ts` + `src/nettools.ts` |
| `redcat/classify.py` | 92 | PORTED | `src/classify.ts` |
| `redcat/describing.py` | 152 | PORTED | `src/describing.ts` |
| `redcat/verdicts.py` | 63 | PORTED | `src/verdicts.ts`, with the tool test inverted |
| `redcat/state.py` | 86 | PORTED | `src/state.ts`, without the fcntl lock |
| `config/surfaces.toml` | 137 | PORTED | copied unchanged |
| `config/defaults.toml` | 302 | PARTIAL | 97 lines: only the knobs the ported code reads |
| `redcat/config.py` | 196 | PARTIAL | `src/config.ts` loads and merges; freezing a run's copy is missing |
| `redcat/hypothesis.py` | 161 | MISSING | the board as records |
| `redcat/board.py` | 69 | MISSING | the transitions that move it |
| `redcat/critic.py` | 486 | MISSING | the reviewer and the debate driver |
| `prompt/roles/critic.md` | 141 | MISSING | what the critic asks |
| `redcat/objective.py` | 158 | MISSING | what "done" means |
| `redcat/report.py` | 360 | MISSING | the deliverable; a finding needs evidence ids |
| `redcat/review.py` | 247 | MISSING | the consumers of the labels, incl. `replan` |
| `redcat/recall.py` | 275 | MISSING | cross-engagement recall as a query |
| `redcat/index.py` | 452 | MISSING | the sqlite view and its queries |
| `redcat/events.py` | 130 | PARTIAL | pi's session JSONL is the stream; blobs and the schema are not |
| `redcat/goal.py` | 318 | MISSING | `redcat eval`, the project's own scorecard |
| `config/goal.toml` | 95 | MISSING | the criteria it scores |
| `redcat/engagement.py` | 294 | PARTIAL | `engagement.example.toml` is read; the directory layout is not |
| `redcat/kickoff.py` | 149 | MISSING | what the solver is told at launch |
| `prompt/system.md` | 296 | MISSING | the reasoning obligations -- see section 3 |
| `redcat/learn.py` | 126 | MISSING | proposals, never auto-applied |
| `redcat/pivot.py` | 124 | MISSING | derived scope from the route table |
| `redcat/cleanup.py` | 40 | MISSING | what we left on their machines |
| `redcat/prune.py` | 75 | MISSING | retention |
| `redcat/watch.py` | 282 | MISSING | flag submission and target health |
| `redcat/doctor.py` | 262 | MISSING | the handoff gate over declared dependencies |
| `config/toolchain.toml` | 61 | MISSING | the declarations it checks |
| `redcat/session.py` | 155 | MISSING | tmux, non-TTY sudo, the VPN, the route |
| `redcat/route.py` | 90 | MISSING | which interface reaches the target |
| `redcat/revive.py` | 62 | MISSING | putting a dead sidecar back, loudly |
| `providers/htb.py` | 469 | MISSING | the platform layer |
| `providers/generic.py` | 34 | MISSING | the contract it is supposed to satisfy |
| `core/hook.py` | 345 | pi | `tool_call` + `tool_result` in `ext/redcat.ts` |
| `core/run_loop.sh` | 21 | pi | the agent loop |
| `core/critic.sh` | 11 | pi | a sidecar is an extension now |
| `redcat/tui.py` | 445 | pi | pi's interactive mode and renderers |
| `redcat/stream.py` | 156 | pi | `--mode json` |
| `redcat/transcript.py` | 223 | pi | the session format |
| `redcat/paths.py` | 32 | pi | `cwd` and `--agent-dir` |
| `redcat/launch.py` | 462 | PARTIAL | pi retries and compacts; crash relaunch and usage backoff are not solved |
| `redcat/cli.py` | 859 | PARTIAL | `pi.registerCommand` replaces the dispatch table, not the subcommands |
| `core/net.sh` | 134 | MISSING | the OS side of tunnels |
| `bin/redcat` | 21 | DROPPED | the entrypoint is `pi` |
| `mcp/servers.json` | 10 | DROPPED | pi owns MCP configuration |
| `.claude/agents/*` | 179 | MISSING | five sub-agents: recon, research, exploit, reverse, verify |
| `.claude/skills/redcat/*` | 310 | MISSING | the routed knowledge layer, which was thin anyway |
| `eval/selftest.sh` + checks | 4,303 | PARTIAL | 51 node tests cover the ported logic; the checkers do not exist |

## What pi supplies, and the cost of rebuilding it


```
  +==================================================================+
  |  DO NOT REBUILD -- 1,233 lines of redcat5 that pi replaces       |
  +==================================================================+
  |  core/hook.py          345   a subprocess twice per tool call,   |
  |                              65 ms each, and a silent death if   |
  |                              its path was wrong                  |
  |  redcat/tui.py         445   a curses board, stdlib only         |
  |  redcat/transcript.py  223   reading Claude Code's stream-json   |
  |  redcat/stream.py      156   the attach feed and its print lock  |
  |  redcat/paths.py        32   root discovery                      |
  |  core/run_loop.sh       21   the loop itself                     |
  |  core/critic.sh         11   a sidecar launcher                  |
  +==================================================================+
  |  pi also gives, which redcat5 never had:                         |
  |    session branching      forks for parallel hypotheses          |
  |    compaction             with a context-usage reading           |
  |    request retry          with a router that can switch models   |
  |    renderers              custom entry types draw themselves     |
  +==================================================================+
```

Session branching is the one worth naming twice. Roadmap item 4 -- run independent
hypotheses in parallel, the only item that buys wall-clock directly -- had no
mechanism in redcat5. In pi it is `ctx.fork(entryId)`.

## The prompt, which was the largest gap and is now filled


redcat6 currently runs on pi's default system prompt. Verified from a live run:

```
  "You are a coding assistant running inside pi, a coding agent harness.
   Help users inspect files, run commands, and modify code."
```

`prompt/system.md` (296 lines) is where redcat5 put the reasoning obligations:
rank by expected value, enumerate maximally before committing, run independent
work in parallel, re-classify a surface after a thin result, assume no flag and
no single host. The evidence from redcat5 is that this half of the thesis WORKED
-- the agent pulled MIT krb5's own writer to establish that a NEGO_MESSAGE header
had to be 96 bytes rather than the 92 it was emitting, and it invalidated its own
negative result when a verifier showed the sweep had zero power to detect what it
was looking for.

That was true when it was written, and it is why `prompt/system.md` exists now:
13.2 KB, loaded through `.pi/SYSTEM.md`, carrying the half of the loop that
references no machinery. The paragraph above is kept because the reasoning it
describes is what the prompt had to carry.

## What redcat6 has that redcat5 did not


| | |
|---|---|
| one enforcement point that covers unknown tools | `LOCAL_TOOLS` is the list, so an MCP tool is checked, not skipped |
| a brake that can speak | a WARN is prepended to the tool result the model reads, rather than logged |
| harness records in the conversation | `appendEntry` survives a resume and needs no second log stream |
| a model pin with a real fallback | `src/route.ts`: the primary answers, a failed request retries elsewhere |
| enforcement in the same tick | no subprocess, no file handshake, no path to get wrong |

## Gaps that survived the port unchanged


These were open in redcat5 and are open now. None of them is a porting debt.

```
  EGRESS          never existed in either generation. The harness enforces
                  WHERE you may go and not where you APPEAR TO COME FROM.
                  Needs an [egress] plane at the same level as scope, with
                  the same failure direction: a declared way out, per-tool
                  knowledge of how to honour it, and the path stated in the
                  report.

  COVERAGE        "this surface was covered by this method and the
                  vulnerability is not there" is the deliverable on a client
                  network. objective.py had a `coverage` kind and no profile
                  ever set it.

  MEASUREMENT     the evidence axis is ported, so the instrument is honest
                  again, but no run has been measured with it. The redcat5
                  numbers cannot be reused: classification happens at write
                  time, so a replay replays what was recorded rather than
                  re-deciding it.

  A LIVE RUN      no engagement has been run end to end on redcat6.
```


# Part 2 -- Claude Code, the host this left

Moving the loop into the agent process bought enforcement, a brake that can
speak, and harness records in the conversation. It also gave up a set of
capabilities that were built into Claude Code and that the previous generation
used daily. None of this is in `elsewhere.md`, because none of it was redcat5
code: it was the host.

Verified against pi 1.11.0. pi's built-in tools are `read`, `bash`, `powershell`,
`edit`, `write`, `grep`, `find`, `ls`; the default selection is the first four.

## Gone, and load-bearing


```
  +==================================================================+
  |  WEB RESEARCH -- WebSearch and WebFetch                          |
  +==================================================================+
  |  pi has neither. Zero hits across its documentation.             |
  |                                                                  |
  |  Why it matters more than it looks: "research the mechanism --   |
  |  the product, the version, the fix commit -- not how this target |
  |  is solved" is the one obligation this harness insists on, and   |
  |  it is the behaviour that produced the best evidence for the     |
  |  thesis: the agent read MIT krb5's own source to explain a       |
  |  status code it had been guessing at.                            |
  |                                                                  |
  |  PARTLY CLOSED. kb/ is an offline knowledge base of six sources  |
  |  served over loopback and reachable as six tools -- see          |
  |  kb/README.md. It answers the LOOKUP half: what a binary can be  |
  |  made to do, whether a public PoC exists for a version, what an  |
  |  error means. It cannot answer the LIVE half: a vendor changelog |
  |  published yesterday, the commit that fixed the bug, a protocol  |
  |  document nobody indexed.                                        |
  |                                                                  |
  |  For the live half, in order of preference:                      |
  |    - an MCP server for search and fetch; pi has full MCP support |
  |    - a custom tool in the extension wrapping an HTTP client      |
  |    - bash + curl, which WORKS today and is the worst option:     |
  |      the scope gate sees curl, the research-host floor in        |
  |      scope.ts is what keeps it from being blocked, and every new |
  |      documentation domain is a new entry in that list            |
  |                                                                  |
  |  Whatever is chosen passes decide() like any other tool, so the  |
  |  research/engagement split in isResearchFetch() still applies    |
  |  and still has to be wired to it.                                |
  +==================================================================+

  +==================================================================+
  |  SUB-AGENTS -- the Task tool and .claude/agents/*.md             |
  +==================================================================+
  |  pi has no built-in sub-agent. It has the parts: ctx.newSession, |
  |  registerTool, and appendUsage({kind: "subagent"}) for the cost  |
  |  accounting. An example extension ships under examples/          |
  |  extensions/subagent/. So this is BUILD, not WAIT.               |
  |                                                                  |
  |  Five agents existed and each one had a reason:                  |
  |    recon-analyst   distils a wall of nmap/ffuf output into facts |
  |                    so the orchestrator's context stays clean     |
  |    researcher      live CVE and exploit lookup, returns a vetted |
  |                    target-matched brief rather than pages        |
  |    exploit-dev     writes and debugs bespoke exploit code        |
  |    reverser        bulk static analysis, keeps decompilation out |
  |                    of the orchestrator's context                 |
  |    verifier        adversarial review BEFORE a claimed win       |
  |                    reshapes strategy, or before anything noisy,  |
  |                    one-shot or irreversible runs                 |
  |                                                                  |
  |  The verifier is the one to build first. On the measured run it  |
  |  returned REJECT on a negative result and was RIGHT: the sweep   |
  |  had zero power to detect what it was looking for. A harness     |
  |  that cannot contradict itself reports its own mistakes as       |
  |  findings.                                                       |
  |                                                                  |
  |  Context isolation is the real product here, not parallelism.    |
  |  pi's session branching gives the parallelism separately.        |
  +==================================================================+

  +==================================================================+
  |  BACKGROUND SHELL -- run_in_background, BashOutput, KillShell    |
  +==================================================================+
  |  pi's bash tool has no background mode.                          |
  |                                                                  |
  |  This is not a convenience. A full-port scan, a long brute force |
  |  and a reverse-shell listener all have to be in flight WHILE     |
  |  other work proceeds, and the one measured run spent 86% of its  |
  |  wall clock with the tunnel idle. "Well AND fast" is half of the |
  |  bar; serial work on independent questions is the cheapest       |
  |  wall-clock there is to recover.                                 |
  |                                                                  |
  |  Also a correctness problem: a handler must be listening BEFORE  |
  |  the payload fires. Without a background job that is a tmux      |
  |  session, which is what redcat5 did -- and tmux is also how a    |
  |  PTY-requiring tool is launched at all.                          |
  |                                                                  |
  |  Build: a custom tool over tmux (send-keys + capture-pane), or   |
  |  a spawn/poll/kill tool triple. Either way it is three tools and |
  |  they all pass decide() -- which means a poll and a kill must be |
  |  cheap enough not to trip the rate and repeat brakes.            |
  +==================================================================+
```

## Gone, and worth replacing


```
  TodoWrite            pi has no built-in todo tool; extensions can register
                       one, and the docs name it as a stateful-tool example.
                       The board supersedes most of what this was used for,
                       so build the board first and see what is left.

  NotebookEdit         not needed here.

  Permission modes     Claude Code's --dangerously-skip-permissions had a
                       counterpart: an interactive confirmation. pi has a
                       project-trust decision and ctx.ui.confirm(). In a
                       headless run neither is available, which is exactly
                       why decide() is the only thing standing between the
                       model and the network. Nothing to port; worth knowing
                       that the safety net is thinner, not thicker.

  Slash commands       pi.registerCommand covers this. Direct replacement.

  Skills               pi has skills with on-demand loading. Direct
                       replacement for .claude/skills/, and the routed
                       knowledge layer can be rebuilt there as-is.

  Hooks                replaced by extension events, with more power: a hook
                       could only approve or deny, tool_call can also REWRITE
                       the arguments.
```

## What pi gives that Claude Code did not


Worth stating so the ledger is honest, and because two of these are mechanisms
the previous generation wanted and could not have.

```
  session branching    ctx.fork(entryId). Roadmap item "run independent
                       hypotheses in parallel" -- the only item that buys
                       wall-clock directly -- had no mechanism before.

  a model router       registerVirtualModel: this model, and that other one
                       when this one fails. redcat5 pinned a model and had
                       no fallback at all.

  result rewriting     tool_result can change what the model reads. This is
                       how a WARN becomes something the model acts on rather
                       than a line in a log nobody opens.

  custom entries       appendEntry plus a renderer: harness records live in
                       the conversation and draw themselves, instead of a
                       second log stream and a curses app to read it.

  in-process everything no subprocess per tool call, no generated hook path
                       to get wrong, no silent death.
```

## The honest summary


```
  LOST     web research, sub-agents, background shell
  KEPT     skills, MCP, slash commands, hooks-as-events
  GAINED   branching, a model router, result rewriting, custom entries,
           and one enforcement point that cannot be bypassed

  The three losses are all BUILDABLE with pi's own primitives, and all three
  are on the critical path to "well and fast" rather than merely "governed".
  None of them is blocked on pi adding a feature.
```

# Part 3 -- ARTEX, built by other people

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

                           That last detail closed something our design could
                           not: we read the TEXT of a command to find its
                           destination, so a name that resolves somewhere else
                           at dial time was invisible to us. They check the
                           connection. TAKEN -- src/proxy.ts resolves at dial
                           time and checks EVERY address a name answers with,
                           because a name with four A records reaches any of
                           them. It was Phase 15, last on the list, and that
                           ranking was wrong.

  EVIDENCE AS CAPTURE      a recording MITM proxy with a generated CA captures
                           Bash and HTTP tool traffic, and a finding is
                           `verified` only when a bound proof/response and
                           verbatim evidence quotes support it. Evidence
                           snapshots survive traffic pruning. TAKEN, and the
                           same process does both jobs for the reason that makes
                           them one component. One difference on purpose: no
                           generated CA and no TLS interception. A CONNECT
                           tunnel is recorded AS a tunnel, with its destination
                           and its size, because a CA on the attack host and a
                           man in the middle of the client's traffic is a larger
                           thing to own than the plaintext is worth.

  AN OPERATOR CHANNEL      `ask_operator` and a sidequestion package that
                           SUSPENDS an intent until a human answers; steering is
                           queued and drained by a PreToolUse hook before the
                           next tool call. OURS IS BUILT NOW (ext/egress.ts) and
                           uses the SAME halt the kill switch uses, so there is
                           one mechanism and one place to look: the question goes
                           in OPERATOR-QUESTION.md, the run halts, and the answer
                           is read on resume. The brakes could block and warn and
                           could not ask, so a run that needed a decision either
                           guessed or stopped.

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
                           cloud, busybox and embedded, and all four are now
                           BUILT in the data model -- AD and busybox through the
                           dialect and intent layers, cloud through src/cloud.ts,
                           embedded through the same "nothing here can answer
                           that is a FACT" path. None of the four has met a real
                           one.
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

Two of those three are CLOSED here now, and in the direction their SECURITY.md
points. `egress.NEVER` is evaluated before any allow list and no allow list
reaches it, so "no allow-list means no allow rule to apply" cannot happen; and
`decide()` blocks a read of another engagement's run directory, so two clients on
one machine cannot see each other. The third -- a browser runtime -- we do not have
at all, which is not a defence so much as a smaller attack surface.

A December 2026 review calls ARTEX a research-grade proof of concept. redcat6 has
never met a target. Neither of these is a product yet.

## What to take from it


All four of these were taken, and the argument for the first two was right: they
are one component and they answered three open items at once.

```
  1  SPECIFY EGRESS AS THEY BUILT IT, AND MOVE IT UP.  TAKEN -- src/egress.ts.
     Deny before allow, a never-list, and DNS resolved AT DIAL TIME. A
     text-reading scope gate cannot see a name that resolves elsewhere when the
     socket opens, so this is not only an OPSEC control -- it closes a correctness
     hole in the control we already rely on most.

  2  CAPTURE THE TRAFFIC.  TAKEN -- src/proxy.ts, the SAME process as (1), for
     the reason that makes them one component: the place that decides whether a
     packet may leave is the place that sees the packet. "A finding needs
     evidence" is mechanical now rather than a convention.
     NOT taken: a generated CA and TLS interception. A CONNECT tunnel is recorded
     as a tunnel, with its destination and size, because a CA on the attack host
     and a man in the middle of the client's traffic is a larger thing to own
     than the plaintext is worth.

  3  AN OPERATOR QUESTION THAT SUSPENDS.  TAKEN -- ask_operator, using the SAME
     halt the kill switch uses so there is one mechanism and one place to look.
     The brakes could block and warn and could not ask, so a run that needed a
     decision either guessed or stopped.

  4  CONTAINMENT.  TAKEN -- deploy/. Non-root worker, read-only filesystem, no
     capabilities, a per-task network. Also what the Claude containment guidance
     asks for, and the gap between "runs on my Kali box" and "a firm can run it".
     NOT verified: the image has never been built.
```

What that leaves is the thing neither project has. A December 2026 review calls
ARTEX a research-grade proof of concept; redcat6 has never met a target. The
comparison is still between two plans more than between two products, and the
mechanisms taken from this document do not change that — they only mean the plan
is now written in code rather than in a checklist.
