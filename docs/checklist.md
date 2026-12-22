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

## Phase 1 -- the run directory, and nothing outside it

A run creates ONE directory named for itself, and every byte that run touches on
disk lives inside it: state, the session, blobs, findings, the memory files, loot,
and the temporary files of every tool it invokes. Nothing else on the machine is
written. This is the foundation the rest of the list writes into, which is why it
is first.

redcat5 had the SHAPE -- `var/engagements/<engagement>/targets/<target>/` with
`logs/`, `blobs/` and `findings/` under it -- and never enforced it. Tools wrote
wherever they liked, `TMPDIR` was the system one, and the only write rule was
"the agent may not edit its own controls".

- [ ] **PORT** the layout: one directory per run, named from the engagement and
      the target, created before anything else happens

```
  var/runs/<engagement>-<target>/
      logs/         state.json and the harness's own records
      sessions/     pi's session JSONL -- run data like everything else
      recon/        COLLECTED AND ORGANISED INFORMATION. The asset inventory,
                    per-service capability notes, extracted artifacts, the
                    held-information table. What the agent builds its picture
                    out of, and what a successor reads first.
      findings/     evidence-backed findings; no event id, not a finding
      loot/         what was pulled OFF the target, kept separate from recon/
                    because one is theirs and one is ours
      tmp/          TMPDIR for every tool the run invokes
      journal.md    append-only decision trail
      worldmodel.md verified facts, the privilege map, negatives with depth
      hypotheses.md the board's projection, generated
      recall.md     what previous engagements proved, generated
```

- [ ] **BUILD** `recon/` is a first-class directory, not a scratch pile. Raw tool
      output stays in the session rather than being copied here: what belongs in
      `recon/` is the ORGANISED form -- what each asset can do, and what each piece
      of held information proves. Duplicating the bytes is how a run directory
      reaches a gigabyte.
- [ ] **BUILD** `tmp/` exists before the first tool runs and is the only temporary
      directory the run uses
- [ ] **PORT** the rule that no absolute path is ever baked into generated state.
      The generation before last wrote an absolute hook path into every run's
      settings, and when the home directory changed every hook died SILENTLY --
      taking logging and the guard with it. Root is DISCOVERED; generated paths are
      relative.
- [ ] **BUILD** wire pi to it: the agent's `cwd` is the run directory, and
      `--session-dir` points inside it so the session JSONL is run data like
      everything else
- [ ] **IMPROVE** `.pi/agent` stays in the REPOSITORY and does not move into the
      run directory. It holds the model pin, the packages and `auth.json` -- repo
      configuration and credentials, not run data. A run that could write it could
      change its own model pin.
- [ ] **BUILD** `TMPDIR`, `TMP` and `TEMP` point at `<rundir>/tmp` before the first
      tool runs, so a tool that writes a scratch file writes it there.
      Most tools honour it; the ones that do not are found by the test below.
- [ ] **BUILD** enforce it in `decide()`: a write whose resolved path is outside the
      run directory is BLOCKED, with the repository's own files readable and never
      writable. This is the generalisation of the control-file rule, and it
      replaces it.
      - the resolved path, not the literal one: `../`, a symlink and `~` all have
        to be resolved before the comparison, or the check is decorative
      - `bash` carries the dangerous case, since a redirection inside a command is
        a write the path fields never see
- [ ] **BUILD** a test that runs a real engagement step and asserts that no file
      was created or modified outside the run directory. A snapshot of mtimes over
      the repository and the home directory before and after is enough, and it is
      the only way to catch the tool that ignores `TMPDIR`.
- [ ] **PORT** a fresh run may not read another run's directory. Already in
      `decide()`; keep it and point it at the new layout.
- [ ] **PORT** retention operates on the directory, and never removes anything a
      finding references. The generation before last kept every byte forever:
      2.5 GB of runs with one run at 1.1 GB and ten timestamped copies of it.
- [ ] **IMPROVE** tmux sessions are named from the run and addressed by ID. A
      target named by IP produced `rc_10.9.9.9_main`, tmux read the dot as
      `session.window`, `kill-session` answered `can't find window: rc_10`, and the
      sessions could not be killed at all -- so `--fresh` inherited the previous
      run's scrollback and a session whose directory had been deleted served
      commands that failed with `getcwd() failed`.
