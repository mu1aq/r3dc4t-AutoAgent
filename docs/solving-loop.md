# The solving loop, the kill chain, and the knowledge base

The brakes decide what may happen. This document is the other half: how the agent
is supposed to WORK. It lives in prose, in `prompt/system.md`, which redcat6 does
not have yet -- see [checklist.md](checklist.md) Phase 6.

## 1. The loop

Same loop for a single web host and for a five-hop forest. Only the budget
changes, and the harness scales that from what is actually observed.

```
  ORIENT              read the memory files. You may be resuming: continue,
                      never restart. State in one line where you stand and
                      where the objective is.
      |
  MAP THE GAP         the privilege map: current position -> objective, and
                      every hop you can name between them. Everything that
                      follows exists to shrink this gap. An action that does
                      not shrink it is collecting trivia.
      |
  MEASURE COMPLEXITY  count what you can see: hosts, segments, auth realms,
                      services, credential-chain depth, privilege hops. That
                      count -- not a difficulty label, which you ignore even
                      when given one -- sets how much enumeration and research
                      this target deserves.
      |
  HYPOTHESIZE         each board entry carries four things: the claim, the
                      observation that suggests it, THE SINGLE TEST WHOSE
                      RESULT WOULD KILL IT, and the privilege it would gain.
                      A hypothesis you cannot falsify is a wish.
                        score ~= (confidence real) x (gap closed) / (cost)
                        gap closed, ordered:
                          new access > new credential > new surface > new fact
                        cost: time, noise, risk of corrupting target state
      |
  RESEARCH            you are not a knowledge base; you are a reasoner with a
                      browser. Research the MECHANISM: the changelog that
                      names the bug, the commit that fixed it, the protocol
                      document that says what is legal.
      |
  EXPERIMENT          one test, chosen to discriminate. Before running it, say
                      what you expect if the hypothesis is TRUE and what you
                      expect if it is FALSE. If both look the same, the test
                      is worthless.
      |
  OBSERVE             >>> DID THE MECHANISM SPEAK? <<<
                      reached and said no      -> a real negative, recorded
                                                  with depth and confidence
                      never arrived            -> you learned NOTHING about
                                                  the hypothesis. Re-angle.
                      Marking the second as refuted is the single most common
                      way this work fails.
      |
  UPDATE              rewrite the gap; append to the journal: what you tried,
                      what you saw, what it ruled out, what is next and why.
      |
  DECIDE              if the gap did not shrink, do not spend the next action
                      the same way. Grinding is not persistence.
      |
      +-------------------> back to ORIENT
```

Three rules about what you LOOK AT, which are the difference between a target
that yields and one that looks dead:

```
  ENUMERATE MAXIMALLY BEFORE YOU COMMIT
      At the start the whole board is unknown, so the highest-value move is
      almost always widening what you can see. Keep going until enumeration
      stops producing new facts, then pick the richest seam FROM WHAT YOU
      ACTUALLY OBSERVED. A difficulty label tells you how LONG the chain is,
      never WHERE the path is: a hard target walls you in the place you did
      not think to look.

  RUN INDEPENDENT WORK IN PARALLEL
      Most of the wall clock here is waiting on I/O, and the real budget is
      the token window, not the clock. Doing independent things one at a time
      spends the window on waiting. Parallelism is what makes maximal
      enumeration fast rather than slow.

  A THIN RESULT IS ITSELF A FINDING -- RE-CLASSIFY THE SURFACE
      An empty or filtered scan does not mean the target is dead. It means the
      surface you assumed is not the surface that is there. From the evidence
      you already hold -- hostnames, certificate names, bodies, headers,
      redirects, leaked strings -- work out what you are actually facing, then
      research THAT surface and attack it from the evidence.
```

## 2. OBSERVE is already half-built

The loop's central question and the classifier's second axis are the same
question from two sides:

```
  prose, in the prompt            code, in src/classify.ts
  --------------------            ------------------------
  "did the mechanism speak?"      reached = REACHED[class]

  reached and said no             conclusive_failure   reached = true
  reached and said yes            conclusive_success   reached = true
  never arrived                   inconclusive         reached = false
  never touched the target         noise                reached = false
```

