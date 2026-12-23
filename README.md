# redcat6

A red-team harness built as a [pi](https://pi.dev) extension, so the brakes run
inside the agent process.

**Status: never run against a target.** The gate, the evidence axis, the model
pin, the prompt and an offline knowledge base work and are tested. The board, the
map, the critic, the objective and the report do not exist. See
[docs/goal.md](docs/goal.md) for the honest reading.

`HANDOFF.md` is the pointer for a new session; the durable record is `docs/`.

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
| [kb/README.md](kb/README.md) | the offline knowledge base: seven sources in one container, and why local |

## What is here

| File | What it decides |
|---|---|
| `src/decide.ts` | authority, fails CLOSED: halt, authorization, control files, secrets, destructive, exfil, scope |
| `src/pacing.ts` | accounting, fails OPEN: ceiling, per-hypothesis budget, repeats, rate, serial work, journal stall |
| `src/scope.ts` | what a command is actually touching: hosts from command grammar, plus `unverifiable` |
| `src/classify.ts` | the evidence axis: did the target ANSWER, and was the answer yes |
| `src/describing.ts` | text that describes a host is not a command that reaches one |
| `src/verdicts.ts` | the three verdicts, the actions no brake may block, which tools are local |
| `config/surfaces.toml` | surface labels (closed whitelist) and the outcome rules, first match wins |
| `config/defaults.toml` | every knob, with a comment. The default is the REAL ENGAGEMENT |
| `src/route.ts` | which model answers: the pin, and the fallback a failed request goes to |
| `ext/redcat.ts` | the wiring: one `tool_call` handler, one `tool_result` handler |

Two brakes, opposite failure directions, and they never share a function: a bug
in scope handling must not let a packet out, and a bug in grind detection must
not stop a hunt.

One change of substance from redcat5. Its `TARGET_TOOLS` was an allow list of
four tool names, so any other tool -- every MCP tool -- skipped the scope, exfil
and destructive checks. Here the test is inverted: `LOCAL_TOOLS` names what
cannot reach the network, and everything else is checked, including a tool added
next week.

## Run it

```sh
cp engagement.example.toml engagement.toml   # authorization + scope; no record, no actions
npm install
npm test
pi --agent-dir .pi/agent -e ./ext/redcat.ts --model redcat/pinned
```

`--agent-dir .pi/agent` is not optional. The pinned model ids are DECLARED there,
and without the declaration pi fuzzy-matches `claude-opus-5` against what the
provider discovered from the installed Claude Code CLI -- a list that holds
`claude-opus-5-5` -- so the run answers on a generation nobody chose and says
nothing about it. `--model redcat/pinned` selects the router: the primary answers,
and an automatic retry after a failure goes to the fallback, because retrying a
model that is refusing or overloaded is the one thing that cannot help.

`npm test` runs the decision and classification logic with no model, no network
and no target, so thresholds are calibrated rather than guessed.

## Not ported yet

The hypothesis board itself, the critic, the report, objective and recall. The
board is next: `current_hypothesis` is read by the brakes and nothing writes it,
so the per-hypothesis budget is inert until a transition exists.