- [ ] **BUILD** the directory is the unit of handover: an operator can tar one path
      and have the whole engagement, and deleting that path leaves nothing behind

## Phase 2 -- the board, because everything above it is inert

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

## Phase 3 -- the inventory gate: know the asset before you attack it

The loop says "enumerate maximally before you commit" and nothing enforces it.
[solving-loop.md](solving-loop.md) section 3 is the design. The point is not
thoroughness as a virtue: most of what is needed to chain is already sitting in a
thorough enumeration, and the work is combining it.

- [ ] **BUILD** a `tactic` field on every classified result, so the harness can
      tell an observation from an attack. Today Initial Access exists only as the
      technique that achieved it -- `injection`, `traversal`, `upload`, `auth` --
      so "is this action an attack?" has no field to read, and the gate cannot
      exist without one.
- [ ] **BUILD** the asset inventory, projected from the log into `recon/`: one row
      per observed CAPABILITY, with the event id that observed it. "SMB on 445" is a service;
      "a writable share anonymous can list" is a function. No evidence id, not in
      the inventory -- the rule findings already live under.
- [ ] **BUILD** the `unexplored` column: what about this asset has NOT been looked
      at. An inventory that only lists what was found cannot say whether
      enumeration is finished, which is the whole point.
- [ ] **BUILD** the held-information side: for each credential, token, name, path,
      certificate subject, redirect target and leaked string already in hand, what
      it PROVES and what it would unlock. This is the half that makes a chain
      visible, and it is the half that gets skipped.
- [ ] **BUILD** the gate itself, in `pacing.ts`: while new facts are still arriving
      per experiment, an Initial Access attempt is braked and the brake NAMES what
      is still unexplored
- [ ] **IMPROVE** key it on SATURATION, never on a count. "Enumerate for N calls
      before attacking" is the arbitrary threshold this project exists to avoid --
      wrong on a single web host and wrong on a five-hop forest, in opposite
      directions. A new fact is a result whose `reached` is true and whose surface
      label or target key has not been seen before; when that rate reaches zero
      across a window, the gate opens.
- [ ] it fails OPEN. There is no safe way for a brake to be certain that
      enumeration is incomplete, so this belongs in `pacing.ts` and never in
      `decide.ts`.
- [ ] it is cleared by doing what it asks: recording an inventory row, and the
      board transition that follows, are never blocked
- [ ] a thin surface opens the gate EARLY rather than stalling it, and
      re-classifying a surface counts as progress -- an empty scan means the
      surface you assumed is not the surface that is there
- [ ] a test with a synthetic event stream: facts still arriving -> braked; facts
      stopped -> open; thin target -> open early; the clearing action -> never
      blocked

## Phase 4 -- the prompt, which IS the solving pipeline

`prompt/system.md` was 296 lines and it is not documentation: it is the nine-stage
loop the agent runs. [solving-loop.md](solving-loop.md) describes it. redcat6
currently runs on pi's default "You are a coding assistant running inside pi".

It splits in two, because four of the nine stages reference machinery that does
not exist yet -- and porting a prompt that tells the agent to use a command it does
not have is a defect redcat5 actually shipped (it said `redcat finding add` while
the command was `findings --add`, and under one objective that instruction was the
only path to done).

### 4a. Lands now -- references no machinery

- [ ] **PORT** MAP THE GAP: the privilege map is the orienting artifact, and an
      action that does not shrink it is collecting trivia
- [ ] **PORT** EXPERIMENT: say what you expect if TRUE and if FALSE before running
      it; if both read the same the test is worthless
- [ ] **PORT** "enumerate maximally before you commit", including the rule that a
      difficulty label tells you how LONG the chain is and never WHERE the path is
- [ ] **PORT** "a thin result is itself a finding -- re-classify the surface"
- [ ] **PORT** the reasoning obligations, and the two limits that were the only
      limits: under 20 KB, and no attack procedure. An earlier, tighter size rule
      cost the prompt its strategic reasoning.
- [ ] **PORT** OBSERVE: "did the mechanism speak?" This one lands now because its
      harness half is already ported -- `classify.reached` IS this question.
