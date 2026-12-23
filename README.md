# redcat6

A red-team harness built as a [pi](https://pi.dev) extension, so the brakes run
inside the agent process.

**Status: never run against a target.** All sixteen phases are built — 195 of the
checklist's 200 items, 212 tests, no model and no network in the suite. The five
that are open each need something this machine does not have: a target (two of
them), a pi feature that does not exist (one), a Windows attack host (one), and an
observation nobody has made (one). Each says so where it sits.

That changes the SHAPE of the remaining risk and not its size. What is unproven is
no longer "does the mechanism exist" but "does it fire correctly on something that
is not a test fixture" — and the only thing that answers that is one manual
engagement. See [docs/goal.md](docs/goal.md) for the honest reading.

---

## Quick start

```sh
# 1. authorization. WITHOUT THIS EVERY TOOL CALL IS BLOCKED, which is the case
#    the gate exists for: the record names who agreed, for whom, and until when.
cp engagement.example.toml engagement.toml
$EDITOR engagement.toml          # client, authorized_by, window.start/end, scope.allow
./bin/redcat --check             # and this says what is still wrong, by FIELD

# 2. the suite. No model, no network, no target: thresholds are calibrated here
#    rather than guessed.
npm install
npm test

# 3. the offline knowledge base. Once, a few minutes, ~90 MB fetched.
docker compose -f kb/compose.yml run --rm update
docker compose -f kb/compose.yml up -d

# 4. go
./bin/redcat
```

`./bin/redcat` creates `var/runs/<client>/`, points `TMPDIR` into it, links `.pi`
back to the repository, and starts pi with its **cwd inside the run**.

```sh
./bin/redcat --help                # redcat's own flags; --help-pi for pi's
./bin/redcat --check               # validate the record. Touches nothing
./bin/redcat                       # interactive
./bin/redcat --loop                # unattended, until the objective or a wall
REDCAT_PROFILE=lab ./bin/redcat    # a lab: no authorization record, no pace cap

# a LAB record, scaffolded. Refuses without the lab profile, refuses to
# overwrite, and the `client` line says what the file is -- generating an
# authorization record is, in any other context, forging one.
REDCAT_PROFILE=lab ./bin/redcat --new-lab htb Handler 10.129.1.5
./bin/redcat -- --continue         # anything after `--` goes to pi
```

### The five minutes after it starts

```
  ORIENT        it reads journal.md, worldmodel.md, hypotheses.md,
                recon/inventory.md and recon/map.md. On a fresh run they are
                empty and it says so.
  /eval         scores the run against the three tiers at any time
  /critic       runs the reviewer now, whatever the timer says
  /retention    what a prune would remove, and what no prune may touch
  /kb           what the knowledge base has indexed, and when
```

### When it stops

Look in the run directory. `report.md` is the deliverable, `journal.md` is what
happened, and `OPERATOR-QUESTION.md` means it is waiting for you — answer under
`## Answer` and delete `HALT`.

### Before you point it at a client

```
  engagement.toml     client, authorized_by, and a window that is OPEN NOW.
                      Past the window every target action is blocked, because
                      past the window it is not authorised testing.
  [objective]         what DONE means. `--loop` refuses without one: a loop with
                      no objective runs to the ceiling and calls that a result.
  [scope.cloud]       if a tenancy is in scope. The host allow list knows hosts
                      and CIDRs and cannot name an account.
  [egress]            if there is a redirector. The default is `direct`, which
                      is honest: your source address is in their logs.
  deploy/             containment, if a firm rather than one operator is running
                      it: a non-root worker, a read-only filesystem, no
                      capabilities, a per-task network.
```

---

## Read these first, in this order

| Document | The one question it answers |
|---|---|
| [docs/goal.md](docs/goal.md) | what this is for, what the goal FORBIDS, and where it actually stands |
| [docs/pipeline.md](docs/pipeline.md) | how it works today, as diagrams |
| [docs/solving-loop.md](docs/solving-loop.md) | how the agent is meant to THINK: the loop, the inventory gate, the knowledge base |
| [docs/generalise.md](docs/generalise.md) | what "any target" requires: the asset, the channel, the dialect, the tenancy |
| [docs/elsewhere.md](docs/elsewhere.md) | what exists elsewhere that this does not: redcat5, Claude Code, ARTEX |
| [docs/gotchas.md](docs/gotchas.md) | the traps, each with the live failure that earned it. Read before editing `src/` |
| [docs/checklist.md](docs/checklist.md) | the work, in BUILD order, which is not the phase order |
| [kb/README.md](kb/README.md) | the offline knowledge base: eight sources in one container, and why local |
| [deploy/README.md](deploy/README.md) | containment: the gap between "runs on my Kali box" and "a firm can run it" |

`HANDOFF.md` is the pointer for a new session; the durable record is `docs/`.

---

## What the agent can do

Thirty-odd tools. pi supplies `read`, `bash`, `edit` and `write`; the rest are
this harness, and none of them can be mistyped the way a CLI subcommand could.

| Tool | What it is for |
|---|---|
| `hypothesis` | move the board: open, focus, confirm, refute, park, supersede |
| `gap` | where you stand, the objective, the hops — and a VERIFIED hop |
| `inventory` | what an asset can DO, and what you have NOT looked at |
| `map` | identity, reachability, trust edges, the gap as a path, derived scope |
| `rc_sessions` `rc_exec` `rc_intent` `rc_vantage` | channels: penelope's sessions, an exec that carries a vantage, eight questions asked by question, and the pivot |
| `verify` `distill` | the two sub-agents: one BLOCKS a claim it cannot confirm, one compresses a wall of text |
| `bg_start` `bg_poll` `bg_kill` | a handler must be listening before the payload fires |
| `web_fetch` | the research fetch pi does not ship |
| `kb_search` `kb_doc` `kb_facets` `kb_binary` `kb_poc` `kb_exploit` `kb_payload` `kb_driver` | the offline knowledge base, which leaves this host not at all |
| `credential` `credentials` | what we hold, what it authenticates to, and WHEN IT EXPIRES |
| `impact` | every service that stopped answering, recovered or not |
| `finding` `flag` | evidence-backed, or refused |
| `objective` `report` `blocker` | where it stands, the deliverable, and the honest stop |
| `answer_critic` | close an open debate by answering it |
| `egress` | the recording proxy: the way out AND the evidence substrate |
| `ask_operator` | SUSPEND the run and ask a person |

Plus the `redcat-knowledge` skill, routed by the QUESTION: what an error means,
what a protocol permits, what an artifact proves, whether the tool failed or the
technique did, how to design a test that could kill a hypothesis, whether a result
is conclusive, and where you actually are.

---

## The run directory

Everything the run writes is here, and nothing outside it is written. That is
enforced in `decide()` and asserted by a test, because it is a contractual
property rather than tidiness: an operator tars one path to hand over, and
deleting that path leaves nothing behind.

```
  var/runs/<engagement>/        ENGAGEMENT-scoped, never per target
      journal.md                append-only: what you tried, saw, ruled out, next
      worldmodel.md             verified facts, negatives WITH DEPTH
      hypotheses.md             the board's projection — GENERATED
      report.md                 the deliverable
      logs/state.json           the board, the budget, every counter
      sessions/                 pi's own JSONL. The queries read it
      recon/                    COLLECTED AND ORGANISED, never raw output
          map.json  map.md      assets, addresses per vantage, trust edges
          inventory.md          what each asset can do, and what is unexplored
          coverage.md           surface x tactic x did-it-answer
          assets/<id>/          per-asset inventory rows, with evidence ids
      findings/                 evidence-backed; no event id, not a finding
          exchanges/            what the proxy captured, verbatim
      loot/                     pulled OFF the target, and credentials.json
      tmp/                      TMPDIR for every tool, and background job logs
      channels/                 penelope's HOME, so session logs are run data
```

---

## What is here

| File | What it decides |
|---|---|
| `src/decide.ts` | authority, fails CLOSED: halt, authorization, containment, secrets, destructive, exfil, scope, tenancy, debate |
| `src/pacing.ts` | accounting, fails OPEN: ceiling, per-hypothesis budget, repeats, rate, spend, the inventory gate, serial work, journal stall |
| `src/verdicts.ts` | the three verdicts, the actions no brake may block, which tools are local |
| `src/scope.ts` | what a command is actually touching: hosts from command grammar, plus `unverifiable` |
| `src/describing.ts` | text that describes a host is not a command that reaches one |
| `src/classify.ts` | the evidence axis: did the target ANSWER, was the answer yes, and is this an attack or an observation |
| `src/rundir.ts` | one directory per run, and the resolved-path test that keeps every write inside it |
| `src/board.ts` | the board, the gap as an object, and verified movement |
| `src/inventory.ts` | what each asset can DO, what is UNEXPLORED, and whether enumeration has saturated |
| `src/asset.ts` | identity that survives renumbering: strong, corroborating and DISQUALIFYING |
| `src/map.ts` | the graph: assets, addresses per vantage, reachability and trust edges, and the gap as a path |
| `src/vantage.ts` | `ip route get`: which interface reaches a target, and what address it sees us as |
| `src/dialect.ts` | which shell answered, and which rules may fire there |
| `src/intent.ts` | eight QUESTIONS, resolved per channel, answered as normalised facts |
| `src/channel.ts` | a client for penelope's socket. Not a session manager |
| `src/coverage.ts` | surface x tactic x did-it-answer, and which host was never reached |
| `src/queries.ts` | the reader over the session tree: coverage, the clock, the stuck signals, `eval` |
| `src/critic.ts` | the review, and the debate `decide()` enforces. Fails CLOSED |
| `src/objective.ts` | what DONE means: flags, access, coverage, report — access PROVEN, not grepped |
| `src/report.ts` | the deliverable. No evidence id, not a finding |
| `src/loop.ts` | the outer loop's decisions: what stops an engagement, and what only ends a session |
| `src/subagent.ts` | exactly TWO sub-agents and the runner they share: the verifier BLOCKS, the distiller compresses |
| `src/web.ts` | the research fetch pi does not ship. Policy lives elsewhere; this fetches and converts |
| `src/bgshell.ts` | spawn, poll, kill: a handler must be listening before the payload fires |
| `src/kb.ts` | the knowledge base as the HARNESS uses it, so a capability lookup is a fact about an asset |
| `src/cloud.ts` | scope that can name an ACCOUNT, the principal as an asset, permission as reachability, and what a query bills |
| `src/provider.ts` | the lab contract, ENFORCED. Four questions, two actions, and nothing else reachable |
| `src/providers/htb.ts` | one provider that satisfies it, and the only file that may know its own name |
| `src/credentials.ts` | a credential is an object with a LIFETIME, and a lockout counts per PRINCIPAL |
| `src/impact.ts` | what we broke, noticed now. Omitting an outage is worse than causing one |
| `src/privacy.ts` | whose data we touched: categories, never contents. Demonstrate, do not HOARD |
| `src/egress.ts` | the declared way out, deny before allow, and a never-list no allow list reaches |
| `src/proxy.ts` | the recording proxy: the egress decision and the evidence are one process |
| `src/retention.ts` | the run directory is the unit, and nothing a finding references is removed |
| `src/engagement.ts` | is the record coherent, and what happens if it is not. Checks; never fills in |
| `src/route.ts` | which model answers: the pin, and the fallback a failed request goes to |
| `ext/redcat.ts` | the wiring: one `tool_call` handler, one `tool_result` handler |
| `ext/board.ts` | the board, the gap, the inventory and the map as TOOLS, exempt from every brake by name |
| `ext/channel.ts` | `rc_sessions`, `rc_exec`, `rc_intent`, `rc_vantage` |
| `ext/critic.ts` | the critic in-process, on the same pinned model, with its cost recorded |
| `ext/deliver.ts` | `finding`, `flag`, `objective`, `report`, `blocker`, `/eval`, `/retention` |
| `ext/agents.ts` | `web_fetch`, `distill`, `verify`, and the background shell triple |
| `ext/care.ts` | `credential`, `credentials`, `impact`, and the three observers on every result |
| `ext/egress.ts` | `egress`, and `ask_operator` — the one thing a brake could not do |
| `ext/kb.ts` | the knowledge base as seven tools over loopback |
| `config/defaults.toml` | every knob, with a comment. The default is the REAL ENGAGEMENT |
| `config/surfaces.toml` | surface labels (closed whitelist), the outcome rules with the DIALECTS each applies to, and the tactic table |
| `config/profiles/lab.toml` | what a LAB turns OFF, and the one thing only a lab turns on |
| `config/toolchain.toml` | what the engagement wants on PATH and what each absence COSTS |
| `prompt/system.md` | how the agent THINKS. Replaces pi's own preamble |
| `prompt/operations.md` | what the engagement is ANSWERABLE FOR. Appended, with its own limit |
| `knowledge/` | the reference, routed by the QUESTION. Loaded as a pi skill |
| `deploy/` | containment: a non-root worker, a read-only filesystem, no capabilities, a per-task network |
| `bin/redcat.ts` | the launcher AND the outer loop. `bin/redcat` is a shell shim |

### Two things worth knowing before you edit any of it

**Two brakes, opposite failure directions, and they never share a function.** A
bug in scope handling must not let a packet out, so authority fails CLOSED. A bug
in grind detection must not stop a hunt, so pacing fails OPEN. They were one
function once, and that function carried both policies in one `try` block —
which is how a per-hypothesis budget came to warn on 110 consecutive calls and
stop nothing.

**No brake may block the action it is asking for.** Every block here is cleared by
doing the thing it demands, and `verdicts.clearsABrake` exempts reads, memory
writes, board transitions and every harness tool from every block. That mistake
has been made three times in this lineage and deadlocked a run each time.

---

## How it runs

`bin/redcat` exists for one reason that is not convenience: pi reads
`.pi/SYSTEM.md` from its cwd EXACTLY (`resource-loader.js:968`, no walk up), and
the agent's cwd has to be the run directory — or every relative path it writes
lands somewhere else, including `journal.md`, which is the one action the memory
brake asks for. So the run directory gets a RELATIVE symlink back to the
repository's `.pi`, which also keeps `.pi/agent` — the model pin, the packages and
`auth.json` — in the repository where a run cannot write it.

With `--loop` it keeps relaunching until the objective is met, the ceiling is
reached, the board is exhausted, the critic could not be reached, or the agent
writes a blocker. An ENGAGEMENT is longer than any session: a context window ends
mid-engagement, a model call fails, a tunnel drops, and the run carries on from
disk. Every iteration begins with ORIENT, and a restart is counted and its reason
printed — an outer loop that silently relaunches hides the thing most worth
seeing.

By hand still works:

```sh
pi --agent-dir .pi/agent -a -e ./ext/redcat.ts -e ./ext/kb.ts --model redcat/pinned
```

`--agent-dir .pi/agent` is not optional. The pinned model ids are DECLARED there,
and without the declaration pi fuzzy-matches `claude-opus-5` against what the
provider discovered from the installed Claude Code CLI — a list that holds
`claude-opus-5-5` — so the run answers on a generation nobody chose and says
nothing about it. `--model redcat/pinned` selects the router: the primary answers,
and an automatic retry after a failure goes to the fallback, because retrying a
model that is refusing or overloaded is the one thing that cannot help. By hand
the cwd is the repository, so set `REDCAT_RUNDIR` or accept that relative writes
are blocked by containment.

---

## What is NOT built

```
  RECALL          what one engagement teaches the next. Nothing reads a previous
                  run — deliberately, since a fresh run may not, but there is no
                  mechanism for the case where it SHOULD.

  FREEZING        `state.frozen` is read by two pacing stages and written by
                  nothing. The critic PRESSES rather than freezes, and whether it
                  should freeze at all is undecided.

  PARALLEL        pi's `ctx.fork` REPLACES the session rather than running one
  HYPOTHESES      beside it, so this is not available. Parallel tool calls and a
                  background job are, and both are measured.

  WINDOWS PATHS   both path checks only ever compare ATTACK-HOST paths, and the
                  attack host is declared Linux in `dialect.ATTACK_HOST`. This
                  becomes real the day the harness runs from Windows.

  A MEASURED RUN  the gate on all of it, and the only item here that cannot be
                  closed by writing code.
```

`npm test` runs every decision with no model, no network and no target — which is
why it proves the logic and proves nothing about the target.
