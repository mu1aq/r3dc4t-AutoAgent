# Handoff

Paste this as the first message of a new session. It is a temporary pointer; the
durable record is `docs/`.

Last updated 2026-12-23, at the commit that added it.

```
Pick up r3dc4t-AutoAgent (redcat6). Read in this order:

  docs/goal.md            the bar, what the goal FORBIDS, and where it stands
  docs/checklist.md       "The build order" at the top -- NOT the phase order
  docs/gotchas.md         read before editing src/, config/ or ext/
  docs/pipeline.md        the architecture, as diagrams
  docs/solving-loop.md    how the agent is meant to think
  docs/generalise.md      what "any target" requires
  docs/elsewhere.md       redcat5, Claude Code and ARTEX: what is missing here

Then say what you would do first and why, before changing anything.
```

## Where it stands

```
  WORKS, TESTED            the two brakes (decide.ts fails closed, pacing.ts fails
                           open), scope with a third verdict, the evidence axis,
                           the model pin with a fallback, the system prompt, and
                           an offline knowledge base of seven sources in a
                           container. 77 tests, no model, no network, no target.

  WORKS, MEASURED LIVE     a blocked command stopped before the packet left and
                           its reason reached the model verbatim; a knowledge base
                           lookup answered from local data with no network; the
                           prompt loaded and the model answered as the operator it
                           describes.

  DEAD CODE                the per-hypothesis budget, the hard stop, the escape
                           warning, the untestable park and the serial-work nudge.
                           All of them read a board that nothing writes.

  NEVER RUN                against a target. Not once.
```

## The four things to know before touching anything

```
  1  SAFETY FAILS CLOSED, ACCOUNTING FAILS OPEN, and they are separate functions.
     Never move a rule between them.

  2  NO BRAKE MAY BLOCK THE ACTION IT ASKS FOR. That mistake has been made twice
     and deadlocked a run both times.

  3  WHEN A RULE COULD BE A CLASS OR A LIST, IT IS A CLASS. Three lists have
     already been written here and replaced: TARGET_TOOLS named four tools,
     the cloud rule named twenty-five commands, and the foothold rules match the
     output of particular commands.

  4  A COMMAND IS THE WRONG UNIT. The process names an INTENT and the channel
     resolves it, because busybox has no python and a container may have no shell.
```

## Run it

```sh
cp engagement.example.toml engagement.toml    # authorization + scope; no record, no actions
npm install && npm test
docker compose -f kb/compose.yml run --rm update   # once, a few minutes
docker compose -f kb/compose.yml up -d
pi --agent-dir .pi/agent -a -e ./ext/redcat.ts -e ./ext/kb.ts --model redcat/pinned
```

`--agent-dir .pi/agent` is not optional: the pinned model ids are declared there.
`-a` trusts the project so `.pi/SYSTEM.md` loads. Without `--model redcat/pinned`
the router is bypassed.

## What the operator has decided

Not open questions. They outrank a tidier design, and they are in
`docs/goal.md`.

```
  the default is the REAL ENGAGEMENT; a lab profile turns things OFF
  pivoting is ordinary work, and the control is DISCLOSURE rather than refusal
  destructive actions are not performed, in a lab either
  OPSEC is a real requirement and is currently absent -- say so plainly
  prompt is prose, code is plumbing
  no playbooks
  generalisation beats the target in front of you
  documentation is part of done
```

## Do not

```
  do not run npm test's subject matter against a target without an engagement
  do not disable a safety gate because it false-positived -- fix the side that
    distinguishes DESCRIBING from DOING, which is src/describing.ts
  do not rebuild what pi supplies: 1,233 lines of the previous generation
  do not sudo penelope -- it reads SUDO_USER before HOME and writes a client's
    session logs into the operator's home
  do not bake knowledge base content into the image; it ships a fetcher
```
