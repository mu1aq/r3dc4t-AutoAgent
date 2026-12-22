# The solving loop, the kill chain, and the knowledge base

The brakes decide what may happen. This document is the other half: how the agent
is supposed to WORK. It lives in prose, in `prompt/system.md`, which redcat6 does
not have yet -- see [checklist.md](checklist.md) Phase 3.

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
Phase 3): the parts that reference no machinery can land now.

## 3. Where this sits in a kill chain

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

## 4. The knowledge base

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

Honest state of it: of eight routes in the router, four pointed at files that
were never written, and `recipes/` held one file. So the DESIGN is the asset and
the CONTENT is mostly absent -- and what exists leans Windows, because that is
what the measured runs happened to be.

## 5. What has to exist for each stage to be real

```
  stage                depends on                        redcat6
  -----                ----------                        -------
  ORIENT               worldmodel / journal / recall      missing
  MAP THE GAP          prose only                         portable now
  MEASURE COMPLEXITY   a complexity reading in state      partial: pacing
                                                          reads the band,
                                                          nothing sets it
  HYPOTHESIZE          the board and its transitions      missing, Phase 2
  RESEARCH             web search and fetch               missing, pi has none
  EXPERIMENT           prose only                         portable now
  OBSERVE              classify.reached                   PORTED
  UPDATE               the journal                        missing
  DECIDE               the repeat and budget brakes        ported, inert
                                                          without a board
  enumerate maximally  prose only                         portable now
  parallel work        sub-agents, background shell,       missing, all three
                       ctx.fork
  re-classify surface  prose only                         portable now
```

Four stages and two of the three enumeration rules reference no machinery at all.
That is the part of the prompt that can land before the board does, and it is
also the part that produced the best evidence for the thesis.