So the harness half of the loop's most important rule is ported and tested; the
prose half is absent. That asymmetry is why the prompt can be split in two (see
Phase 6): the parts that reference no machinery can land now.

## 3. The inventory gate: know the asset before you attack it

The loop already says "enumerate maximally before you commit", and it is prose
only. Nothing in either generation stopped the agent from committing to an exploit
on its third call. This section is what makes the rule mechanical, and it changes
what the opening of an engagement looks like:

```
  WRONG                               RIGHT
  -----                               -----
  find a service                      find every service
  recognise it                        for EACH one, establish what it CAN DO:
  attack it                             endpoints, methods, parameters, shares,
  it failed                             principals, versions, auth schemes,
  find another service                  error behaviour, what it trusts
                                      for EACH piece of information already
                                      held, establish what it PROVES and what
                                      it would unlock: a name, a version, a
                                      path, a token, a certificate subject,
                                      a redirect target, a leaked string
                                      THEN rank hypotheses over the whole
                                      picture and commit to the best one
```

The reason is not thoroughness as a virtue. Most of the information needed to
chain is already sitting in a thorough enumeration -- the work is COMBINING it,
and you cannot combine what you never collected. Premature commitment is the usual
reason a solvable target stalls, and a hard target specifically walls you in the
place you did not think to look.

### The artifact

An asset inventory under `recon/` in the run directory, projected from the log
rather than written by hand, with one row per observed capability:

```
  asset        the host, the service, the endpoint
  function     what it can DO -- not what it is. "SMB on 445" is a service;
               "a writable share that anonymous can list" is a function.
  evidence     the event id that observed it. No evidence, not in the
               inventory -- the same rule findings already live under.
  implies      what this would unlock if used, in the gap's own terms:
               new access > new credential > new surface > new fact
  unexplored   what about this asset has NOT been looked at yet
```

The last column is the one that makes the gate possible. An inventory that only
lists what was found cannot say whether enumeration is finished.

### The gate keys on SATURATION, not on a count

A rule of the form "enumerate for N calls before attacking" is the arbitrary
threshold this project exists to avoid -- it would be wrong on a single web host
and wrong on a five-hop forest in opposite directions. The condition is
observational:

```
  while NEW FACTS are still arriving per experiment, an Initial Access attempt
  is braked, and the brake names what is still unexplored
```

"New facts" is measurable from data the harness already classifies: a result whose
`reached` is true and whose surface label or target key has not been seen before.
When that rate falls to zero across a window, enumeration has saturated and the
gate opens.

Three properties this must have, each one a lesson already paid for:

```
  IT IS ACCOUNTING, SO IT FAILS OPEN.  It belongs in pacing.ts and never in
  decide.ts. A bug in it must not stop a legitimate hunt, and there is no safe
  way for a brake to be certain that enumeration is incomplete.

  IT IS CLEARED BY DOING WHAT IT ASKS.  Recording an inventory row, and the
  board transition that follows from it, are never blocked. A brake that
  refuses the thing it demands is a trap, and that trap has been built twice.

  A THIN SURFACE IS NOT A STALLED GATE.  On a target that genuinely yields
  little, the facts stop arriving early and the gate opens early -- which is
  correct. And re-classifying a surface counts as progress, because an empty
  scan means the surface you assumed is not the surface that is there.
```

### What it needed, and where it now is

The gate could not brake "an Initial Access attempt" while the harness could not
tell which actions those were. `config/surfaces.toml` carried Initial Access only
as the TECHNIQUE that achieved it -- `injection`, `traversal`, `upload`, `auth` --
so "is this action an attack or an observation?" had no answer to read.

That hole is closed. `[tactic]` in `config/surfaces.toml` maps the label
whitelist to `observe | attack | post`, `classify.tactic()` reads it, and every
`redcat_result` entry carries the field. A label absent from the table is a
SERVICE (web, smb, ad, db) -- a dimension of the action, not a stage of it -- and
an action whose labels name no tactic counts as an observation, which is the
fail-open reading.

