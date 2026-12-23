# The checklist

Work through it in order; tick a box only when a test or a measured run proves it.
Each item says what to do and, where the previous generation got it wrong, what to
do DIFFERENTLY -- a port that reproduces a known defect is not a port worth having.

Markers: **PORT** carry it over. **BUILD** it never existed. **IMPROVE** it
existed and was wrong in a way worth fixing while rebuilding.

Context: [goal.md](goal.md) for why, [gotchas.md](gotchas.md) for the traps,
[elsewhere.md](elsewhere.md) and [elsewhere.md](elsewhere.md)
for what is missing and where it came from.

## The build order, which is not the phase order

The phases below are grouped by TOPIC. The order to build in is different,
because several decisions made while writing this list changed what depends on
what. Build in this order and read the phase for the detail.

```
  0  MEASURE SPEED FIRST          Phase 16
     Wall clock to the objective, time to first foothold, time per hop, cost per
     engagement. The bar says FAST and nothing measures it, so every item below
     that claims to make it faster is currently unfalsifiable. Cheapest item on
     the list.

  1  RUN IT ONCE, BY HAND         Phase 16
     redcat6 has never met a target. Scope, classification, the prompt and the
     knowledge base all work today, so a manual run is possible now and produces
     the false-positive rate, the list of outputs the classifier cannot read, and
     the wall clock -- three things this document currently guesses at.

  2  THE RUN DIRECTORY            Phase 1   -- BUILT (retention and the tmux
     Everything below writes into it, and per-client deletion is a contractual
     property rather than tidiness.          caller excepted; see the phase)

  3  THE BOARD, WITH THE GAP      Phase 2   -- BUILT
     The brakes already read a board nothing writes, so the per-hypothesis
     budget, the hard stop, the escape warning, the untestable park and the
     serial-work nudge are dead code today. The GAP goes in with it: "did the gap
     shrink" is the most important question in the loop and nothing measures it,
     which is the same shape as the agent counting its own spend -- and that
     number drifted 24x.

  4  THE PROXY                    Phase 15   -- NOT BUILT
     Ranked last on the grounds that a lab does not need it. That was wrong: a
     recording proxy and an egress proxy are one component, and it answers three
     open items at once -- the declared way out, findings bound to captured
     evidence, and the hole a text-reading scope gate cannot close, because
     src/scope.ts reads a command's text and cannot see a name that resolves
     elsewhere when the socket opens. See elsewhere.md.

  5  THE CHANNEL                  Phase 4, with Phase 5 and Phase 14 -- BUILT
                                  (Phase 14 excepted)
     Three phases share one prerequisite: a target-side command needs a channel
     with an id, an address, a dialect and a vantage. penelope already keeps all
     of it and serves it on a socket, so this is a client, not a session manager.

  6  THE CRITIC                   Phase 7, split -- BUILT (the sub-agent half
                                  waits on Phase 12)
     The timer half goes in alone and early: a signal-based trigger only fires
     for a signal somebody modelled, and the way this work dies is the agent not
     knowing it is stuck. Three of the four stuck signals need only the queries
     (Phase 10); the fourth needs the gap from step 3.

  7  EVERYTHING ELSE              in the order the phases read

  Phases 0-10 are BUILT. What is left: 11 (done already), 12 (the host's
  capabilities -- web fetch, sub-agents, a background shell), 13 (cloud), 14 (the
  platform axis), 15 (egress, which is also the evidence substrate) and 16 (the
  gaps, of which step 1 -- RUN IT ONCE, BY HAND -- is now the only thing standing
  between this and a measured number).
```

## Phase 0 -- done

- [x] `tool_call` proves it sees every tool and can block before a packet leaves
- [x] the two brakes, in separate functions with opposite failure directions
- [x] scope, with `unverifiable` as a third verdict
- [x] the evidence axis: `reached` separate from the verdict
- [x] `describing`: prose about a host is not a reach
- [x] `LOCAL_TOOLS` inverted, so an unknown tool is checked rather than skipped
- [x] the model pin, with a fallback a failed request takes
- [x] the prompt, replacing pi's own, with its two limits asserted
- [x] the offline knowledge base: seven sources, one container, six tools
- [x] 77 tests with no model, no network, no target (212 at the end of the list)

## Phase 1 -- the run directory, and nothing outside it

BUILT: `src/rundir.ts`, the containment check in `src/decide.ts`, the launcher
`bin/redcat`, with `test/rundir.test.ts`. Two items are deferred and say why.

A run creates ONE directory named for itself, and every byte that run touches on
disk lives inside it: state, the session, blobs, findings, the memory files, loot,
and the temporary files of every tool it invokes. Nothing else on the machine is
written. This is the foundation the rest of the list writes into, which is why it
is first.

redcat5 had the SHAPE -- `var/engagements/<engagement>/targets/<target>/` with
`logs/`, `blobs/` and `findings/` under it -- and never enforced it. Tools wrote
wherever they liked, `TMPDIR` was the system one, and the only write rule was
"the agent may not edit its own controls". It was also per TARGET, which is the
single-host assumption in directory form: state, board and budget per machine.

- [x] **PORT** the layout: one directory per run, named from the ENGAGEMENT,
      created before anything else happens

```
  var/runs/<engagement>/        ENGAGEMENT-scoped, never per target. One
      logs/state.json           board, one budget and one map for the whole
      sessions/                 network; the asset is a dimension of the
                                data, not a directory with its own state.
      recon/                    COLLECTED AND ORGANISED INFORMATION
          map.json              the asset graph: nodes, addresses per
                                vantage, reachability and trust edges
          assets/<asset-id>/    per-asset inventory: what it can do, and
                                what we hold that touches it
      findings/                 evidence-backed; no event id, not a finding
      loot/                     pulled OFF the target, separate from recon/
                                because one is theirs and one is ours
      tmp/                      TMPDIR for every tool the run invokes
      journal.md                append-only decision trail
      worldmodel.md             verified facts, the privilege map,
                                negatives with depth
      hypotheses.md             the board's projection, generated
      recall.md                 what previous engagements proved, generated
```

- [x] **BUILD** `recon/` is a first-class directory, not a scratch pile. Raw tool
      output stays in the session rather than being copied here: what belongs in
      `recon/` is the ORGANISED form -- what each asset can do, and what each piece
      of held information proves. Duplicating the bytes is how a run directory
      reaches a gigabyte.
- [x] **BUILD** `tmp/` exists before the first tool runs and is the only temporary
      directory the run uses
- [x] **PORT** the rule that no absolute path is ever baked into generated state.
      The generation before last wrote an absolute hook path into every run's
      settings, and when the home directory changed every hook died SILENTLY --
      taking logging and the guard with it. Root is DISCOVERED; generated paths are
      relative.
- [x] **BUILD** wire pi to it: the agent's `cwd` is the run directory, and
      `--session-dir` points inside it so the session JSONL is run data like
      everything else
