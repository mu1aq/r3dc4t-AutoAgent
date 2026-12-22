# What Claude Code supplied and pi does not

Moving the loop into the agent process bought enforcement, a brake that can
speak, and harness records in the conversation. It also gave up a set of
capabilities that were built into Claude Code and that the previous generation
used daily. None of this is in `from-redcat5.md`, because none of it was redcat5
code: it was the host.

Verified against pi 1.11.0. pi's built-in tools are `read`, `bash`, `powershell`,
`edit`, `write`, `grep`, `find`, `ls`; the default selection is the first four.

## 1. Gone, and load-bearing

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

## 2. Gone, and worth replacing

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

## 3. What pi gives that Claude Code did not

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

## 4. The honest summary

```
  LOST     web research, sub-agents, background shell
  KEPT     skills, MCP, slash commands, hooks-as-events
  GAINED   branching, a model router, result rewriting, custom entries,
           and one enforcement point that cannot be bypassed

  The three losses are all BUILDABLE with pi's own primitives, and all three
  are on the critical path to "well and fast" rather than merely "governed".
  None of them is blocked on pi adding a feature.
```
