# CLAUDE.md — working ON r3dc4t-AutoAgent (redcat5)

Short orientation for editing this codebase. **What this project is for and
how you would know it worked is `docs/goal.md`** (checkable form:
`config/goal.toml`, scored by `redcat eval`). The full architecture, data
model and invariants are in `docs/developers.md`; conventions and tests in
`docs/contribute.md`; what does not work yet in `docs/known_gaps.md`; open
design questions (Pro Labs, setup customisation) in `docs/roadmap.md`.
Operator docs start at `README.md`.

## What it is

A harness around Claude Code headless (`claude -p`) that runs one authorized
engagement autonomously. The bar it is aiming at is solving HTB Insane machines,
and the thesis is that the harness — not the prompt — is what lifts capability
above the bare model; `docs/goal.md` says how that is judged. The model supplies reasoning; this folder supplies
evidence, memory, scope enforcement and measurement. Lineage: redcat1-4; redcat5
keeps their proven engine and replaces the data and config layers.

## The three load-bearing ideas

1. **The log is the product.** `logs/events.jsonl` is append-only truth, `blobs/`
   is content-addressed output, `logs/index.db` is a derived sqlite view you may
   delete (`redcat reindex`). Results are classified at write time, so every
   consumer reads a field instead of re-deriving meaning with its own regex. The
   predecessor had eight log streams, five different grep pipelines over them, and
   derived metrics that reported `confirmed_hypotheses: 0` on a solved run.
2. **Two brakes, opposite failure directions.** All signals write
   `logs/state.json`. `redcat/decide.py` is authority and fails CLOSED (halt,
   authorization, destructive, scope); `redcat/pacing.py` is accounting and fails
   OPEN (ceiling, hypothesis budget, repeats, rate, memory stall). They were one
   function and that function carried two contradictory policies — which is how the
   per-hypothesis budget came to warn on 110 consecutive calls and stop nothing. Add
   a *signal* freely; do not add a third enforcement site, and never move a rule
   across the two.
3. **The folder determines behaviour.** Root is discovered (`redcat/paths.py`),
   generated hook paths are relative, and runs are hermetic. Never write an
   absolute path into generated state — that is how the predecessor's hook died
   silently, taking logging and the guard with it.

## Conventions

- **Config is the schema, and the default is the REAL ENGAGEMENT.** Every knob
  lives in `config/defaults.toml` with a comment, read from the frozen
  `config.json`, never from the environment. Those defaults are the strict
  posture: authorization required, destructive blocked, a rate cap, the guard
  floor at `block`, client-sized budgets and retention. A **lab profile turns OFF**
  what a lab does not need — nobody signs off on a box HTB rents you and no client
  agreed to a pace — and turns ON the one thing only a lab needs, which is
  refusing the published walkthrough. It used to be inverted, and an operator who
  forgot `--profile` got the lab posture against a client.
- **Model settings change only on purpose.** `[model]` in `defaults.toml` and the
  `model:` lines in `.claude/agents/*.md` are asserted by the selftest, which also
  asserts that the orchestrator, the critic and every opus sub-agent are the SAME
  generation — a split is what the pin exists to prevent. Do not tune them while
  changing anything else; change them in a commit that does nothing but that.
- **Prompt is prose, code is plumbing.** To change how the agent thinks, edit
  `prompt/system.md`. The selftest enforces two things: it stays under 20 KB, and it
  carries no attack procedure. Those are the only limits. An earlier ~12 KB rule here
  was tighter than the test and cost the prompt its strategic reasoning — ranking by
  expected value, enumerating maximally before committing, running independent work
  in parallel, re-classifying a surface after a thin result. Reasoning obligations
  belong in the prompt however long they run; only procedures are banned.
- **No playbooks.** `.claude/skills/redcat/` routes by *question*. A command may
  enter `recipes/` only when the failure it prevents was classified mechanical
  (tooling/encoding), never when a hypothesis was refuted.
- **Safety fails closed, accounting fails open.** A bug in scope handling must not
  let a packet out; a bug in grind-detection must not stop a hunt.
- **Tests before behaviour.** `eval/replay/` runs the decision and classification
  logic with no model, no network and no target, so thresholds can be calibrated
  instead of guessed. Run `eval/selftest.sh` before touching `config/`, `prompt/`,
  `core/` or `redcat/`.

## Where things are