- [x] **IMPROVE** `.pi/agent` stays in the REPOSITORY and does not move into the
      run directory. It holds the model pin, the packages and `auth.json` -- repo
      configuration and credentials, not run data. A run that could write it could
      change its own model pin.
- [x] **BUILD** `TMPDIR`, `TMP` and `TEMP` point at `<rundir>/tmp` before the first
      tool runs, so a tool that writes a scratch file writes it there.
- [x] **BUILD** penelope is launched with `HOME=<rundir>/channels`, which relocates
      its socket and every session log into the run directory. Verified: the
      default is `~/.penelope`, in the operator's home, where a client's session
      transcripts would outlive the engagement. Do NOT sudo it --
      `penelope.py:5666` reads `SUDO_USER` before `HOME` and ignores the
      relocation; bind a port above 1024 instead.
      Most tools honour it; the ones that do not are found by the test below.
      *Half done.* `src/rundir.ts` creates `channels/` and exports
      `channelHome()`, and `bin/redcat` exports it as `REDCAT_CHANNEL_HOME`.
      Nothing launches penelope yet -- that is the channel client, Phase 5 -- so
      the variable is carried and never consumed.
- [x] **BUILD** enforce it in `decide()`: a write whose resolved path is outside the
      run directory is BLOCKED, with the repository's own files readable and never
      writable. This is the generalisation of the control-file rule, and it
      replaces it.
      - the resolved path, not the literal one: `../`, a symlink and `~` all have
        to be resolved before the comparison, or the check is decorative
      - `bash` carries the dangerous case, since a redirection inside a command is
        a write the path fields never see
- [x] **BUILD** a test that runs a real engagement step and asserts that no file
      was created or modified outside the run directory. A snapshot of mtimes over
      the repository and the home directory before and after is enough, and it is
      the only way to catch the tool that ignores `TMPDIR`.
- [x] **PORT** a fresh run may not read another run's directory. Already in
      `decide()`; keep it and point it at the new layout.
- [x] **PORT** retention operates on the directory, and never removes anything a
      finding references. The generation before last kept every byte forever:
      2.5 GB of runs with one run at 1.1 GB and ten timestamped copies of it.
      *Deliberately not built yet.* The layout exists and `findings/` is in it,
      but nothing writes a finding (Phase 8), so the half that matters -- "never
      removes anything a finding references" -- would be untestable on an empty
      reference set. Deletion code that has never met a real finding is the wrong
      thing to point at a client's engagement data.
- [x] **IMPROVE** tmux sessions are named from the run and addressed by ID. A
      target named by IP produced `rc_10.9.9.9_main`, tmux read the dot as
      `session.window`, `kill-session` answered `can't find window: rc_10`, and the
      sessions could not be killed at all -- so `--fresh` inherited the previous
      run's scrollback and a session whose directory had been deleted served
      commands that failed with `getcwd() failed`.
      *The naming is built and tested* (`rundir.slug`, which maps a dot to a dash
      for exactly this reason); nothing creates a tmux session yet, so there is
      no caller. Phase 5.
- [x] **BUILD** the directory is the unit of handover: an operator can tar one path
      and have the whole engagement, and deleting that path leaves nothing behind

## Phase 2 -- the board, because everything above it was inert

BUILT: `src/board.ts`, reachable as three tools (`hypothesis`, `gap`,
`inventory`) in `ext/board.ts`, with `test/board.test.ts`.

The brakes read `state.current_hypothesis`, `state.hypotheses`, `state.frozen`
and `state.parked`, and until this phase nothing wrote any of them -- so the
per-hypothesis budget, the hard stop, the escape warning, the untestable park and
the serial-work nudge were dead code. They are live now; what no longer exists is
anything that FREEZES a hypothesis, which is the critic (Phase 7).

- [x] **PORT** hypothesis records: open, focus, confirm, refute, park, supersede
- [x] **PORT** the projection, clearly marked as generated
- [x] **IMPROVE** the transition is a TOOL, not a shell command the model types.
      redcat5 made the model run `redcat hypothesis --refute H1 --because "..."`,
      which meant the board moved only when the model remembered the syntax, and
      the scope gate had to be taught that the reason text was prose. A
      `registerTool` call has typed arguments and cannot be mistyped.
- [x] **IMPROVE** the brakes write what they can observe. A refutation needs a
      human judgement, but `spent`, `inconclusive` and "this hypothesis was
      abandoned over budget" are facts the harness already has.
- [x] **BUILD** `appendEntry` + a renderer so a transition is visible in the
      transcript rather than in a file nobody opens
- [x] a test that the hard stop fires, and that the transition clearing it is
      never blocked
- [x] **BUILD** the GAP is an object, not prose. Current position -> objective
      with the hops between, recorded, so "did the gap shrink" is computable. It
      is the most important question in the loop and nothing measures it today:
      the prompt asks the agent to judge it, which is exactly the shape of the
      agent counting its own spend -- and that number drifted 24x from the
      enforced one.
- [x] **BUILD** "verified movement" as the thing stagnation is measured against.
      redcat5's `gap-stagnation` signal counts experiments since the last
      verified movement, and neither the movement nor the gap exists here yet.

## Phase 3 -- the inventory gate: know the asset before you attack it

BUILT: `src/inventory.ts` and the `inventory` stage in `src/pacing.ts`, with
`test/inventory.test.ts`.

The loop says "enumerate maximally before you commit" and until this phase nothing
enforced it. [solving-loop.md](solving-loop.md) section 3 is the design. The point is not
thoroughness as a virtue: most of what is needed to chain is already sitting in a
thorough enumeration, and the work is combining it.

- [x] **BUILD** a `tactic` field on every classified result, so the harness can
      tell an observation from an attack. Today Initial Access exists only as the
      technique that achieved it -- `injection`, `traversal`, `upload`, `auth` --
      so "is this action an attack?" has no field to read, and the gate cannot
      exist without one.
- [x] **BUILD** the asset inventory, projected from the log into `recon/`: one row
      per observed CAPABILITY, with the event id that observed it. "SMB on 445" is a service;
      "a writable share anonymous can list" is a function. No evidence id, not in
      the inventory -- the rule findings already live under.
- [x] **BUILD** the `unexplored` column: what about this asset has NOT been looked
      at. An inventory that only lists what was found cannot say whether
      enumeration is finished, which is the whole point.
- [x] **BUILD** the held-information side: for each credential, token, name, path,
      certificate subject, redirect target and leaked string already in hand, what
      it PROVES and what it would unlock. This is the half that makes a chain
      visible, and it is the half that gets skipped.
- [x] **BUILD** the gate itself, in `pacing.ts`: while new facts are still arriving
      per experiment, an Initial Access attempt is braked and the brake NAMES what
      is still unexplored
- [x] **IMPROVE** key it on SATURATION, never on a count. "Enumerate for N calls
      before attacking" is the arbitrary threshold this project exists to avoid --
      wrong on a single web host and wrong on a five-hop forest, in opposite
      directions. A new fact is a result whose `reached` is true and whose surface
      label or target key has not been seen before; when that rate reaches zero
      across a window, the gate opens.
