# The admission rule, which is strict

A recipe is a known sequence of steps. This directory exists so that the few
sequences worth having are written down once, and so that everything else is kept
out.

## A recipe is admitted only if ALL of these hold

```
  1  IT IS MECHANICAL, NOT A JUDGEMENT.
     Quoting, encoding, a dialect difference, a flag whose absence silently
     changes behaviour. The kind of thing that costs turns and teaches
     nothing.

  2  GETTING IT WRONG COSTS TURNS AND TEACHES NOTHING.
     If being wrong is informative, it is an experiment, and an experiment
     belongs on the board.

  3  IT CANNOT BE DERIVED FROM THE MECHANISM IN LESS TIME THAN READING IT.
     If the protocol document answers it faster, read the document.

  4  IT DOES NOT DECIDE WHAT TO ATTACK.
     The moment a sequence names a target type and what to do about it, it
     is a playbook, and a playbook gets followed instead of understood.
```

## What that admits

```
  payload mechanics        quoting through two layers of shell, base64 with
                           and without padding, a here-document that survives
                           a reverse shell, the difference between a PTY and
                           a raw socket for a command that reads stdin
  tool invariants          a flag whose omission changes the default
                           silently, an output format that parses, a timeout
                           that must be set or the tool hangs forever
  dialect translation      the same intent in PowerShell, cmd and POSIX
                           (this lives in src/intent.ts, as code, which is
                           better than prose because it emits facts)
```

## What it excludes, and why

```
  "how to root box X"      the published solution. Looking it up is forbidden
                           and the gate blocks it: the point is to derive the
                           path, not to read someone else's.

  "attacking service Y"    a playbook. Ask the knowledge base what is
                           POSSIBLE with what is installed, then decide for
                           yourself. A technique read and not understood is
                           the failure this whole system is built to avoid.

  "the standard enum       there is no such thing. A difficulty label tells
   sequence"               you how LONG the chain is, never WHERE the path
                           is, and the standard sequence is precisely what a
                           hard target walls off.

  anything with a target   the moment a recipe says "if it is Jenkins, do
  type in its name         this", it has replaced the reasoning it was
                           supposed to accelerate.
```

## Why this file is mostly empty

The previous generation had a `recipes/` directory with one file in it and four
knowledge-base routes pointing at files that did not exist. That is the honest
outcome of this rule, not a failure to fill it in: almost nothing passes all four
conditions. A recipe added because the directory looked empty is the first step
back toward a playbook.