- [ ] **IMPROVE** deliver as a pi context file or `--append-system-prompt` rather
      than replacing the base prompt. redcat5 could not fork Claude Code's default
      and had to restate the conventions it discarded; pi's base prompt is small
      and known, so appending is honest here.
- [ ] a test that the prompt is present, within the size limit, and carries no
      attack procedure

### 4b. Waits for its machinery

- [ ] **PORT** ORIENT + the memory contract -- waits on `worldmodel.md`,
      `journal.md`, `recall.md` existing at all
- [ ] **PORT** HYPOTHESIZE and the ranking formula -- waits on Phase 2
- [ ] **PORT** RESEARCH -- waits on a web tool; pi has none (Phase 8)
- [ ] **PORT** "run independent work in parallel" -- waits on sub-agents and a
      background shell (Phase 8). Writing it before they exist asks for something
      the agent cannot do.
- [ ] **PORT** DECIDE -- the brakes behind it are ported but inert without a board
- [ ] **IMPROVE** MEASURE COMPLEXITY: `pacing.budget()` reads
      `state.complexity.band` and nothing ever sets it, so every budget currently
      scales at medium

### 4c. The knowledge base

Routed by THE QUESTION, never by the service. Design is the asset; the content was
mostly never written -- four of eight routes pointed at files that do not exist,
and `recipes/` held one file.

- [ ] **PORT** the router, as a pi skill. pi has skills with on-demand loading, so
      this is a direct replacement.
- [ ] **PORT** `reference/errors.md`: transport / mechanism-refused / AMBIGUOUS
- [ ] **PORT** `probes/falsify.md` and `probes/conclusiveness.md`
- [ ] **PORT** the recipes admission rule, which is the point of `recipes/`
- [ ] **BUILD** the four files that were never written: `reference/protocols.md`,
      `reference/artifacts.md`, `reference/tooling.md`, `probes/position.md`
- [ ] **IMPROVE** the content leans Windows, because that is what the measured runs
      were. Linux and web semantics are the gap.

### 4d. Kill-chain vocabulary

Not decoration: a coverage claim needs a vocabulary the client already reads, and
mapping the labels against ATT&CK is what exposed the holes.

- [ ] **BUILD** split Discovery from Reconnaissance. `scan` and `enum` score as one
      thing, so the outside-in and inside-out views cannot be reported separately.
- [ ] **BUILD** a `collection` label. There is none for staging data, which is what
      a client's impact statement is built from.
- [ ] **BUILD** decide whether Initial Access is a field of its own. Today it exists
      only as the technique that achieved it, so "which tactic reached this host"
      is not queryable -- and it is what a client reads first.
- [ ] **BUILD** surface x tactic x verdict-reached as a report axis
- [ ] Defense Evasion and Impact stay ABSENT. Standing decisions, not gaps: an
      authorised test should look like what the client agreed to, and destructive
      actions are blocked. The related real gap is egress (Phase 10), which is about
      attributable infrastructure rather than hiding.

## Phase 5 -- the critic, which must fail closed

`state.debate` is read by `decide()` and never opened.

- [ ] **PORT** the reviewer, the debate driver, and what the critic asks
- [ ] **IMPROVE** three consecutive failed model calls HALT the solver, or at
      minimum set `unreviewed` in state and print it at the top of the report.
      redcat5's critic died on a 401 and the run continued unreviewed for ~45
      minutes; 282 unexamined wins reached the report with nothing having argued
      against them.
- [ ] **IMPROVE** run it in-process with `ctx.modelRegistry.streamSimple` instead
      of a tmux sidecar, and record its cost with `appendUsage`
- [ ] **BUILD** the verifier as the first sub-agent (see Phase 8): on the measured
      run it returned REJECT on a negative result and was right

## Phase 6 -- what "done" means, and the deliverable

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

## Phase 7 -- the queries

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

## Phase 8 -- the capabilities the host used to supply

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
- [ ] **BUILD** parallel hypotheses over `ctx.fork`. Needs Phase 2 and Phase 7:
      without a board there is nothing to fork on, and without the queries there
      is no way to show it helped.

## Phase 9 -- the platform and the operating system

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

## Phase 10 -- egress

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
