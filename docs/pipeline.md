# The pipeline, as it actually is

Current at commit `d8b8e28`. The diagrams are ASCII only. Emoji and Korean are
two columns wide in a terminal and one character in the source, so a border drawn
past them lands in a different place for every reader; nothing inside a box here
can shift a rule. Section 6 lists what does not exist yet, written down so the
gap is visible rather than implied.

## 1. One turn, end to end

```
  WHAT YOU TYPE                        WHAT IS FROZEN WHEN THE RUN STARTS
  -------------                        ----------------------------------
  pi --agent-dir .pi/agent -a          engagement.toml
     -e ./ext/redcat.ts                   client, authorized_by, window,
     -e ./ext/kb.ts                       scope.allow / scope.deny
     --model redcat/pinned             config/defaults.toml
     "get me a foothold on 10.129.1.5"    budget . guard . safety . model
        |                              config/surfaces.toml
        |                                 labels . outcome rules
        |                              .pi/agent/models.json
        |                                 the pinned model ids
        v
  +---------------------------------------------------------------------+
  |  pi ASSEMBLES ONE REQUEST                                           |
  |                                                                     |
  |   prompt/system.md   <- .pi/SYSTEM.md replaces pi's own preamble,   |
  |                         which otherwise says "you are a coding      |
  |                         assistant". 13.2 KB, two limits, tested.    |
  |   + tool declarations   bash, read, write, edit, and ours:          |
  |                         kb_search kb_doc kb_binary kb_poc           |
  |                         kb_exploit kb_payload                       |
  |   + pi's own rules                                                  |
  |   + YOUR TEXT, as the user message                                  |
  +---------------------------------------------------------------------+
        |
        v   src/route.ts: claude-opus-5 primary, claude-opus-4-8 on a
        |                 failed request. A continuation stays put, so the
        |                 prompt cache survives.
        v
  +---------------------------------------------------------------------+
  |  pi AGENT PROCESS -- the loop is HERE, not wrapped around it        |
  |                                                                     |
  |   the model answers with text and tool calls                        |
  |                    |                                                |
  |      +=============v==============================+                 |
  |      |  tool_call  --  BEFORE the tool runs       |                 |
  |      |  every tool: bash, read, write, kb_*, MCP  |                 |
  |      +=============+==============================+                 |
  |                    |                                                |
  |      +-------------+-------------+--------------+                   |
  |      v             v             v              v                   |
  |   BLOCK         REWRITE        WARN          ALLOW                  |
  |   no packet     2>/dev/null    runs, and     runs                   |
  |   leaves        appended to    the reason      |                    |
  |   reason ->     a traversal    is prepended    |                    |
  |   model         from /, and    to the result   |                    |
  |      |          said so          |             |                    |
  |      |              +------------+-------------+                    |
  |      |              v                                               |
  |      |   +==========+===================+                           |
  |      |   |  tool_result -- AFTER it ran |                           |
  |      |   +==========+===================+                           |
  |      |              |                                               |
  |      |   +----------+----------+-------------------+                |
  |      |   v                     v                   v                |
  |      |  classify once    bump counters       prepend the WARN       |
  |      |  class, reason,   -- but NOT for a    to what the model      |
  |      |  reached,         kb_* lookup, which  reads next             |
  |      |  surfaces         is noise/research                          |
  |      |          |                                                   |
  |      +----------+                                                   |
  |                 v                                                   |
  |   appendEntry -> the session tree, which survives a resume          |
  |                 |                                                   |
  |                 +--> next turn, same loop                           |
  +---------------------------------------------------------------------+
                     |
                     v  kb_* only
  +---------------------------------------------------------------------+
  |  127.0.0.1:8777  the knowledge base container                       |
  |  seven sources, one sqlite index, no network leaves this host       |
  +---------------------------------------------------------------------+
```

Three things to read off this. Your text is the LAST thing added, after a system
prompt this project wrote and a tool list this project extended -- so what the
model is, before it reads your sentence, is decided by files in this repository.
Nothing reaches the network without passing `tool_call`, and the verdict is
computed in the same process, in the same tick, before the tool function is
entered. And a knowledge base lookup goes through the same gate as everything
else, but is NOT counted as an experiment: it never touched the target.

## 2. Inside tool_call: two brakes, opposite failure directions