| Change | Edit |
|---|---|
| how the agent reasons | `prompt/system.md` |
| the hypothesis board | `redcat/hypothesis.py` (records + projection), `redcat/board.py` (the command) |
| what the critic asks | `prompt/roles/critic.md` |
| what gets blocked for safety | `redcat/decide.py` (+ a case in `eval/replay/test_decide.py`) |
| what gets braked for pace | `redcat/pacing.py` (+ a case in `eval/replay/test_pacing.py`) |
| what counts as conclusive | `config/surfaces.toml` `[[classify]]` (+ `eval/replay/test_evidence_axis.py`) |
| surface labels | `config/surfaces.toml` `[match]` (closed whitelist) |
| a knob | `config/defaults.toml` only |
| a new lab/platform | `providers/<name>.py`, five functions |
| what the critic asks / when it opens a debate | `prompt/roles/critic.md`, `redcat/critic.py` |
| the live board | `redcat/tui.py` (curses, stdlib only — no new dependency) |
| what `redcat attach` prints | `redcat/stream.py` (which events are worth a line) and `redcat/transcript.py` (how a stream-json record reads) |
| what gets promoted to a recipe | `redcat/learn.py` `MECHANICAL` |
| what "done" means | `redcat/objective.py` |
| a dependency | `config/toolchain.toml`, with a `loses:` note if optional |

## Standing decisions

The operator set these; they are not open questions and they outrank a tidier
design.

- **The bar is a product, not a lab trick.** It must do real red-team work on a
  system it has never seen — find and use what is there — and do it WELL and
  FAST, not merely without crashing. `docs/roadmap.md` §6 holds the measured
  reading of how far that is true, with the numbers.
- **Measure before tuning.** A run measured by a dishonest instrument is not a
  measurement. The evidence axis (`classify.reached`), the board counts and
  `parallelism` exist so a change can be judged; add the metric before the
  mechanism it would justify.
- **Pivoting is ordinary work, on a client too.** `scope.follow_pivot` is on
  everywhere. An engagement pivots more than once and the far side of each hop is
  created at run time, so deriving scope from the kernel beats an operator
  editing the allow list at every hop. The control is DISCLOSURE — the report
  names the ranges entered by derivation — not refusal.
- **OPSEC is a real requirement and is currently absent.** Destructive actions
  are blocked by default; how a packet LEAVES is not modelled at all, and on a
  real engagement that work goes through a redirector. Do not paper over it with
  prompt text: see the egress entry in `docs/known_gaps.md`, and say plainly that
  the harness enforces where you may go and not where you appear to come from.
- **Documentation is part of done.** A new session must be able to pick this up
  from the repo alone. `prompt.txt` is the current handoff; the durable record is
  these docs.

## Gotchas

- `hypotheses.md` is a PROJECTION. The board lives in `state["hypotheses"]` and
  moves only through `redcat hypothesis`; writing the file directly changes nothing
  and is overwritten. It was the other way round, and the model's own spend figure
  drifted 24x from the enforced one while a rename restarted the budget.
- A new knob is read from a FROZEN config, so a resumed run predates it. Use
  `cfg[section].get(key, default)` for anything added after a run can exist, or the
  brake that must fail open dies on a KeyError instead.
- `redcat/state.py` defaults must be deep-copied; a shallow copy let the first
  write poison the module constant and every later reset.
- Outcome rules are **first match wins**, so order is priority: success markers
  before inconclusive, because a result can contain both.
- A class answers two questions — did the target ANSWER (`classify.reached`) and was
  the answer yes. The fallback for "exited 0, matched nothing" is `inconclusive /
  ran-clean`, never a success: it used to be a success and a run that solved nothing
  reported 282 wins. A rule that cannot tell the two apart belongs in neither.
- Never put `^\s*$` in a `[[classify]]` regex — under `re.M` it matches any blank
  line and reads a good multi-line scan as empty.
- `engagement.toml` sits two levels above the target dir; use
  `engagement.find_file`, not a fixed parent.
- Claude Code's default system prompt is not retrievable locally, so
  `prompt.mode="replace"` cannot fork it — it concatenates `prompt/harness.md` to
  restate the conventions it discards, and is gated behind
  `prompt.replace_acknowledged`.
- `redcat/tui.py` must route every screen write through `_put`; a raw `addnstr`
  crashes on the bottom-right cell and takes the whole board down.
- The view layer has two producers and one stdout. `print()` is not atomic across a
  multi-line string, so `stream.follow` holds a lock — without it a tool result lands
  inside a guard verdict. Colour is gated on `sys.stdout.isatty()`: escape codes in a
  pipe outlive the session, and curses cannot render SGR at all, so the board takes a
  colourless feed and colours by line mark instead.
- Watchers exit on `state["watchers_stop"]`, never on a `.stop` file — a stale one
  is what silently killed every redcat4 watcher at t=0 on resume.
- The hook runs twice per tool call (~65 ms each, vs 47 ms for the predecessor's
  bash hook). Keep it stdlib-only and do not add imports casually.
