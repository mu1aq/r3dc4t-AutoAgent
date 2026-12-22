# The checklist

Work through it in order; tick a box only when a test or a measured run proves it.
Each item says what to do and, where the previous generation got it wrong, what to
do DIFFERENTLY -- a port that reproduces a known defect is not a port worth having.

Markers: **PORT** carry it over. **BUILD** it never existed. **IMPROVE** it
existed and was wrong in a way worth fixing while rebuilding.

Context: [goal.md](goal.md) for why, [gotchas.md](gotchas.md) for the traps,
[from-redcat5.md](from-redcat5.md) and [from-claude-code.md](from-claude-code.md)
for what is missing and where it came from.

## Phase 0 -- done

- [x] `tool_call` proves it sees every tool and can block before a packet leaves
- [x] the two brakes, in separate functions with opposite failure directions
- [x] scope, with `unverifiable` as a third verdict
- [x] the evidence axis: `reached` separate from the verdict
- [x] `describing`: prose about a host is not a reach
- [x] `LOCAL_TOOLS` inverted, so an unknown tool is checked rather than skipped
- [x] the model pin, with a fallback a failed request takes
- [x] 51 tests with no model, no network, no target

## Phase 1 -- the board, because everything above it is inert

The brakes already read `state.current_hypothesis`, `state.hypotheses`,
`state.frozen` and `state.parked`. Nothing writes any of them, so the
per-hypothesis budget, the hard stop, the escape warning, the untestable park and
the serial-work nudge are dead code today.

- [ ] **PORT** hypothesis records: open, focus, confirm, refute, park, supersede
- [ ] **PORT** the projection, clearly marked as generated
- [ ] **IMPROVE** the transition is a TOOL, not a shell command the model types.
      redcat5 made the model run `redcat hypothesis --refute H1 --because "..."`,
      which meant the board moved only when the model remembered the syntax, and
      the scope gate had to be taught that the reason text was prose. A
      `registerTool` call has typed arguments and cannot be mistyped.
- [ ] **IMPROVE** the brakes write what they can observe. A refutation needs a
      human judgement, but `spent`, `inconclusive` and "this hypothesis was
      abandoned over budget" are facts the harness already has.
- [ ] **BUILD** `appendEntry` + a renderer so a transition is visible in the
      transcript rather than in a file nobody opens
- [ ] a test that the hard stop fires, and that the transition clearing it is
      never blocked

## Phase 2 -- the prompt, because the reasoning half is currently absent

redcat6 runs on pi's default "You are a coding assistant running inside pi".

- [ ] **PORT** the reasoning obligations: rank by expected value, enumerate
      maximally before committing, run independent work in parallel, re-classify
      a surface after a thin result, assume no flag and no single host, ignore
      difficulty labels and re-derive the surface
- [ ] **PORT** the two limits that were the only limits: under 20 KB, and no
      attack procedure. An earlier, tighter rule cost the prompt its strategic
      reasoning.
- [ ] **IMPROVE** deliver it as a pi context file or `--append-system-prompt`
      rather than replacing the base prompt. redcat5 could not fork Claude Code's
      default prompt and had to restate the conventions it discarded; pi's base
      prompt is small and known, so appending is honest here.
- [ ] a test that the prompt is present and within the size limit

## Phase 3 -- the critic, which must fail closed

`state.debate` is read by `decide()` and never opened.

- [ ] **PORT** the reviewer, the debate driver, and what the critic asks
- [ ] **IMPROVE** three consecutive failed model calls HALT the solver, or at
      minimum set `unreviewed` in state and print it at the top of the report.
      redcat5's critic died on a 401 and the run continued unreviewed for ~45
      minutes; 282 unexamined wins reached the report with nothing having argued
      against them.
- [ ] **IMPROVE** run it in-process with `ctx.modelRegistry.streamSimple` instead
      of a tmux sidecar, and record its cost with `appendUsage`
- [ ] **BUILD** the verifier as the first sub-agent (see Phase 6): on the measured
      run it returned REJECT on a negative result and was right

## Phase 4 -- what "done" means, and the deliverable

- [ ] **PORT** `objective`: flags, access, coverage, report
- [ ] **IMPROVE** merge the engagement's own objective into the frozen config.
      redcat5 wrote an `[objective]` block into the engagement file and never
      merged it, so the agent and the launcher's stop condition read different
      objectives, and `require`, `require_access` and `min_findings` were silently
      discarded.
- [ ] **IMPROVE** `access` was a substring grep of the world model, so the text
      "no root on web01" satisfied a requirement for "root on web01". Either make
      it evidence-backed or mark it unsupported.
- [ ] **IMPROVE** reach `coverage`. No profile ever set it, which is why a
      defensible negative result -- the tier-2 bar -- cannot be produced.
