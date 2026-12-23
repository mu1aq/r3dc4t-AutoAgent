---
name: redcat-knowledge
description: Route a QUESTION to the reference that answers it — what an error means, what a protocol permits, what an artifact proves, whether a tool failed or a technique did, how to design a test that could kill a hypothesis, whether a result is conclusive, and where you actually are. Use it when a result is ambiguous, when a hypothesis has no falsifying test, when a failure might be tooling rather than the target, or before concluding that a surface is dead. Not a playbook and not a list of steps.
---

# Routed by the QUESTION, never by the service

The service in front of you does not determine what you need to know. The
question does. Four runs' worth of evidence says the same thing: a reference
organised by service becomes a playbook, a playbook gets followed, and a technique
followed without being understood is the failure this whole system is built to
avoid.

So: find your question below, read that file, and nothing else.

```
  "what does this error actually mean, and whose error is it?"
      reference/errors.md      transport | mechanism-refused | AMBIGUOUS

  "is what I am about to try even legal in this protocol?"
      reference/protocols.md   what the specification PERMITS, as opposed to
                               what an implementation happens to do

  "I have a file / a hash / a token / a certificate. What does it prove?"
      reference/artifacts.md   what an artifact establishes, and what it only
                               suggests

  "did my TOOL fail, or did the TECHNIQUE fail?"
      reference/tooling.md     the distinction that decides whether to fix the
                               command or abandon the idea

  "what single test would kill this hypothesis?"
      probes/falsify.md        designing the discriminating experiment

  "did the mechanism actually answer me?"
      probes/conclusiveness.md the evidence axis, in prose

  "where am I, really?"
      probes/position.md       the vantage, the identity, the privilege and
                               the blast radius of the thing you are holding

  "may I just follow a known sequence here?"
      recipes/README.md        the admission rule, which is strict

  "what is POSSIBLE with what is installed here?"
      kb_binary                GTFOBins for a unix binary, LOLBAS for a signed
                               Windows one. A fact table, not a technique.

  "does a public exploit or proof of concept exist for this version?"
      kb_exploit / kb_poc      Exploit-DB by CVE or platform, and the PoC index.
                               A repository is NOT evidence: read it for the
                               mechanism and cite the fix commit.

  "what does this error string mean to somebody who has seen it?"
      reference/errors.md      FIRST -- it answers whose error it is, which the
      then kb_search           wiki does not, and that is the question that
                               decides the next move.

  "the mechanics of quoting, encoding or a payload template"
      kb_payload               placeholders left in. Mechanics, never a plan.

  "what is this class of bug called, and what must a payload contain?"
      kb_search source=payloads   PayloadsAllTheThings, 67 vulnerability
                               classes. PLAYBOOK-SHAPED, like HackTricks: the
                               classes are a vocabulary and the pages are
                               strings to paste. Read it for why the payload has
                               the shape it has; a technique you cannot explain
                               is one you cannot debug when it fails.

  "what can I even filter on?"
      kb_facets                the vocabulary each filter takes, with counts.
                               Ask before guessing: a filter that misses returns
                               an empty answer that reads exactly like "nothing
                               is known about that".
```

Those two sets overlap on purpose and the order matters. `reference/errors.md`
tells you whether a result is transport, a refusal or ambiguous -- a question
about YOUR result. `kb_search` tells you what other people know about the thing --
a question about the WORLD. Asking the second before the first is how an
ambiguous result gets recorded as a verdict and then researched as if it were
one.

Every kb answer carries the date its index was built. PoC-in-GitHub is committed
to daily, so "no PoC exists" and "no PoC existed when this was indexed" are
different answers, and a finding that cites one cites a SNAPSHOT.

## What this is not

It is not a source of technique. For technique there are the `kb_*` tools: an
offline HackTricks, PayloadsAllTheThings, GTFOBins, LOLBAS, LOLDrivers,
Exploit-DB and the PoC index.
Those answer "what is possible with this"; the files here answer "what does what
I am looking at MEAN".

Read one of these when a result is ambiguous, when a hypothesis has no falsifying
test, or before you conclude a surface is dead. Reading all of them is a way of
not making a decision.