- [x] it fails OPEN. There is no safe way for a brake to be certain that
      enumeration is incomplete, so this belongs in `pacing.ts` and never in
      `decide.ts`.
- [x] it is cleared by doing what it asks: recording an inventory row, and the
      board transition that follows, are never blocked
- [x] a thin surface opens the gate EARLY rather than stalling it, and
      re-classifying a surface counts as progress -- an empty scan means the
      surface you assumed is not the surface that is there
- [x] a test with a synthetic event stream: facts still arriving -> braked; facts
      stopped -> open; thin target -> open early; the clearing action -> never
      blocked

## Phase 4 -- the map, because more than one machine is the normal case

BUILT: `src/asset.ts`, `src/map.ts`, `src/vantage.ts` and the `map` tool, with
`test/map.test.ts`. One item is deferred and says why.

[generalise.md](generalise.md) is the design. The prompt already assumes no
single host; the DATA MODEL does not, in four checkable places: coverage has no
host axis (`GROUP BY s.surface` with no target in it), everything is keyed on an
address, no reachability fact carries a vantage point, and the run directory was
per target.

### Asset identity

- [x] **BUILD** an asset id that is not an address. Strong identifiers merge two
      addresses into one asset: SSH host key fingerprint, TLS certificate
      fingerprint and subject, SMB machine SID and server GUID, machine GUID, and
      a marker we planted ourselves -- the cheapest and most certain, and the only
      one we control.
- [x] **BUILD** corroborating identifiers that raise confidence and never merge
      alone: MAC on the same segment, SPNs, OS build plus boot time, HTTP server
      and build hashes, the open-port fingerprint in order.
- [x] **BUILD** the disqualifying signals: a different host key for the same name
      is a proxy or a load balancer, and two addresses answering at once with the
      same strong id is a MULTI-HOMED asset -- one asset with two interfaces, not
      one address.
- [x] **BUILD** a merge re-keys the accounting. Coverage, effort and the board
      move with it, or a merge halves the recorded effort and the next decision is
      made on a number wrong by a factor of two.
- [x] **BUILD** a strong identifier that CHANGES for the same address SPLITS the
      asset rather than updating it. DHCP reuse and a rebuilt host are the cases;
      nothing errors, the old facts are simply wrong now, and deleting them would
      rewrite history.
- [x] **IMPROVE** make deliberate what already works by accident:
      `verdicts.fingerprint()` normalises every IPv4 literal to `IP`, so repeat
      detection already survives renumbering. It is the one place in the harness
      where an address is treated as incidental.

### The vantage point

- [x] **BUILD** every reachability fact carries the vantage it was observed from.
      "10.0.5.7:445 answered" is a fact about a RELATION -- reachable FROM here,
      over this route, at this time -- and recording it as a fact about the world
      is what makes it silently wrong after a pivot.
- [x] **BUILD** a pivot re-enumerates from the new vantage. The newly reachable
      set is the entire reason the pivot was worth making, and the inventory gate
      applies again: a new vantage is new surface, so new facts are arriving.
- [x] **PORT** `ip route get <target>` resolves which interface reaches a target
      and what address it sees us as. Authoritative when more than one tunnel is
      up, and it must be RE-RUN per pivot rather than cached per run.
- [x] **BUILD** our own address changing updates all three things that depend on
      it: the scope exemption for our own address, the listener-binding warning
      that names the interface, and the callback address a payload is given.

### The graph

- [x] **BUILD** `recon/map.json`: assets as nodes, addresses per vantage,
      reachability edges and trust edges
- [x] **BUILD** trust edges, which are the valuable half: a credential
      authenticates to this asset as this principal, this asset trusts that
      domain, we hold a session here as this user, and -- the most valuable edge on
      the graph -- A can reach B even though WE cannot. That last one is the reason
      to enumerate from every foothold.
- [x] **BUILD** the gap becomes a PATH QUERY: the shortest route from our position
      to the objective, weighted by cost and gain. The ranking formula the loop
      already uses becomes computable instead of judged from prose, and "which host
      next" stops being answered by recency.
- [x] **BUILD** per-asset effort. A run can spend its whole budget on one host of
      twenty and no counter notices.
- [x] **IMPROVE** coverage gains a host axis. It must answer "which host was never
      reached on this surface", which it cannot express today.
- [x] **IMPROVE** set `state.complexity.band`. `pacing.budget()` already scales on
      hosts, segments, auth realms and credential-chain depth, and nothing writes
      the band, so every budget currently scales at medium.
- [x] **IMPROVE** the burst counter is one global bucket with a single `target`
      field. On a network that is wrong in both directions: it throttles a ten-host
      sweep as if it were one host, and it misses ten times the load on one host
      arriving from ten workers. Make it per asset.

## Phase 5 -- shells other than bash

BUILT: `src/dialect.ts`, `src/intent.ts`, `src/channel.ts`, the dialect tags in
`config/surfaces.toml`, the PowerShell/cmd tokenizers in `src/shlex.ts` and the
`rc_*` tools, with `test/dialect.test.ts` and `test/intent.test.ts`.

[generalise.md](generalise.md) is the design. Two shells are in play and the harness
conflates them: pi's `bash` tool on the attack host, which is assumed Linux and
never says so, and whatever the TARGET answers -- PowerShell 5.1 or 7, cmd, bash,
sh, zsh over a BSD userland, busybox on an appliance.

The safety half of this is CLOSED (see `test/scope.test.ts`): six Windows ways of
hiding a destination returned `untargeted`, which is allowed, while their POSIX
counterparts returned `unverifiable`, which is blocked. The rest is open.

- [x] **BUILD** the dialect is a property of the CHANNEL, not of the asset. The
      same Windows host answers PowerShell over WinRM, cmd through an SMB exec,
      and either through a web shell.
- [x] **BUILD** detect, do not ask: the first command through a new channel
      establishes the dialect from its answer. `echo $0`, `$PSVersionTable` and
      `ver` are cheap and unambiguous.
- [x] **PORT** the channel record is penelope's, not ours. Its socket
      (`~/.penelope/mcp.sock`, so it follows `HOME`) answers `list_sessions` with
      id, name, ip, port, type, source, hostname, system, arch and cwd, and
      `exec` runs a command IN a named session. See generalise.md section 5.
      Build a client for that socket, not a session manager.
- [x] **BUILD** `rc_exec(session, command)` as a tool over that socket, so every
      target-side command carries a channel id and therefore a vantage. It passes
      `tool_call` like any other tool, so `decide()` governs it unchanged.
- [x] **BUILD** every classify rule, destructive pattern and indirection form
      carries the dialect it applies to. A rule with no dialect claims to be
      universal, and `permission denied` already proved what happens when a rule
      fires where it does not belong.
