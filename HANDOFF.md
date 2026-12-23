# Handoff

Paste this as the first message of a new session. It is a temporary pointer; the
durable record is `docs/`.

Last updated 2026-12-23, at the commit that finished the checklist.

```
Pick up r3dc4t-AutoAgent (redcat6). The checklist is 195/200 and the five open
items each need something this machine lacks. THE NEXT THING IS NOT MORE CODE:
it is one manual engagement, which is build-order step 1 and the only thing that
turns any of this from "it exists" into "it works". Read in this order:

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
  WORKS, TESTED            Phases 0-16, 195 of 200 items, 212 tests with no
                           model, no network and no target.

                           The two brakes (decide.ts fails closed, pacing.ts
                           fails open). Scope with a third verdict, and a
                           tenancy scope beside it. The evidence axis across
                           three dialects. The model pin with a fallback. The
                           prompt, in two files. An offline knowledge base of
                           seven sources in a container. The run directory with
                           write containment and cross-engagement isolation. The
                           board with the gap as an object. The inventory gate,
                           keyed on silence. The asset map with identity that
                           survives renumbering, and the gap as a path over it.
                           The intent vocabulary. Coverage as a report axis. The
                           critic with a BLOCKING debate. The objective, the
                           report and the outer loop. The queries over the
                           session tree, including the clock the bar named and
                           nothing counted. Two sub-agents, a background shell
                           and web research. The provider contract, enforced. A
                           recording egress proxy that is also the evidence
                           substrate. Credentials with a lifetime, availability
                           impact, data handling and retention. And the checkers,
                           which caught two real platform leaks the ordinary
                           suite could not see.

  WORKS, MEASURED LIVE     a blocked command stopped before the packet left and
                           its reason reached the model verbatim; a knowledge
                           base lookup answered from local data with no network;
                           pi started with its cwd in the run directory and wrote
                           its own jiti cache into <rundir>/tmp; 36 tools
                           registered and the knowledge base loaded as a pi skill
                           through a symlinked .pi; both prompt files reached the
                           model, which quoted the appended one back; the critic
                           made its model call, returned PRESS, opened a debate
                           that blocked target work, and the solver closed it
                           with answer_critic; the proxy refused a destination at
                           dial time with a 403 and a reason, forwarded an
                           allowed one, and wrote both exchanges to
                           findings/exchanges/ verbatim.

  DEAD CODE                `state.frozen`, which two pacing stages read and
                           nothing writes. The critic PRESSES rather than
                           freezes; whether it should freeze at all is undecided.

  NEVER RUN                against a target. Not once. Everything above is a
                           mechanism that has never met a result it did not
                           produce itself.
```

## The nine things to know before touching anything

```
  1  SAFETY FAILS CLOSED, ACCOUNTING FAILS OPEN, and they are separate functions.
     Never move a rule between them.

  2  NO BRAKE MAY BLOCK THE ACTION IT ASKS FOR. That mistake has been made THREE
     times here and deadlocked a run each time: the hard stop blocked the board
     transition, MEMORY STALL blocked `cat >> journal.md`, and the debate would
     have blocked `answer_critic`. `verdicts.HARNESS_TOOLS` is the exemption.

  3  WHEN A RULE COULD BE A CLASS OR A LIST, IT IS A CLASS. Three lists have
     already been written here and replaced: TARGET_TOOLS named four tools, the
     cloud rule named twenty-five commands, and the foothold rules match the
     output of particular commands. `test/checkers.test.ts` counts the rest.

  4  AN ASSET IS NOT AN ADDRESS, AND A REACHABILITY FACT WITHOUT A VANTAGE IS NOT
     A FACT. The far side of a tunnel renumbers the same machine; a merge moves
     effort, coverage and the board with it; the same strong id CHANGING at one
     address splits the asset rather than updating it.

  5  THE DIALECT BELONGS TO THE CHANNEL, NOT THE ASSET. One Windows host answers
     PowerShell over WinRM, cmd through an SMB exec, and either through a web
     shell. Breadth for safety (scope reads every dialect), precision for
     measurement (a classify rule declares its dialects).

  6  EVERY BYTE A RUN WRITES IS INSIDE THE RUN DIRECTORY, and the check resolves
     `../`, symlinks and `~` first. The memory files live at the TOP of the run,
     not in the repository: `journal.md` is `<rundir>/journal.md`. A run may not
     read ANOTHER engagement's directory either, which is what a firm needs.

  7  THE CRITIC FAILS CLOSED, AND SO DOES ITS ABSENCE. Three failed calls mark the
     run `unreviewed`, which prints at the TOP of the report; the operator chooses
     whether it also halts. A critic that cannot be reached is not a critic that
     found nothing.

  8  THE LOOP CONDITION IS THE OBJECTIVE, NEVER A TURN COUNT. A context overflow,
     a failed model call and a usage limit end a SESSION and must not end the
     engagement -- and two of those must not spend a restart either.

  9  A COMMAND IS THE WRONG UNIT. The process names an INTENT and the channel
     resolves it, because busybox has no python and a container may have no shell.
     `src/intent.ts`: eight questions, 32 resolutions ordered by the quality of
     the evidence, each emitting a NORMALISED fact.
```