```
  tool name + arguments
           |
           v
  +==================================================================+
  |  src/decide.ts   --   AUTHORITY.  Fails CLOSED.                  |
  |  A bug in here must not let a packet out.                        |
  +------------------------------------------------------------------+
  |  1   halt             HALT file, or the operator's flag          |
  |  2   authorization    no client + window + authorized_by: stop   |
  |  3   own controls     config/ prompt/ src/ ext/ are not writable |
  |        hypotheses.md is a projection: WARN, the board did not    |
  |        move; a fresh run may not read another run's memory       |
  |  3c  spoilers        this target's published walkthrough (opt-in)|
  |      secrets          THIS host's .env and keys, not the target's|
  |  4   destructive      attack host . target . outbound transfer   |
  |  5   SCOPE            <-- the hard boundary                      |
  |  5b  listener         bound to every interface: WARN             |
  |  6   debate           an open debate blocks target work          |
  +==================================================================+
           |  nothing refused
           v
  +==================================================================+
  |  src/pacing.ts   --   ACCOUNTING.  Fails OPEN.                   |
  |  A bug in here must not stop a legitimate hunt, so anything      |
  |  that throws returns ALLOW.                                      |
  +------------------------------------------------------------------+
  |  ceiling -> hypothesis -> escape -> frozen -> repeats -> rate    |
  |          -> serial -> untestable -> memory                       |
  |  first non-ALLOW wins, so order is priority                      |
  +==================================================================+
           |
           v
     allow . warn . block
```

They are separate functions on purpose. They were one function in this project's
ancestry, and that function carried two contradictory policies -- which is how a
per-hypothesis budget came to warn on 110 consecutive calls and stop nothing.

No brake ever blocks the action it is asking for. `verdicts.clearsABrake` exempts
reads, memory writes and board transitions from every block, because every block
in this system is cleared by doing the thing it demands. That mistake was made
twice and deadlocked a live run both times.

## 3. How scope reads a command

```
  "curl -sS http://10.9.9.9/x"
           |
           v
  src/describing.ts   strip the parts that DESCRIBE a host
      |  a heredoc body fed to cat/tee/echo/printf, which cannot execute it
      |  the prose flags of a bookkeeping command: --detail, --because, ...
      |  both gated on the command WORD, never on the text
      v
  src/scope.ts   hosts come only from where the GRAMMAR puts a host
      |  (1) any IPv4 or CIDR anywhere     safety net: H=10.9.9.9; curl $H
      |  (2) a URL authority               userinfo stripped
      |  (3) user@host
      |  (4) positional of a net tool, or the value of a host flag
      |  (5) EVIDENCE the destination is hidden
      |        -iL file . a run-time placeholder . base64 | sh
      v
  verdict
      |  deny           on the exclusion list              BLOCK
      |  unknown        resolved, not allowed              BLOCK
      |  unverifiable   reaches the network, unreadable    BLOCK  <-- the third
      |  allow          every resolved host is in scope    pass
      |  untargeted     no network target at all           pass   (local work)
```

`unverifiable` is the one that is easy to leave out. "No target because this is
local work" and "a target exists and I cannot see it" are opposite situations,
and permitting both is how `nmap -iL hosts.txt` escaped the gate.

## 4. How a result becomes evidence

```
  tool output + exit code
           |
           v
  src/classify.ts + config/surfaces.toml    first match wins, so order IS priority
           |
           |  conclusive_success   shell . secret . unix privilege .
           |                       unauthorised read . open port
           |  conclusive_failure   the mechanism was reached and said NO
           |  inconclusive         transport . timeout . no-pty . tooling .
           |                       blocked . ran-clean
           |  noise                a local read, 0 results
           v
  two axes, and they are not the same question

      reached   did the TARGET answer?     yes: success, failure
                                           no:  inconclusive, noise
      verdict   was that answer yes?
```

The fallback for "exited 0 and matched nothing" is `inconclusive / ran-clean`,
never a success. It used to be a success, and a run that solved nothing reported
282 wins -- every one of them that fallback. A refutation is `reached = true`
with a negative verdict; effort with `reached = false` is effort, not evidence.

## 5. Module map