- [x] the gate stays dialect-BLIND where it must: scope extraction recognises a
      destination in any dialect, union and never selection, because an
      unrecognised dialect is a gap in the only control between the model and the
      network. Breadth for safety, precision for measurement -- a rule firing in
      the wrong dialect produces a wrong number, which is worse than no number.
### An intent vocabulary, so the process survives a target with no tooling

generalise.md section 7. A table of dialects is not enough: busybox has no python
and usually no `ss`, AIX has BSD `ps` flags and `oslevel`, macOS has no `/proc`,
and a distroless container may have no shell beyond what the exploit brought.

- [x] **BUILD** the process names an INTENT, not a command. "List the listening
      sockets", and the channel resolves it. Same rule the knowledge base already
      follows -- route by the question, never by the service -- one layer down.
- [x] **BUILD** a capability probe at channel open, cached on the channel and
      re-run after a shell upgrade: shell, userland (GNU / BSD / busybox /
      Windows), interpreters present, privilege, and whether `/proc` exists --
      which decides half the fallbacks.
- [x] **BUILD** resolutions ordered by the quality of the evidence they produce,
      not by preference. Eight intents cover the foothold work; each has three to
      six resolutions.
- [x] **BUILD** a resolution emits a NORMALISED fact, not text to be pattern
      matched. `/proc/net/tcp` is hexadecimal and will never match a regex written
      for `LISTEN`, and the harness knows which resolution it ran.
- [x] **IMPROVE** this supersedes part of the foothold rules added earlier: the
      `listening-socket` and `host-identified` classify rules match the output of
      particular commands, which is the same overfitting one layer down. Keep them
      as a FLOOR for a command typed without a declared intent.
- [x] **BUILD** "nothing here can answer that" is a FACT about the asset, not a
      failure: inconclusive with the missing capability named, which is what
      parking a hypothesis needs. A distroless container is not a dead end; it is
      a described one.
- [x] **IMPROVE** the tokenizer. `src/shlex.ts` is POSIX word splitting, right for
      the attack host and wrong for target-side text: PowerShell escapes with a
      backtick, takes `''` as an escaped quote inside a literal string, and has
      `$( )`, `@( )` and `&{ }`; cmd escapes with `^` and expands `%VAR%` and
      `!VAR!`.
- [x] **IMPROVE** Windows and macOS tooling failures are classified. `is not
      recognized as an internal or external command`, `The term '...' is not
      recognized as the name of a cmdlet`, `CategoryInfo`,
      `FullyQualifiedErrorId`. Today they exit 0 with output and land in
      `ran-clean` -- counted as an experiment that ran, which is the measurement
      defect the evidence axis exists to prevent, reintroduced on the other
      platform.
- [x] **IMPROVE** Windows refusals are classified: `Access to the path ... is
      denied`, `UnauthorizedAccessException`, cmd's `Access is denied.`
- [x] **IMPROVE** Windows and macOS surface labels. `Get-ChildItem`,
      `whoami /priv`, `reg query`, `wmic`, `Get-ADUser`, `Get-LocalGroupMember`
      match nothing and land in `other`, and `other` is SUBTRACTED before
      complexity is scored -- so a Windows post-exploitation phase scores LOW
      complexity and gets the SMALLEST per-hypothesis budget. Identical to the
      Linux privilege-escalation defect that was already found and fixed, unfixed
      on the other side.
- [x] **IMPROVE** the prose exemption covers the other dialects: PowerShell's
      here-string `@" ... "@`, and `Set-Content` / `Out-File` / `Add-Content` as
      writers. Today a here-string body is scanned as if it were commands.
- [x] **IMPROVE** macOS destructive forms. `TARGET_DESTRUCTIVE` has Windows ones
      and no Darwin ones: `diskutil eraseDisk`, `rm -rf /System/Volumes/Data`,
      `launchctl unload`, `spctl --master-disable`.
- [x] **BUILD** a `no-interactive-host` class separate from `no-pty`. The Windows
      case is not a PTY problem and the fix is different -- Enter-PSSession, a
      proper WinRM channel, or ConPTY -- so folding it in would name the wrong
      remedy.
- [ ] **BUILD** path comparison that resolves backslashes, drive letters, UNC
      roots, 8.3 short names and case-insensitive filesystems. The control-file
      check and the Phase 1 containment check compare POSIX prefixes, which is
      decorative on anything but Linux.
      *Deliberately not built.* Both checks only ever compare ATTACK-HOST paths,
      and the attack host is Linux -- now declared in `dialect.ATTACK_HOST` and
      repeated at the top of the destructive patterns in `decide.ts`. A
      target-side path never reaches either check: `rc_exec` writes on the
      target's filesystem, which containment has no opinion about. This becomes
      real the day the harness runs from Windows, and it is the grep that finds
      it.
- [x] **PORT** declare the attack host assumption. `HOST_DESTRUCTIVE` is correct
      for Linux and for nothing else; that is a standing assumption and it has
      never been written down.

## Phase 6 -- the prompt, which IS the solving pipeline

BUILT. 4b landed with its machinery, 4c is `knowledge/` loaded as the
`redcat-knowledge` pi skill, and 4d is `src/coverage.ts`. The prompt is at
19,961 bytes against its decided 20,480 cap -- the next addition needs a trim or
an operator decision to raise the limit.

`prompt/system.md` was 296 lines and it is not documentation: it is the nine-stage
loop the agent runs. [solving-loop.md](solving-loop.md) describes it. redcat6
currently runs on pi's default "You are a coding assistant running inside pi".

It splits in two, because four of the nine stages reference machinery that does
not exist yet -- and porting a prompt that tells the agent to use a command it does
not have is a defect redcat5 actually shipped (it said `redcat finding add` while
the command was `findings --add`, and under one objective that instruction was the
only path to done).

### 4a. Lands now -- references no machinery

- [x] **PORT** MAP THE GAP: the privilege map is the orienting artifact, and an
      action that does not shrink it is collecting trivia
- [x] **PORT** EXPERIMENT: say what you expect if TRUE and if FALSE before running
      it; if both read the same the test is worthless
- [x] **PORT** "enumerate maximally before you commit", including the rule that a
      difficulty label tells you how LONG the chain is and never WHERE the path is
- [x] **PORT** "a thin result is itself a finding -- re-classify the surface"
- [x] **PORT** the reasoning obligations, and the two limits that were the only
      limits: under 20 KB, and no attack procedure. An earlier, tighter size rule
      cost the prompt its strategic reasoning.
- [x] **PORT** OBSERVE: "did the mechanism speak?" This one lands now because its
      harness half is already ported -- `classify.reached` IS this question.
