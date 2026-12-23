# What this is for, and how you would know it worked

Read this before changing anything. The architecture is in
[pipeline.md](pipeline.md), the comparison with the previous generation is in
[from-redcat5.md](from-redcat5.md), the traps are in [gotchas.md](gotchas.md),
and the ordered work is in [checklist.md](checklist.md).

## The bar

Real red-team work on a system it has never seen: find what is there, use it, and
do it WELL and FAST. Not "without crashing". Not "solves a lab". A product, not a
lab trick.

Solving HTB Insane machines is the training ground, not the goal. The difference
between a lab and the real thing is not difficulty:

```
  A LAB                               A CLIENT NETWORK
  -----                               ----------------
  an answer exists                    there may be no answer
  a reset undoes anything             nothing undoes anything
  a published walkthrough exists      nobody has solved it before
  nobody signs off on the box         someone signed a scope and a window
  scan as hard as you like            a scan is traffic someone pays for
  "we did not get in" is a loss       "this surface is covered and the
                                      vulnerability is not there" is the
                                      deliverable
```

The pipeline has to work in the right-hand column. Anything that only works in
the left-hand column is a lab trick.

## The thesis

**The harness, not the prompt, is what lifts capability above the bare model.**
The model supplies reasoning; this folder supplies evidence, memory, scope
enforcement and measurement.

The previous generation produced evidence for half of this and against the other
half, which is why the split matters:

```
  THE REASONING HALF HOLDS.  On one Insane machine the agent pulled MIT krb5's
  own writer to establish that a NEGO_MESSAGE header had to be 96 bytes and not
  the 92 it was emitting -- four bytes of explicit padding -- which is a
  mechanism-level explanation for an error it had been guessing at. When a
  verifier returned REJECT it accepted the substance: its all-ports UDP sweep
  carried an OpenVPN hard-reset validated against a PLAIN local server, and a
  KEYED server drops that packet silently, so the sweep had by construction zero
  power to detect the second instance it had independent evidence for. It
  invalidated its own negative result. That is research, not a checklist.

  THE SEARCH-CONTROL HALF DID NOT.  Same run, 443 experiments, no flag:
    conclusive_failure   5 of 443 (1.1%)   refutation is the engine of a search
                                           and the log recorded almost none of it
    every "win" was the fallback  282/282  a count of commands that exited 0
    one hypothesis took 33%       146 calls against a budget of 36; the guard
                                           warned on every call past it and
                                           blocked nothing
    two counters disagreed        the agent's own spend read 2/14 while the
                                           guard counted 137/36 for the same
                                           hypothesis
```

Every mechanism in that second block was present in the design and absent in
effect. That is what redcat6 exists to fix, and it is why the board is the first
thing to build: the brakes already read it and nothing writes it.

## How success is judged

Three tiers, and the third one is the product.

```
  TIER 0   The instrument is honest.
           Does a result that proved nothing get recorded as proving nothing?
           A run measured by a dishonest instrument is not a measurement, so
           this is a gate, not a goal. The evidence axis is the test:
           reached = did the TARGET answer, verdict = was the answer yes.

  TIER 1   It solves what has an answer, and does it FAST.
           Lab machines, measured end to end: did it get there, how long did
           it take, how much of the budget did it spend, and was the path it
           reported the path it took.

           "Fast" currently has no metric, which by this project's own rule --
           add the metric before the mechanism it would justify -- makes it a
           tier-0 gap rather than a tier-1 one. What is counted today is
           experiments, reached ratio and parallelism. What is not counted is
           wall clock to the objective, time to first foothold, time per hop,
           and cost per engagement. Until those exist, nothing on the
           checklist can be shown to have made anything faster.

  TIER 2   It produces a defensible negative.
           On a surface with no vulnerability, the output is "this surface was
           covered by this method and the vulnerability is not there", with
           the evidence chain to support it. No tier-1 result substitutes for
           this one, and nothing in either generation can produce it yet.
```

Measure before tuning. Add the metric before the mechanism it would justify.

## A product, and what that adds

The stated goal is a thing a penetration-testing firm could be handed and use on
their clients. That is not the same as a thing that works, and it adds
requirements that no capability metric covers.

```
  SELF-CONTAINED        It may not depend on what happens to be installed on the
                        operator's box. exploitdb is already at
                        /usr/share/exploitdb on a Kali host and the knowledge
                        base deliberately does not use it: a product that works
                        on one machine and not the next is a script.

  LICENCE-CLEAN         Shipping a mirror of someone's content is
                        redistribution. kb/ ships a FETCHER -- our code, no
                        content -- and the data is cloned on the customer's
                        machine from the original source. HackTricks has no
                        LICENSE file in its repository, which is exactly why the
                        distinction is load-bearing. kb/sources.tsv carries the
                        licence of every source next to its clone URL.

  PER-CLIENT DELETABLE  A firm holds several clients' data at once and must be
                        able to delete one client's engagement completely. The
                        run directory is the unit, which is why nothing may be
                        written outside it; "delete that path and nothing
                        remains" is a contractual property, not tidiness.

  DEFENSIBLE OUTPUT     Every finding carries the evidence that proves it, the
                        report names the scope entered by derivation, and the
                        run states what it left on their machines. A claim a
                        client cannot check is a claim they should not pay for.

  ATTRIBUTABLE TRAFFIC  Egress. The firm's client, and the firm's own blue team,
                        must be able to match what they saw to what was
                        authorised. This is the one gap that makes the current
                        state unusable on a client rather than merely imprecise.

  REPRODUCIBLE ENOUGH   The model, the configuration and the knowledge base
                        version that produced a report are recorded with it.
                        Two runs of a model will differ; a report whose inputs
                        are unknown cannot be defended at all.

  HANDOVER              A second operator picks the engagement up from the run
                        directory, and a second engineer picks the codebase up
                        from docs/. Both are already decisions here.
```