```
  the design, above                 the code
  -----------------                 --------
  asset/function/evidence/          inventory.Row, appended as JSONL under
    implies/unexplored                recon/assets/<asset>/inventory.jsonl
  "is this an attack?"              classify.tactic(labels, root)
  new facts still arriving          inventory.newFact / observe / saturated
  the gate                          the `inventory` stage in pacing.ts
  cleared by doing what it asks     verdicts.HARNESS_TOOLS, exempt by name
```

Two rows exist, and the difference is the gate's whole mechanism: the harness
projects an OBSERVED row from the log for every result that reached the target,
and those cannot open the gate, because a row that says what was found cannot say
whether anything is left. A RECORDED row carries `unexplored`, and only the agent
can fill it.

The ASSET is an identity now, not an address (`src/asset.ts`, Phase 4), so one
host reached by two names is one asset -- and a merge moves the inventory, the
effort and the board with it. What the gate still cannot see is whether
enumeration saturated *for this asset* rather than for the run: the saturation
window is global, so a fresh asset discovered late inherits a quiet window. The
per-asset version needs the asset dimension on `state.facts`, which is the
smallest remaining piece of this phase.

## 3b. How many agents, and split on what

Multi-agent is neither good nor bad. It buys two specific things and costs one,
and this lineage has evidence for all three.

```
  redcat4   five model-driven sidecars -- oversee, auditor, sameness judge,
            surrender gate, tier-2 labeller -- across two tmux sessions, four
            prompt files and two jsonl streams. The sentence critic.py left
            behind when it collapsed them into one:

              "a losing solver could ride through all of their one-way notes."

            The count was not the defect. ONE-WAY was. An observer that cannot
            block is an observer a losing run walks past, however many of them
            there are. What replaced five was not fewer opinions but a different
            channel: one critic that speaks only in questions and holds exactly
            one BLOCKING channel.

  redcat5   five sub-agents and a critic. Exactly one has recorded evidence of
            value: the verifier returned REJECT on a negative result and the
            solver accepted the substance and invalidated its own finding.

  ARTEX     goals, planner, worker, mainagent, retester, three workers per task.
            A December 2026 review calls it research-grade.
```

### What it buys

```
  CONTEXT ISOLATION       the real product, and it is compression rather than
                          parallelism. A distiller that reads nine thousand
                          lines of scan output and returns twenty facts keeps
                          the orchestrator's window clean. Decompilation is the
                          same case.

  INDEPENDENCE OF
  JUDGEMENT               a verifier that shares the solver's context shares its
                          assumptions. The value in that REJECT came from NOT
                          having seen the reasoning that produced the claim, and
                          no amount of self-reflection in one context
                          reproduces it.
```

### What it costs

Coordination becomes the system: the harness turns into a thing about keeping
agents in step rather than a thing about the engagement. And every agent that
keeps its own truth diverges from the others -- redcat5 proved that failure with
ONE agent, where the model's own spend figure read 2/14 while the guard counted
137/36 for the same hypothesis.

### The rule

**Split on CONTEXT and on INDEPENDENCE OF JUDGEMENT. Never split on task type.**

An agent per phase -- a recon agent, an exploitation agent, a reporting agent --
is the bad shape. Phases are not independent: they are the same gap being
narrowed, so splitting them means handing the gap across a context boundary. A
planner/worker split is the same mistake with better names, and it would force
the board and the gap to be re-derived in two places.

So: two, and both earn their place from the list above.

```
  verifier    independence of judgement, and the only one with recorded
              evidence. It must BLOCK, like the critic, because a one-way note
              is what a losing run rides through.
  distiller   context isolation: scan output, decompilation, any wall of text.
```

The other three redcat5 had are not roles, they are tools wearing role costumes.
A researcher is the knowledge base plus a web tool; an exploit developer is
writing code, which the agent already does; a reverser is the distiller applied
to a binary.

## 4. Where this sits in a kill chain

Worth mapping, for two concrete reasons rather than as decoration: a coverage
claim needs a vocabulary a client already reads, and the label set in
`config/surfaces.toml` turns out to have holes that only show up against one.

**The Lockheed Martin Cyber Kill Chain fits badly, and saying why is the useful
part.** It is linear, single-intrusion and written for defenders describing an
APT: Reconnaissance, Weaponization, Delivery, Exploitation, Installation,
Command and Control, Actions on Objectives. This loop is iterative and
hypothesis-driven, and an engagement spends most of its budget oscillating inside
two of those seven phases. Forcing the loop into it would misreport the work.