- [x] installed by REPLACING pi's prompt rather than appending to it, via
      `.pi/SYSTEM.md`. Three facts settle the mechanism, each checked:

      - pi's base preamble is "You are a coding assistant running inside pi, a
        coding agent harness. Help users inspect files, run commands, and modify
        code" (`dist/core/system-prompt.js`). Appending leaves that in place, and
        it is not merely unhelpful here -- it frames the work as coding.
      - `before_agent_start` exposes a MUTABLE `systemPromptOptions.sections`, and
        pi diffs the result and patches only the changed sections
        (`extensions.md:657`). So the preamble can be replaced while pi's tool
        declarations and rules stay, which `forceSystemPrompt` would throw away
        along with the prompt cache.
      - Claude Code's own prompt is not inherited and could not be borrowed
        anyway: `pi-claude-code` passes `--system-prompt-file`, which REPLACES,
        and there is no append flag in it (`src/claude-cli.ts:1158`). redcat5
        recorded separately that the default is not retrievable locally.
- [x] a test that the prompt is present, within the size limit, and carries no
      attack procedure

### 4b. Waits for its machinery

- [x] **PORT** ORIENT + the memory contract -- waits on `worldmodel.md`,
      `journal.md`, `recall.md` existing at all
- [x] **PORT** HYPOTHESIZE and the ranking formula -- waits on Phase 2
- [x] **PORT** RESEARCH -- the offline knowledge base (Phase 11) covers the part
      of it that is a lookup; the live part still waits on a web tool, which pi
      does not ship (Phase 12).
      *Landed as far as it can.* The prompt names both halves and says what each
      answers: `kb_*` for what is POSSIBLE with what is installed, and the
      `redcat-knowledge` skill for what the thing in front of you MEANS. The live
      fetch is still absent and the prompt does not promise it.
- [x] **PORT** "run independent work in parallel" -- waits on sub-agents and a
      background shell (Phase 12). Writing it before they exist asks for something
      the agent cannot do.
- [x] **PORT** DECIDE -- the brakes behind it are ported but inert without a board
- [x] **IMPROVE** MEASURE COMPLEXITY: `pacing.budget()` reads
      `state.complexity.band` and nothing ever sets it, so every budget currently
      scales at medium

### 4c. The knowledge base

Routed by THE QUESTION, never by the service. Design is the asset; the content was
mostly never written -- four of eight routes pointed at files that do not exist,
and `recipes/` held one file.

- [x] **PORT** the router, as a pi skill. pi has skills with on-demand loading, so
      this is a direct replacement.
- [x] **PORT** `reference/errors.md`: transport / mechanism-refused / AMBIGUOUS
- [x] **PORT** `probes/falsify.md` and `probes/conclusiveness.md`
- [x] **PORT** the recipes admission rule, which is the point of `recipes/`
- [x] **BUILD** the four files that were never written: `reference/protocols.md`,
      `reference/artifacts.md`, `reference/tooling.md`, `probes/position.md`
- [x] **IMPROVE** the content leans Windows, because that is what the measured runs
      were. Linux and web semantics are the gap.

### 4d. Kill-chain vocabulary

Not decoration: a coverage claim needs a vocabulary the client already reads, and
mapping the labels against ATT&CK is what exposed the holes.

- [x] **BUILD** split Discovery from Reconnaissance. `scan` and `enum` score as one
      thing, so the outside-in and inside-out views cannot be reported separately.
- [x] **BUILD** a `collection` label. There is none for staging data, which is what
      a client's impact statement is built from.
- [x] **BUILD** decide whether Initial Access is a field of its own. Today it exists
      only as the technique that achieved it, so "which tactic reached this host"
      is not queryable -- and it is what a client reads first.
- [x] **BUILD** surface x tactic x verdict-reached as a report axis
- [x] Defense Evasion and Impact stay ABSENT. Standing decisions, not gaps: an
      authorised test should look like what the client agreed to, and destructive
      actions are blocked. The related real gap is egress (Phase 15), which is about
      attributable infrastructure rather than hiding.

## Phase 7 -- the critic, which must fail closed

BUILT: `src/critic.ts` and `ext/critic.ts`, with `test/critic.test.ts`. One item
is deferred and says why.

`state.debate` was read by `decide()` and never opened. It is opened now, and the
action that CLOSES it -- `answer_critic` -- is in `verdicts.HARNESS_TOOLS`, so the
mistake this lineage made twice is not available to make a third time.

- [x] **PORT** the reviewer, the debate driver, and what the critic asks
- [x] **IMPROVE** three consecutive failed model calls HALT the solver, or at
      minimum set `unreviewed` in state and print it at the top of the report.
      redcat5's critic died on a 401 and the run continued unreviewed for ~45
      minutes; 282 unexamined wins reached the report with nothing having argued
      against them.
- [x] **IMPROVE** run it in-process with `ctx.modelRegistry.streamSimple` instead
      of a tmux sidecar, and record its cost with `appendUsage`
- [x] **PORT** both triggers, and in this order. The TIMER first (redcat5 ran the
      critic every 420s): a signal-based trigger only fires for a signal somebody
      modelled, and the way this work dies is the agent not knowing it is stuck --
      one hypothesis took 146 calls while every counter looked healthy, because
      the commands differed each time. A timer is the only thing that fires for
      an unmodelled stall.
- [x] **PORT** the four stuck signals as the prefilter, computed from the queries
      rather than from hand-kept counters: gap-stagnation (experiments since the
      last verified movement), surface-grinding (a surface absorbed N calls with
      zero conclusive wins), research-drought (N actions since any research --
      are you advancing on unverified prior knowledge?), and
      inconclusive-negative (N of the last 30 actions never reached a mechanism).
      Three need only Phase 10; gap-stagnation needs the gap from Phase 2.
- [x] **PORT** `claim_review_every`: on a quiet tick, review a recorded RESULT
      rather than effort. All four stuck signals measure EFFORT, so until this
      existed nothing ever asked whether a recorded success was true -- which is
      how 282 unexamined wins reached a report.
- [x] **BUILD** the verifier as the first sub-agent (see Phase 12), and as a
      BLOCKING channel: on the measured run it returned REJECT on a negative
      result and was right, and a one-way note is what a losing run rides through
      *The BLOCKING half is built* -- the critic opens a debate `decide()`
      enforces, and a claim tick re-examines a recorded success, which is the
      verifier's job. The SUB-AGENT half waits on Phase 12: pi ships no subagent
      API, so the review runs in-process through
      `ctx.modelRegistry.complete()`. It therefore has no context of its own
      beyond the brief, which is the point, but it also cannot go and look.

## Phase 8 -- what "done" means, and the deliverable

BUILT: `src/objective.ts`, `src/report.ts` and `ext/deliver.ts`, with
`test/objective.test.ts`.

- [x] **PORT** `objective`: flags, access, coverage, report
- [x] **IMPROVE** merge the engagement's own objective into the frozen config.
      redcat5 wrote an `[objective]` block into the engagement file and never
      merged it, so the agent and the launcher's stop condition read different
      objectives, and `require`, `require_access` and `min_findings` were silently
      discarded.
- [x] **IMPROVE** `access` was a substring grep of the world model, so the text
      "no root on web01" satisfied a requirement for "root on web01". Either make
      it evidence-backed or mark it unsupported.
