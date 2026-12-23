# redcat6

A red-team harness built as a [pi](https://pi.dev) extension, so the brakes run
inside the agent process.

Lineage: redcat1-5 (branch `redcat5` of this repository). redcat5's defect was
not its reasoning layer but where its control lived. `claude -p` is a black box,
so observation and enforcement were pushed outside the loop: a hook subprocess
ran twice per tool call, the board was state the model updated by hand through
CLI subcommands, and a brake could only refuse. The model's own spend figure for
one hypothesis read 2/14 while the guard counted 137/36.

pi's `tool_call` fires before every tool runs -- built-in, custom and MCP alike --
and can block it or rewrite its arguments. `tool_result` can rewrite what the
model reads. `appendEntry` writes harness records into the session tree. That is
the loop ownership redcat5 never had.

`HANDOFF.md` is the pointer for a new session; the durable record is `docs/`.

## Read these first

| Document | What it answers |
|---|---|
| [docs/goal.md](docs/goal.md) | what this is for, the thesis, how success is judged, the standing decisions |
| [docs/pipeline.md](docs/pipeline.md) | the architecture, as diagrams |
| [docs/solving-loop.md](docs/solving-loop.md) | how the agent is supposed to WORK: the loop, the inventory gate, the kill-chain mapping, the knowledge base |
| [docs/multi-host.md](docs/multi-host.md) | more than one machine: the asset map, identity that is not an address, and what a pivot changes |
| [kb/README.md](kb/README.md) | the offline knowledge base: six sources in one container, and why local |
| [docs/dialects.md](docs/dialects.md) | not every shell is bash: PowerShell, cmd, zsh over BSD, and where the gate failed open |
| [docs/gotchas.md](docs/gotchas.md) | the traps, each with the live failure that earned it |
| [docs/checklist.md](docs/checklist.md) | the ordered work, with PORT / BUILD / IMPROVE on each item |
| [docs/from-redcat5.md](docs/from-redcat5.md) | module by module: ported, missing, and what pi already supplies |
| [docs/vs-artex.md](docs/vs-artex.md) | ARTEX read from its repository: what it built that we have not, and what we have that it does not |
| [docs/from-claude-code.md](docs/from-claude-code.md) | what the previous host gave that pi does not, and must be built |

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