```
  LM KILL CHAIN            where this loop actually is
  -------------            --------------------------
  Reconnaissance           ORIENT, MAP THE GAP, MEASURE COMPLEXITY,
                           ENUMERATE MAXIMALLY          <-- most of the budget
  Weaponization            RESEARCH + exploit development
  Delivery                 EXPERIMENT
  Exploitation             EXPERIMENT + OBSERVE
  Installation             only when the objective needs it; persistence is
                           not a goal on a time-boxed engagement
  Command and Control      the handler, which the harness treats as a surface
                           ("shell") rather than a phase
  Actions on Objectives    whatever the engagement's objective says, which is
                           flags in a lab and coverage on a client
```

**MITRE ATT&CK tactics fit the labels.** They are a flat set of goals rather than
a sequence, which is what an iterative loop produces. Mapping the existing labels
against them is where the holes appear:

```
  ATT&CK tactic           surfaces.toml label      status
  -------------           -------------------      ------
  Reconnaissance          scan                     have
  Discovery               enum                     have, but NOT separated
                                                   from Reconnaissance -- the
                                                   outside-in and inside-out
                                                   views score as one thing
  Resource Development    reversing                have (weaponization)
  Initial Access          injection, traversal,    have, as TECHNIQUES rather
                          ssrf, template, xxe,     than as a tactic, so
                          deserialize, upload,     "how did we get in" is not
                          auth, crypto, race       a queryable field
  Execution               shell                    have
  Persistence             persist                  have
  Privilege Escalation    privesc                  have
  Credential Access       brute, crack             have
  Lateral Movement        pivot                    have
  Collection              --                       MISSING. There is no label
                                                   for staging data, which is
                                                   what a client's impact
                                                   statement is built from.
  Command and Control     shell                    conflated with Execution
  Exfiltration            exfil                    have
  Defense Evasion         --                       DELIBERATELY ABSENT. Not
                                                   an oversight: an authorised
                                                   test should look like what
                                                   the client agreed to. The
                                                   related real gap is EGRESS
                                                   -- attributable
                                                   infrastructure, not hiding.
  Impact                  --                       DELIBERATELY ABSENT.
                                                   Destructive actions are
                                                   blocked by default.
```

Two of those are work: `Discovery` separate from `Reconnaissance`, and a
`collection` label. Two are standing decisions and must stay absent. One --
Initial Access as a tactic distinct from the technique that achieved it -- is a
schema question worth settling before the report is written, because "which
tactic reached this host" is exactly what a client reads first.

**The Unified Kill Chain** (Pols) is the closest published fit, because it is
explicitly iterative and models pivoting as a repeat of the whole chain rather
than one phase. If a frame is wanted in the report, that is the one to cite.

What a kill-chain mapping buys concretely:

```
  coverage language   "this surface was covered at these tactics and the
                      vulnerability is not there" -- the tier-2 deliverable
  a report axis       surface x tactic x whether a verdict was reached
  a gap check         a tactic with no label cannot be reported on, which is
                      how `collection` went missing without anyone noticing
```

## 5. The knowledge base

Small on purpose, and its design rule is the interesting part.