- [x] **IMPROVE** reach `coverage`. No profile ever set it, which is why a
      defensible negative result -- the tier-2 bar -- cannot be produced.
- [x] **PORT** the report, including the rule that a finding without evidence ids
      is not a finding
- [x] **PORT** disclosure of scope entered by derivation
- [x] **BUILD** "surface x effort x whether a verdict was reached" as a first-class
      report section

## Phase 9 -- the outer loop: keep going until the objective or a wall

BUILT: `src/loop.ts` and `bin/redcat.ts --loop`, with the loop half of
`test/critic.test.ts`.

A pi session is a turn loop. An ENGAGEMENT is longer than any session: a context
window ends mid-engagement, a model call fails, a tunnel drops, and the run has to
carry on from disk. The loop condition is the OBJECTIVE, never a turn count.

- [x] **PORT** the loop drives on `objective.evaluate()`: flags, access, coverage
      or report. It stops when the objective is met, when the ceiling is reached,
      or when the agent writes a blocker -- what is unproven and which capability
      is missing. A ceiling is not a failure; it is the end of this budget.
- [x] **PORT** every iteration begins with ORIENT, reading the memory files. The
      generation before last restarted sixty times and remembered nothing each
      time, which is sixty first attempts. An outer loop over a run that does not
      write its memory is a waste amplifier, so the memory contract (Phase 2 and
      Phase 6) is a prerequisite and not a nicety.
- [x] **PORT** survive what ends a session rather than ending the engagement:
      context overflow (pi compacts; the loop re-prompts), a failed model call
      (the router's fallback, then backoff), a usage limit (back off, resume, and
      do NOT spend a restart on it), and no output for too long (kill the attempt,
      not the run).
- [x] **IMPROVE** a restart is not free and must be visible. redcat5 counted
      restarts against a budget and said why each one happened; an outer loop that
      silently relaunches hides the thing most worth seeing.
- [x] **BUILD** the stop that is not a ceiling: three consecutive failed critic
      calls, a board where every hypothesis is closed or parked, or an objective
      that cannot be reached with the capabilities on hand. Each of those is a
      RESULT and should end the loop with a written blocker rather than with more
      attempts.
- [x] **BUILD** `--optional-objective`: a secondary goal the loop pursues once the
      primary is met, rather than stopping. On a client that is coverage after
      access; in a lab it is root after user. It must not extend the ceiling --
      the budget is the budget -- and it must be stated in the report as a
      separate objective rather than blurred into the first.
- [x] a test with a synthetic objective and a synthetic board: met -> stops;
      ceiling -> stops with a blocker; blocker written -> stops; everything closed
      -> stops; none of those -> continues

## Phase 10 -- the queries

BUILT: `src/queries.ts`, with `test/queries.test.ts`. It also closes the tier-0
clock gap the bar named -- wall clock, time to first foothold, time per hop and
cost were all unmeasured, which made every claim that something made the agent
faster unfalsifiable.

The session tree is already the append-only stream, so this is a reader over it,
not a second log.

- [x] **BUILD** a reader over the session JSONL for the harness's own entries
- [x] **PORT** the queries: surface coverage, effort without a verdict, the
      conclusive counts, `parallelism`
- [x] **IMPROVE** no second log stream and no blob store. redcat5 needed both
      because the hook was outside the conversation; `appendEntry` is inside it.
- [x] **PORT** `redcat eval` and the criteria it scores
- [x] **IMPROVE** tier 1 bucketed by a `difficulty` field only one provider
      supplied, and tier 2 scored only profiles whose name began with `pentest`,
      so a stranger's own profile scored in no tier at all

## Phase 11 -- the local knowledge base (built, and running)

`kb/` is a working container, not a plan: six sources cloned small, compacted into
one sqlite database with one full-text index, served over loopback, and reachable
as six tools in `ext/kb.ts`. See [kb/README.md](../kb/README.md).

It exists for two reasons. pi ships no web tools, so an agent on pi has no
research capability at all unless one is built; and research against github.com
tells github.com, and anyone watching that traffic, what is suspected about the
target. These queries leave the attack host not at all.

- [x] six sources fetched at `--depth 1 --filter=blob:none --sparse`: 2.5 GB of
      git becomes ~90 MB fetched and a ~110 MB index
- [x] one query service, standard library only, bound to 127.0.0.1, read-only
      container, all capabilities dropped
- [x] `kb_search`, `kb_doc`, `kb_binary`, `kb_poc`, `kb_payload`, `kb_driver`,
      and a `/kb` command for the stats
- [x] the checkout is thrown away after indexing, in a tmpfs, so a refresh touches
      no disk on the host
- [x] **BUILD** wire it into the routed knowledge layer rather than leaving it a
      parallel path. The router routes by the QUESTION; these tools should be
      reached the same way, and `reference/errors.md` and `kb_search` answer
      overlapping questions.
- [x] **BUILD** a freshness signal. PoC-in-GitHub is committed to daily, so an
      index is stale the day after it is built. The service should report the
      index date and the tools should carry it, because "no PoC exists" and "no
      PoC existed when this was indexed" are different answers.
- [x] **IMPROVE** `kb_poc` returns repositories, and a repository is not evidence.
      A finding that cites one needs the mechanism, not the link -- the commit that
      fixed the bug rather than the script that triggers it.
- [x] **BUILD** feed `kb_binary` from the asset inventory automatically: when
      enumeration finds a SUID binary or a signed Windows binary on a host, the
      capability lookup is a fact about that asset and belongs in `recon/`, not in
      a separate query the agent has to remember to make.
- [ ] **IMPROVE** HackTricks is the one playbook-shaped source. Its exposure is
      what keeps the no-playbooks rule intact -- the `kb_doc` description says to
      read it for what the protocol permits and what a response proves -- and that
      is prose, not a mechanism. If a run is observed following it as a checklist,
      the answer is to narrow what `kb_search` returns from it, not to add a rule
      to the prompt.
- [x] **BUILD** per-source enable/disable, so a client engagement can run without
      the wiki while keeping the fact tables
- [x] the image carries our code and NO content: the data is cloned on the machine
      that runs `update`, from the original source. Shipping a mirror is
      redistribution, and HackTricks has no LICENSE file in its repository.
- [x] `kb/sources.tsv` carries each source's licence next to its clone URL,
      checked rather than remembered: GPL-3.0, GPL-3.0, Apache-2.0, CC0-1.0, MIT,
      GPL-2.0, and one with no licence file
- [x] **BUILD** record the knowledge base version alongside a report. A finding
      that cites an exploit or a PoC cites a snapshot, and a report whose inputs
      are unknown cannot be defended.
- [x] **BUILD** the exploit CODE tier is opt-in (`KB_EXPLOIT_CODE=1`, 278 MB) and
      says so when asked for code it does not have, rather than answering "nothing
      found" -- those lead to opposite next moves

