# redcat5 -> redcat6: what moved, what did not, and what must never move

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

## 1. Status of every redcat5 module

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

## 2. What pi supplies, and the cost of rebuilding it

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

## 3. The gap that is not in the table: there is no prompt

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

So the brakes are ported and the reasoning is not. Right now redcat6 is a
well-governed coding assistant.

## 4. What redcat6 has that redcat5 did not

| | |
|---|---|
| one enforcement point that covers unknown tools | `LOCAL_TOOLS` is the list, so an MCP tool is checked, not skipped |
| a brake that can speak | a WARN is prepended to the tool result the model reads, rather than logged |
| harness records in the conversation | `appendEntry` survives a resume and needs no second log stream |
| a model pin with a real fallback | `src/route.ts`: the primary answers, a failed request retries elsewhere |
| enforcement in the same tick | no subprocess, no file handshake, no path to get wrong |

## 5. Gaps that survived the port unchanged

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

## 6. The order to build in

Derived from what is inert without it, not from what is interesting.

```
  0  THE RUN DIRECTORY   one directory per run, and nothing written outside
                         it. redcat5 had the shape and never enforced it:
                         tools wrote where they liked and TMPDIR was the
                         system one. It is first because every phase below
                         writes into it.

  1  THE BOARD           hypothesis records + transitions
                         Why first: decide() and pacing() already READ
                         state.current_hypothesis, state.hypotheses,
                         state.frozen and state.parked. Nothing writes any
                         of them, so the per-hypothesis budget, the hard
                         stop, the escape warning, the untestable park and
                         the serial-work nudge are all dead code today.
                         Everything else is downstream of a board.

  2  THE INVENTORY GATE  know the asset before you attack it. "Enumerate
                         maximally before you commit" is prose in both
                         generations and nothing ever enforced it; a brake
                         keyed on whether new facts are still arriving does.
                         Needs a tactic field on a classified result, which
                         does not exist: Initial Access is carried only as
                         the technique that achieved it.

  3  THE PROMPT          prompt/system.md, as a pi context file or an
                         --append-system-prompt. Cheapest large gain in the
                         list: the reasoning half of the thesis is the half
                         redcat5 PROVED, and it is currently absent.

  4  THE CRITIC          state.debate is read by decide() and never opened.
                         Must fail CLOSED: three dead model calls in a row
                         halt the solver or mark the run unreviewed, because
                         282 unexamined wins once reached a report.

  5  OBJECTIVE + REPORT  what "done" means, and the deliverable. Merge the
                         engagement's own objective into the frozen config:
                         redcat5 wrote that block and then ignored it, so
                         the agent and the stop condition read different
                         objectives.

  6  EVENTS + INDEX      the queries. The session tree is already the
                         append-only stream, so this is a reader over it,
                         not a second log.

  7  PARALLEL WORK       ctx.fork over independent hypotheses. Needs the board and the index
                         first: without a board there is nothing to fork on,
                         and without the index there is no way to show it
                         helped.

  8  PLATFORM + OS       providers/, the tunnel, tmux, doctor. Needed for a
                         live run, and nothing above it depends on which lab
                         is on the other end.

  9  EGRESS              ranked last of the real work, not ranked out: a lab
                         does not need it and everything above makes it
                         checkable. It is the one remaining gap that makes
                         the product unusable on a client rather than merely
                         imprecise.
```

A checker layer belongs alongside all of it: redcat5's `eval/` could not see a
platform leak, a provider that did not satisfy its contract, or a net-reaching
tool missing from the gate, which is why those three passed a green suite.