```
  +==================================================================+
  |  ROUTE BY THE QUESTION, NEVER BY THE SERVICE                     |
  +==================================================================+
  |  "This is SMB" is not a question.                                |
  |  "This returned STATUS_ACCESS_DENIED and I do not know whether   |
  |   that refutes my hypothesis" is.                                |
  |                                                                  |
  |  Read the ONE file that matches. Not several, and not a file     |
  |  because it sounds related to the target -- that is how you end  |
  |  up executing someone else's plan instead of your own.           |
  +==================================================================+

  reference/   FACTS ONLY. Semantics, meanings, implications.
               No ordering, no "next step", no technique chains.
                 errors.md      did the mechanism refuse me, or never hear
                                me? Three tables: transport (never arrived),
                                mechanism refused (a real negative), and
                                AMBIGUOUS (resolve before concluding -- HTTP
                                404 is absent or present-but-hidden, and you
                                compare size and timing against a known
                                absent path).
                 protocols.md   what a port is capable of, what a response
                                proves                        NEVER WRITTEN
                 artifacts.md   what a token/ticket/hash/cert contains and
                                implies                       NEVER WRITTEN
                 tooling.md     what a flag really does, and what its
                                absence changes                NEVER WRITTEN

  probes/      QUESTIONS, NOT ANSWERS. Each probe states what it would
               reduce uncertainty about, and what each outcome rules in
               or out.
                 falsify.md        a fill-in form: claim / because /
                                   privilege / falsify by / expect if TRUE /
                                   expect if FALSE. If the last two read the
                                   same, stop -- the test cannot discriminate
                                   and running it only produces the feeling
                                   of progress.
                 conclusiveness.md is this surface genuinely dead, or did I
                                   never reach it?
                 position.md       I have a position; what reduces
                                   uncertainty about what it can reach?
                                                              NEVER WRITTEN

  recipes/     MECHANICS ONLY, and the admission rule is strict: a recipe
               may exist only if the failure it prevents was MECHANICAL --
               a signature over the wrong canonical string, a credential
               cache in the wrong format, a shell without a TTY, an
               encoding that silently truncates. A failure of JUDGEMENT
               never becomes a recipe, because a recipe would substitute
               someone else's answer for the reasoning this system exists
               to exercise. One file was ever admitted:
               reverse-shell-handler.md.
               Promotion is automatic-by-proposal and never auto-applied:
               only an event whose classified failure reason was mechanical
               can propose one.

  recall.md    what PREVIOUS engagements proved about this technology.
               Precedent, not instruction: it says what was conclusive
               before, and you decide. A query over classified evidence,
               not a grep over past prose.
```

There are no attack playbooks anywhere in this system, by design. The stated
reason is worth keeping verbatim: *if you want one, what you actually want is to
understand the target better.*

Honest state of it, which has changed: of eight routes in the router, four
pointed at files that were never written, and `recipes/` held one file. All eight
are written now (`knowledge/`), loaded as the `redcat-knowledge` pi skill, and
`test/coverage.test.ts` asserts that every route the router names points at a
file that exists and that none of them carries an attack procedure.

`recipes/README.md` is still mostly the admission RULE and almost no recipes, and
that is the honest outcome of the rule rather than a gap: a recipe has to be
mechanical, cost turns while teaching nothing, be slower to derive than to read,
and decide nothing about what to attack. Almost nothing passes all four. A recipe
added because the directory looked empty is the first step back toward a
playbook.

## 6. What has to exist for each stage to be real

```
  stage                depends on                        redcat6
  -----                ----------                        -------
  ORIENT               worldmodel / journal / recall      BUILT, except recall
  MAP THE GAP          board.setGap, an OBJECT            BUILT
  MEASURE COMPLEXITY   a complexity reading in state      BUILT: map.complexity
                                                          WRITES the band, which
                                                          nothing did before, so
                                                          every budget scaled at
                                                          medium
  HYPOTHESIZE          the board and its transitions      BUILT, as a TOOL
  RESEARCH             web search and fetch               BUILT: kb_* offline,
                                                          web_fetch live, and
                                                          the knowledge skill
                                                          for what a thing MEANS
  EXPERIMENT           prose only                         BUILT
  OBSERVE              classify.reached                   BUILT
  UPDATE               the journal                        BUILT, and a board
                                                          transition writes one
  DECIDE               the repeat and budget brakes        BUILT, and live now
                                                          that a board exists
  enumerate maximally  the inventory gate                 BUILT, keyed on
                                                          SILENCE rather than a
                                                          count
  parallel work        sub-agents, background shell,       TWO of three: both
                       ctx.fork                            exist, ctx.fork does
                                                          not and cannot
  re-classify surface  prose only                         BUILT
```

Every stage of the loop now has its machinery, which was the point of the split
in Phase 6: four stages and two of the three enumeration rules referenced no
machinery at all and could land first, and the rest waited for the thing it
depended on. What is still missing is RECALL -- what one engagement teaches the
next -- and that is deliberate in one direction (a fresh run may not read another)
and simply unbuilt in the other.

What none of it has is a result it did not produce itself. The table says BUILT;
it does not say MEASURED.