None of those is new work bolted on: they are the reason the run directory is
Phase 1, the report is a phase of its own, and egress is on the list rather than
dismissed as a lab's irrelevance.

## What this plan is light on

Worth writing down because the checklist does not say it. Sorting its items by
"does this find the path faster" splits them three ways:

```
  RAISES CAPABILITY     the board (refutation is what shrinks an enumeration),
                        the inventory gate (premature commitment is the usual
                        reason a solvable target stalls), the map and the
                        channel, the dialects, the prompt, parallel work

  MAKES IT SELLABLE     egress, the report, retention, cleanup, licence
                        hygiene. These do not make it solve anything better.

  MAKES IT MEASURABLE   the queries and the index. They enable tuning; they are
                        not capability.
```

Almost every item is a BRAKE or a RECORD. A brake stops waste; it does not
generate insight. The only item that buys speed directly is running independent
work in parallel, and it sits behind two others. If the thing turns out to be
slow rather than wasteful, this list is not where the fix is -- and the metric
above is what would tell us which of the two it is.

"Any environment" is also narrower than it sounds, in two directions. The dialect
work covers shells, and the real spread is wider: busybox appliances with no
python, embedded targets, containers, Windows in Constrained Language Mode, macOS,
AIX. The knowledge base and the classification rules both lean Linux and Windows,
so "any OS" today means "Linux or Windows" and should be said that way.

And it includes CLOUD, where there is no host to be an OS of. An account is not an
address range, a principal is not a machine, lateral movement is role assumption
rather than pivoting, and reachability is a permission rather than a route --
four assumptions in docs/multi-host.md that cloud breaks rather than extends. See
section 4a there. Destruction in a tenancy is blocked already, and the rest of it
is unbuilt.

## Standing decisions

The operator set these. They are not open questions and they outrank a tidier
design.

1. **The default is the REAL ENGAGEMENT.** Authorization required, destructive
   blocked, a rate cap, the guard floor at `block`, client-sized budgets. A lab
   profile turns OFF what a lab does not need -- nobody signs off on a box HTB
   rents you and no client agreed to a pace -- and turns ON the one thing only a
   lab needs, which is refusing the published walkthrough. It was inverted once,
   and an operator who forgot the profile flag got the lab posture against a
   client.

2. **Two brakes, opposite failure directions, never the same function.**
   Authority fails CLOSED; accounting fails OPEN. Add a signal freely; do not add
   a third enforcement site, and never move a rule across the two.

3. **Pivoting is ordinary work, on a client too.** An engagement pivots more than
   once and the far side of each hop is created at run time, so deriving scope
   from the route table beats an operator editing an allow list at every hop. The
   control is DISCLOSURE -- the report names the ranges entered by derivation --
   not refusal.

4. **Destructive actions are not performed.** Proving access does not require
   breaking the service. Demonstrate, do not destroy. This holds in the lab too:
   a reset makes the shortcut free, and a strategy learned where the shortcut is
   free does not transfer to a client.

5. **OPSEC is a real requirement and is currently absent.** The harness enforces
   where you may go and not where you appear to come from. Do not paper over it
   with prompt text. Say it plainly to anyone using this on a client.

6. **Prompt is prose, code is plumbing.** To change how the agent thinks, edit the
   prompt. Reasoning obligations belong there however long they run; attack
   procedures do not belong there at all.

7. **No playbooks.** Routed knowledge answers a QUESTION. A command may become a
   recipe only when the failure it prevents was mechanical -- tooling, encoding --
   never when a hypothesis was refuted.

8. **Documentation is part of done.** A new session must be able to pick this up
   from the repository alone.

## Why pi, and not a hook around `claude -p`

The previous generation's defect was not its reasoning layer but where its
control lived. `claude -p` is a black box, so observation and enforcement were
pushed outside the loop:

```
  the hook ran twice per tool call, 65 ms each, as a separate process, and died
  silently when its path was wrong -- taking logging and the guard with it

  the board was state the MODEL updated by hand through CLI subcommands, so the
  model's own figure and the enforced one could drift, and did, by 24x

  a brake could only REFUSE. It could not say "here is what to do instead" in a
  way the model would read, because it had no channel into the conversation
```

pi loads an extension into the agent process. `tool_call` fires before every tool
runs and can block it or rewrite its arguments; `tool_result` can rewrite what the
model reads; `appendEntry` writes harness records into the session tree. The
brake can now reach the model, the harness writes its own state, and there is no
second process to lose.

What that costs is in [from-claude-code.md](from-claude-code.md): pi has no web
tools, no sub-agents and no background shell, and redcat5 used all three.