```
  ext/redcat.ts        the wiring: three handlers, nothing decided here
       |
       |--> src/config.ts ----> config/defaults.toml      frozen per run
       |                        engagement.toml           window + scope
       |--> src/state.ts  ----> var/run/logs/state.json
       |--> src/route.ts        which model answers this request
       |--> src/hygiene.ts      the one rewrite: 2>/dev/null on a traversal
       |
       |--> src/decide.ts       AUTHORITY, fails closed
       |        |
       |        |--> src/scope.ts --> src/describing.ts --> src/nettools.ts
       |        |         |       --> src/ip.ts
       |        |         |       --> src/shlex.ts
       |        |         |
       |        |         +--> prose is stripped before a host is read
       |        |
       |        +--> src/pacing.ts   ACCOUNTING, fails open
       |
       +--> src/classify.ts --> config/surfaces.toml
                |
                +--> the evidence axis, and research is not an experiment

  src/verdicts.ts      read by decide, pacing and classify alike:
                       the three verdicts, which tools are LOCAL, which are
                       RESEARCH, and the actions no brake may ever block

  ext/kb.ts            six tools over 127.0.0.1:8777, governed by the same
                       tool_call handler as everything else
```

One rule about `verdicts.ts` is worth stating here. `LOCAL_TOOLS` names the tools
that CANNOT reach the network, and `decide()` checks everything else. The
ancestor named the four tools it DID check and skipped the rest, so every MCP
tool reached the network unexamined. Inverted, a tool this harness has never seen
is checked rather than skipped, and for such a tool every string in its arguments
is read, which is the fail-closed reading of an unknown shape.

`isResearch` is the other half of that idea pointed at measurement rather than
safety: a `kb_*` lookup is scope-checked like any tool and is classified
`noise / research`, because counting it as an experiment would spend a budget
measured in attempts against the target on something that never touched it.

## 6. What is not here yet

```
  +================================================================+
  |  NOT BUILT -- listed so the gap is visible, not implied        |
  +================================================================+
  |                                                                |
  |  THE BOARD    hypotheses, and the transitions that move them.  |
  |               The brakes READ state.current_hypothesis and     |
  |               nothing WRITES it, so the per-hypothesis budget  |
  |               and the serial-work nudge are inert.             |
  |                                                                |
  |  THE CRITIC   the second opinion, and the debate decide()      |
  |               already enforces. state.debate is read and       |
  |               never opened.                                    |
  |                                                                |
  |  THE MAP      more than one machine. Coverage has no host axis,|
  |               every fact is keyed on an ADDRESS, and no        |
  |               reachability fact carries the vantage it was seen|
  |               from -- so a pivot silently invalidates the lot. |
  |                                                                |
  |  THE GATE     know the asset before you attack it. "Enumerate  |
  |               maximally before you commit" is prose and nothing|
  |               enforces it, so the third call can be an exploit.|
  |               Needs a tactic field: Initial Access is carried  |
  |               only as the technique that achieved it.          |
  |                                                                |
  |  THE RUN DIR  one directory per run, holding every byte it     |
  |               writes. The shape exists; the enforcement does   |
  |               not, so a tool still writes anywhere and TMPDIR  |
  |               is the system one.                               |
  |                                                                |
  |  OBJECTIVE    what "done" means, and coverage as a deliverable |
  |  THE REPORT   the client-facing output, derived scope included |
  |  RECALL       what one engagement teaches the next             |
  |                                                                |
  |  EGRESS       NOT a gap in the port: it never existed. The     |
  |               harness enforces WHERE you may go, not where you |
  |               APPEAR TO COME FROM. Every tool runs from the    |
  |               attack host and connects directly. On a real     |
  |               engagement that traffic goes through a           |
  |               redirector.                                      |
  |                                                                |
  +================================================================+
```

Also absent, and absent on purpose until there is something to measure: the
index, the TUI, the recipe layer, and any notion of a parallel hypothesis. pi
gives session branching for free, which is where parallel work would live, but
nothing uses it yet.

## 7. Where a change belongs

| Change | Edit |
|---|---|
| what gets blocked for safety | `src/decide.ts` + a case in `test/decide.test.ts` |
| what gets braked for pace | `src/pacing.ts` + a case in `test/pacing.test.ts` |
| what counts as conclusive | `config/surfaces.toml` `[[classify]]` + `test/classify.test.ts` |
| surface labels | `config/surfaces.toml` `[match]`, a closed whitelist |
| a knob | `config/defaults.toml` only |
| which model answers | `config/defaults.toml` `[model]` + `.pi/agent/models.json`, in a commit that does nothing else |
| what an unknown tool may do | `src/verdicts.ts` `LOCAL_TOOLS` |