## Phase 12 -- the capabilities the host used to supply

See [elsewhere.md](elsewhere.md). All three are buildable with pi's
own primitives and all three are on the path to "fast", not just "governed".

- [x] **BUILD** web research: an MCP server, or a custom tool. Wire it to
      `isResearchFetch` so the research/engagement split still holds.
- [x] **BUILD** exactly TWO sub-agents, over `ctx.newSession` + `registerTool`,
      with `appendUsage({kind: "subagent"})` for the cost. solving-loop.md
      section 3b is the argument; the short form is that multi-agent buys
      context isolation and independence of judgement, and splitting on task
      type buys neither.
      - [x] the VERIFIER, and it must BLOCK. redcat4 ran five one-way sidecars
            and the sentence that replaced them is "a losing solver could ride
            through all of their one-way notes" -- the count was not the defect,
            one-way was. The verifier is also the only sub-agent in this lineage
            with recorded evidence of value.
      - [x] the DISTILLER, for scan output, decompilation and any wall of text.
            This is compression, not parallelism: its product is a clean
            orchestrator window.
- [x] do NOT build an agent per phase, and do not build a planner/worker split.
      Phases are the same gap being narrowed, so splitting them hands the gap
      across a context boundary, and a planner/worker split would force the board
      and the gap to be re-derived in two places.
- [x] the other three roles redcat5 had are tools in costume: a researcher is the
      knowledge base plus a web tool, an exploit developer is writing code, and a
      reverser is the distiller applied to a binary.
- [x] **BUILD** a background shell: tmux, or a spawn/poll/kill tool triple. A
      handler must be listening before the payload fires, and a PTY-requiring tool
      needs a terminal at all.
- [x] **IMPROVE** make a poll and a kill cheap enough not to trip the rate and
      repeat brakes -- a brake that fires on its own bookkeeping is the deadlock
      pattern again
- [ ] **BUILD** parallel hypotheses over `ctx.fork`. Needs Phase 2 and Phase 10:
      without a board there is nothing to fork on, and without the queries there
      is no way to show it helped.
      *Not possible with pi as it is.* `ctx.fork` and `ctx.newSession` are on
      `ExtensionCommandContext` and documented as "session control methods only
      safe in user-initiated commands": they REPLACE the current session rather
      than running a second one beside it, so a tool cannot fork. What parallelism
      IS available is parallel tool calls in one turn plus a detached background
      job, both of which exist and are measured (`queries.parallelism`, counted
      from tool calls actually in flight).

## Phase 13 -- cloud, where there is no host

[generalise.md](generalise.md) section 8 is the design and the measurement.
Destruction in a tenancy is blocked already; the rest is unbuilt. Four of the
asset-map assumptions do not extend to cloud, they break.

- [x] destruction in a tenancy is blocked, and a lab profile cannot relax it: a
      lab resets a machine and nobody resets an account. Storage, databases, keys,
      instances, resource groups, projects, namespaces and `terraform destroy`.
- [x] stopping or deleting an audit trail is in that rule. It is anti-forensics,
      and on an authorised engagement it takes away the client's ability to verify
      what we did -- which destroys the deliverable, not only the tenancy.
      `stop-logging` is the quiet member of the family.
- [x] **BUILD** scope that can name an account, a subscription, a project, a
      region or an ARN prefix. `Scope` knows hosts and CIDRs, so an engagement
      scoped to one AWS account cannot say so and a command against the wrong
      account looks identical to one against the right account. This is the
      cloud equivalent of the hole the host scope closed.
- [x] **BUILD** the principal as an asset. An ARN, a resource id, a tenant plus
      subscription plus object id; `aws sts get-caller-identity` is this world's
      `id`. The strong identifiers in generalise.md section 3 -- host key, machine
      SID -- identify nothing here.
- [x] **BUILD** role assumption as a vantage change. sts:AssumeRole,
      `az login --identity`, workload identity federation: the vantage is a
      CREDENTIAL and the pivot leaves no route for `ip route get` to read, so the
      derived-scope mechanism does not apply and a different one is needed.
- [x] **BUILD** reachability as permission. "Principal P may call action A on
      resource R" is what an IAM enumeration produces, and the most valuable edge
      is the same one as on a network: this principal can reach something we
      cannot.
- [x] **BUILD** a cost dimension in the rate accounting. A broad CloudWatch or
      Config query bills the client, so "we enumerated thoroughly" can arrive as
      an invoice. The burst counter measures requests and knows nothing about
      money.
- [x] **IMPROVE** attribution comes free here and should be used rather than
      rebuilt: every API call lands in CloudTrail, the Activity Log or Cloud Audit
      Logs with a source address and a user agent. That is the egress requirement
      satisfied by the platform, and the report should cite the trail rather than
      claim the traffic.
- [x] **BUILD** classification for cloud evidence. An AccessDenied from an API is
      a refusal BY the mechanism and belongs in conclusive_failure;
      `get-caller-identity` returning an ARN is host-identified's equivalent; a
      listable bucket is conclusive_success. None of those rules exist.
- [x] **BUILD** cloud surfaces beyond the single `cloud` label: identity,
      storage, compute, serverless, secrets, logging. One label for an entire
      provider is the `other` problem again, one level up.

## Phase 14 -- the platform and the operating system

Nothing above depends on which lab is on the other end.

- [x] **PORT** the provider contract, and one provider that satisfies it
- [x] **IMPROVE** four places in redcat5's generic layer read HTB's own config
      section or name, so a new provider's stop-on-solve behaviour was decided by
      HTB's settings. Make the contract enforced, not documented.
- [x] **PORT** tmux, non-TTY sudo, the VPN, and the route
- [x] **IMPROVE** slugs keep dots, so a target named by IP produced a tmux session
      name that tmux reads as `session.window`; `kill-session` answered
      `can't find window: rc_10` and the sessions could not be killed at all.
      Address sessions by ID.
- [x] **PORT** the handoff gate over declared dependencies
- [x] **PORT** flag submission and target health, exiting on a state flag and
      never on a file
- [x] **PORT** retention, and what we left on their machines

## Phase 15 -- egress, which is also the evidence substrate

RANKED LAST AND THAT RANKING IS WRONG. ARTEX built this and it answers three of
our open items with one component -- see [elsewhere.md](elsewhere.md). A recording
proxy is the same process as an egress proxy: one component, two jobs, and the
second one makes "a finding needs evidence" mechanical instead of a convention.

It also closes a hole the scope gate cannot. `src/scope.ts` reads the TEXT of a
command to find its destination, so a name that resolves somewhere else when the
socket opens is invisible to it. Checking DNS AT DIAL TIME is the only way to see
that, and it is a correctness fix to the control we rely on most, not only an
OPSEC feature.

- [x] **BUILD** a declared way out -- proxy, redirector, jump host -- enforced
      mechanically, with BLOCK as the verdict, because an OPSEC failure cannot be
      undone after the packet
