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
2. **One brake.** All nine signals write `logs/state.json`; `redcat/decide.py`
   is the only enforcement point. Add a *signal* freely; do not add an enforcement
   site.
3. **The folder determines behaviour.** Root is discovered (`redcat/paths.py`),
   generated hook paths are relative, and runs are hermetic. Never write an
   absolute path into generated state — that is how the predecessor's hook died
   silently, taking logging and the guard with it.

## Conventions

- **Config is the schema.** Every knob lives in `config/defaults.toml` with a
  comment, and is read from the frozen `config.json`, never from the environment.
  Adding a knob means one edit, not three.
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
| what the critic asks | `prompt/roles/critic.md` |
| what gets blocked | `redcat/decide.py` (+ a case in `eval/replay/test_decide.py`) |
| what counts as conclusive | `config/surfaces.toml` `[[classify]]` |
| surface labels | `config/surfaces.toml` `[match]` (closed whitelist) |
| a knob | `config/defaults.toml` only |
| a new lab/platform | `providers/<name>.py`, five functions |
| what the critic asks / when it opens a debate | `prompt/roles/critic.md`, `redcat/critic.py` |
| the live board | `redcat/tui.py` (curses, stdlib only — no new dependency) |
| what `redcat attach` prints | `redcat/stream.py` (which events are worth a line) and `redcat/transcript.py` (how a stream-json record reads) |
| what gets promoted to a recipe | `redcat/learn.py` `MECHANICAL` |
| what "done" means | `redcat/objective.py` |
| a dependency | `config/toolchain.toml`, with a `loses:` note if optional |

## Gotchas

- `redcat/state.py` defaults must be deep-copied; a shallow copy let the first
  write poison the module constant and every later reset.
- Outcome rules are **first match wins**, so order is priority: success markers
  before inconclusive, because a result can contain both.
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