- [ ] **PORT** the report, including the rule that a finding without evidence ids
      is not a finding
- [ ] **PORT** disclosure of scope entered by derivation
- [ ] **BUILD** "surface x effort x whether a verdict was reached" as a first-class
      report section

## Phase 5 -- the queries

The session tree is already the append-only stream, so this is a reader over it,
not a second log.

- [ ] **BUILD** a reader over the session JSONL for the harness's own entries
- [ ] **PORT** the queries: surface coverage, effort without a verdict, the
      conclusive counts, `parallelism`
- [ ] **IMPROVE** no second log stream and no blob store. redcat5 needed both
      because the hook was outside the conversation; `appendEntry` is inside it.
- [ ] **PORT** `redcat eval` and the criteria it scores
- [ ] **IMPROVE** tier 1 bucketed by a `difficulty` field only one provider
      supplied, and tier 2 scored only profiles whose name began with `pentest`,
      so a stranger's own profile scored in no tier at all

## Phase 6 -- the capabilities the host used to supply

See [from-claude-code.md](from-claude-code.md). All three are buildable with pi's
own primitives and all three are on the path to "fast", not just "governed".

- [ ] **BUILD** web research: an MCP server, or a custom tool. Wire it to
      `isResearchFetch` so the research/engagement split still holds.
- [ ] **BUILD** sub-agents over `ctx.newSession` + `registerTool`, with
      `appendUsage({kind: "subagent"})` for the cost. Verifier first, then
      recon-analyst and researcher for context isolation.
- [ ] **BUILD** a background shell: tmux, or a spawn/poll/kill tool triple. A
      handler must be listening before the payload fires, and a PTY-requiring tool
      needs a terminal at all.
- [ ] **IMPROVE** make a poll and a kill cheap enough not to trip the rate and
      repeat brakes -- a brake that fires on its own bookkeeping is the deadlock
      pattern again
- [ ] **BUILD** parallel hypotheses over `ctx.fork`. Needs Phase 1 and Phase 5:
      without a board there is nothing to fork on, and without the queries there
      is no way to show it helped.

## Phase 7 -- the platform and the operating system

Nothing above depends on which lab is on the other end.

- [ ] **PORT** the provider contract, and one provider that satisfies it
- [ ] **IMPROVE** four places in redcat5's generic layer read HTB's own config
      section or name, so a new provider's stop-on-solve behaviour was decided by
      HTB's settings. Make the contract enforced, not documented.
- [ ] **PORT** tmux, non-TTY sudo, the VPN, and the route
- [ ] **IMPROVE** slugs keep dots, so a target named by IP produced a tmux session
      name that tmux reads as `session.window`; `kill-session` answered
      `can't find window: rc_10` and the sessions could not be killed at all.
      Address sessions by ID.
- [ ] **PORT** the handoff gate over declared dependencies
- [ ] **PORT** flag submission and target health, exiting on a state flag and
      never on a file
- [ ] **PORT** retention, and what we left on their machines

## Phase 8 -- egress

Ranked last of the real work, not ranked out: a lab does not need it, everything
above makes it checkable, and it is the one remaining gap that makes this unusable
on a client rather than merely imprecise.

- [ ] **BUILD** a declared way out -- proxy, redirector, jump host -- enforced
      mechanically, with BLOCK as the verdict, because an OPSEC failure cannot be
      undone after the packet
- [ ] **BUILD** per-tool knowledge of how to honour it (`nmap --proxies`,
      `curl -x`, `proxychains` for what has no flag), and refusal for a tool that
      silently cannot
- [ ] **BUILD** a source-identity budget: scan technique, timing, source port and
      user agent are OPSEC decisions the prompt currently makes from memory
- [ ] **BUILD** the report states the egress path used, so the client can check it
      against their own logs

## Running alongside -- the checkers

redcat5's suite could not see a platform leak, a provider that did not satisfy its
contract, or a net-reaching tool missing from the gate. That is why all three
passed a green suite.

- [ ] **BUILD** a coupling check: no module reads another platform's config
- [ ] **BUILD** a contract check: every provider implements every function
- [ ] **BUILD** a gate check: no tool reaching the network is outside `decide()`
- [ ] **IMPROVE** the absolute-path check stripped every string literal before
      grepping, so `open("/home/kali/x")` passed -- and a path is ALWAYS a string
      literal, which is the one thing the rule exists to catch
- [ ] **BUILD** a knob check: every knob in the config has a reader
- [ ] **BUILD** a docs check: the line counts and claims in `docs/` are verified
      against the tree, not quoted from memory

## The gate on all of it

- [ ] a live engagement, end to end, measured by the new instrument. The old
      numbers cannot be reused: classification happens at write time, so a replay
      replays what was recorded rather than re-deciding it.