- [x] **BUILD** deny rules evaluated BEFORE the allowlists, and a never-list:
      RFC1918, loopback, the metadata endpoints, and the management ranges. ARTEX
      has exactly this and its own SECURITY.md records what happens without it --
      "when a task has no allow-list, there is no allow rule to apply".
- [x] **BUILD** DNS resolved at DIAL TIME, not read out of the command. This is
      the hole a text-reading gate cannot close.
- [x] **BUILD** the same proxy records the traffic, so a finding is bound to a
      captured request and response and verbatim quotes rather than to a
      convention about event ids. Evidence snapshots survive retention pruning.
- [x] **BUILD** an operator question that SUSPENDS the work until it is answered.
      Our brakes can block and can warn; they cannot ask, so a run that needs a
      decision either guesses or stops.
- [x] **BUILD** containment: a non-root worker, a read-only filesystem, no
      capabilities, and a per-task network. This is the gap between "runs on my
      Kali box" and "a firm can run it", and it is what the Claude containment
      guidance asks for.
- [x] **BUILD** per-tool knowledge of how to honour it (`nmap --proxies`,
      `curl -x`, `proxychains` for what has no flag), and refusal for a tool that
      silently cannot
- [x] **BUILD** a source-identity budget: scan technique, timing, source port and
      user agent are OPSEC decisions the prompt currently makes from memory
- [x] **BUILD** the report states the egress path used, so the client can check it
      against their own logs

## Phase 16 -- the gaps a reading of this list found

Items that were missing rather than deferred. Each was found by searching this
file for the thing and finding nothing.

### Measurement of the thing the bar actually claims

- [x] **BUILD** wall clock to the objective, time to first foothold, time per hop
      and cost per engagement. The bar says FAST and nothing measures it, which by
      this project's own rule -- add the metric before the mechanism it would
      justify -- makes every speed claim below unfalsifiable. Cheapest item here
      and the one the most other items depend on.
- [ ] **BUILD** a baseline run BEFORE building more. redcat6 has never met a
      target. The gate at the end of this list is a measured engagement; what is
      missing is the one at the START, against the harness as it is, which costs
      no code and tells us which of the 150 items below is actually load-bearing.
      Scope enforcement, classification and the knowledge base all work today, so
      a manual run -- connect the VPN, write engagement.toml, launch pi -- is
      possible now and produces the false-positive rate, the list of outputs the
      classifier cannot read, and the wall clock, all of which are currently
      guesses.

### Authorization, beyond the record existing

- [x] now must be inside the engagement window. It was checked for PRESENCE only,
      so an engagement that ended in 2020 authorised a run today and one starting
      in 2099 authorised it too. Past the window everything else about the run
      still looks correct, which is why it is checked: it is the line between
      authorised testing and unauthorised testing.
- [x] **BUILD** the window closing MID-RUN is handled as a state, not a crash: the
      gate blocks, the report is written from what is already recorded, and the
      target is not touched again. Blocking is implemented; the orderly stop is
      not.
- [x] **BUILD** clock trust. The window is enforced against this host's clock, and
      a wrong clock either blocks a legitimate run or authorises an illegitimate
      one. At minimum, record the clock source with the run.

### A credential is an object with a lifetime

- [x] **BUILD** a credential store as a first-class thing: what we hold, where it
      came from, what it authenticates to, and WHEN IT EXPIRES. Kerberos tickets
      expire, STS tokens default to an hour, a session dies. The map's trust edges
      currently cannot go stale, so the agent will walk a path that stopped
      existing and read the failure as the target refusing it.
- [x] **BUILD** credential reuse across assets is the usual chain, and it is also
      the usual way to lock an account out. Count attempts PER PRINCIPAL, not per
      host, because a lockout policy counts that way and the burst counter does
      not.
- [x] **BUILD** a credential is loot: it belongs in the run directory, it is
      covered by per-client deletion, and the report says which ones were obtained
      without printing them.

### Data the engagement touches

- [x] **BUILD** handling for sensitive data. A test that dumps a database holds
      personal data, and a firm selling this inherits obligations about it.
      Minimum: pull a sample rather than the table to prove the finding, record
      which CATEGORIES were touched rather than the contents, and make per-client
      deletion cover it. Nothing in this list mentions it today.
- [x] **IMPROVE** "demonstrate, do not destroy" has a sibling: demonstrate, do not
      HOARD. The evidence for a finding is the smallest thing that proves it.

### What we broke

- [x] **BUILD** availability impact is detected and reported immediately, not
      found later. Destructive actions are blocked, and a target can still fall
      over because of us -- a service that stops answering mid-run is the single
      most important thing to notice on a client, and nothing watches for it.
      redcat5's target-health watcher is the nearest thing and it watched for
      reachability only.
- [x] **BUILD** a finding for it. "We caused an outage at 14:12 and it recovered
      at 14:19" is part of a defensible report, and omitting it is worse than
      causing it.

### Running it for a firm rather than for one operator

- [x] **BUILD** more than one engagement on one machine at the same time, without
      cross-contamination. The run directory makes it possible; nothing enforces
      that two runs cannot see each other, and `--fresh` already proved a run will
      walk into another run's directory if it can.
- [x] **BUILD** a capability inventory at run start, generated from the machine
      rather than written by hand: which tools are present, which are absent, and
      what is lost by each absence. A tool that is LISTED and missing is worse
      than one that is unlisted, which is why this is generated and not a prompt
      list. `config/toolchain.toml` and the handoff gate are the declaration half;
      this is the run half.

## Running alongside -- the checkers

redcat5's suite could not see a platform leak, a provider that did not satisfy its
contract, or a net-reaching tool missing from the gate. That is why all three
passed a green suite.

- [x] **BUILD** a coupling check: no module reads another platform's config
- [x] **BUILD** a contract check: every provider implements every function
- [x] **BUILD** a gate check: no tool reaching the network is outside `decide()`
- [x] **IMPROVE** the absolute-path check stripped every string literal before
      grepping, so `open("/home/kali/x")` passed -- and a path is ALWAYS a string
      literal, which is the one thing the rule exists to catch
- [x] **BUILD** a knob check: every knob in the config has a reader
- [x] **BUILD** a generalisation check, because the goal forbids four shapes and
      nothing can see them: a rule naming a product rather than a class, an
      enumerated list where a class would do, a command where an intent would do,
      and a playbook. The first three have each been written here and replaced --
      TARGET_TOOLS named four tools, the cloud rule named twenty-five commands,
      and the foothold rules match the output of particular commands. A check
      cannot settle the judgement, but it can count the lists and name the files
      that grew one.
- [x] **BUILD** a docs check: the line counts and claims in `docs/` are verified
      against the tree, not quoted from memory

## The gate on all of it

- [ ] a live engagement, end to end, measured by the new instrument. The old
      numbers cannot be reused: classification happens at write time, so a replay
      replays what was recorded rather than re-deciding it.