## Run it

```sh
cp engagement.example.toml engagement.toml    # authorization + scope; no record, no actions
npm install && npm test
docker compose -f kb/compose.yml run --rm update   # once, a few minutes
docker compose -f kb/compose.yml up -d
./bin/redcat
```

`./bin/redcat --help` lists redcat's own flags (`--check`, `--new-lab`, `--loop`)
and `--help-pi` gets pi's. The custom `--help` is intercepted because everything
else is passed through, so pi would answer it with ITS flags and redcat's would be
undiscoverable -- and pi's own help needs `--help-pi` rather than `-- --help`,
because pi reads `--` as "the rest is a MESSAGE" and would start a session whose
first prompt is the string `--help`.

`./bin/redcat --check` validates the engagement record and says what is wrong BY
FIELD, touching no target. It exits 1 when the record would block every tool
call. What it will not do is fill any of it in: `client`, `authorized_by`,
`window` and `scope.allow` are the artifact that makes a run authorised, and a
harness that writes them has authorised itself. `--new-lab <provider> <name>
<address>` scaffolds a LAB record only -- it refuses without `REDCAT_PROFILE=lab`,
refuses to overwrite, and writes a `client` line that says what the file is.

`bin/redcat` creates `var/runs/<engagement>/`, points TMPDIR into it, links `.pi`
back to the repository and starts pi with its **cwd inside the run** -- which is
what makes a relative write land in the run directory instead of the repository.
`./bin/redcat --loop` runs the engagement unattended until the objective, the
ceiling or a written blocker, and refuses without an `[objective]` block: a loop
with no objective runs to the ceiling and calls that a result.

By hand:

```sh
pi --agent-dir .pi/agent -a -e ./ext/redcat.ts -e ./ext/kb.ts --model redcat/pinned
```

`--agent-dir .pi/agent` is not optional: the pinned model ids are declared there.
`-a` trusts the project so `.pi/SYSTEM.md` and `.pi/APPEND_SYSTEM.md` load.
Without `--model redcat/pinned` the router is bypassed. By hand the cwd is the
repository, so set `REDCAT_RUNDIR` or accept that relative writes are blocked by
containment.

See `README.md` for the quick start, the tool list and the run directory layout.

## What the operator has decided

Not open questions. They outrank a tidier design, and they are in
`docs/goal.md`.

```
  the default is the REAL ENGAGEMENT; a lab profile turns things OFF
    (config/profiles/lab.toml, REDCAT_PROFILE=lab)
  pivoting is ordinary work, and the control is DISCLOSURE rather than refusal
  destructive actions are not performed, in a lab either
  OPSEC is a real requirement. It WAS absent and is now built: a declared way
    out, a never-list no allow list reaches, DNS at dial time, and a report that
    states the path so the client can check it against their own logs. The
    default is still `direct`, which is the honest posture and says so.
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
    session logs into the operator's home. src/bgshell.ts refuses to be silent
    about it rather than fixing it, because there is nothing to fix on that path
  do not bake knowledge base content into the image; it ships a fetcher
  do not add to prompt/system.md without checking the size: it is 137 bytes under
    its 20 KB cap, and the cap is an operator decision, not a guess. What is
    ANSWERABLE-FOR rather than how-to-think goes in prompt/operations.md, which
    has its own 8 KB cap
  do not put type annotations in bin/redcat -- node strips types by FILE
    EXTENSION, so the launcher is bin/redcat.ts and bin/redcat is a sh shim
  do not add a tool that reaches the network without checking it is gated:
    test/checkers.test.ts enforces that, and bg_start is the worked example
  do not open a pull request. `main` is a force-pushed MIRROR of the newest
    self-declaring redcat<N> branch, not a development branch -- push redcat6 and
    promote-main.yml moves it. A PR merge works and then the next push
    FORCE-OVERWRITES the merge commit, because the workflow pushes
    `$sha:refs/heads/main` with --force. Mixing the two means losing a merge
    commit every time, for no gain: the tree is identical either way.
```
