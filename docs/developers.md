# Developers

Architecture, data model and invariants. Operator docs are
[usage_full.md](usage_full.md); contribution mechanics are
[contribute.md](contribute.md).

## Thesis

The model supplies reasoning. This folder supplies **evidence, memory, scope
enforcement and measurement**. Everything here exists so that a claim can be
checked, a dead end can be distinguished from an untested one, and a run can
outlive a context window.

Lineage: redcat1 was a fixed 8-phase pipeline with per-service playbooks and
stalled off-script. redcat2-4 replaced that with an epistemic loop. redcat5 keeps
redcat4's engine and replaces its data and configuration layers, because redcat4
logged everything and could query none of it.

## Three load-bearing ideas

### 1. The log is the product

```
core/hook.py ──► logs/events.jsonl   append-only truth, one schema
             ──► blobs/<sha256>      content-addressed output, deduped
                       │
                       ▼
                 logs/index.db       DERIVED sqlite. Delete it freely.
                       │
     ┌─────────────────┼─────────────────┬──────────────┐
     ▼                 ▼                 ▼              ▼
  redcat gaps     critic digest     recall (FTS5)    report / cleanup
```

Each result is classified **once, at write time**, as
`conclusive_success | conclusive_failure | inconclusive(reason) | noise`, and
stored as a column. That is what makes "conclusiveness, not effort, decides when
to stop" enforceable: before, `gaps.sh`, `analyze_run.sh`, `report.sh` and the
auditor prompt each re-derived it with a different regex, so nothing agreed on
what conclusive meant.

`events.jsonl` is the only thing that must survive. `index.db` is rebuilt by
`redcat reindex`, and that claim is now true: findings used to be written straight
to the table, so a rebuild destroyed them. A finding is appended as a `finding`
event and the table is rebuilt from it.

The upsert lives in `events.Log.append()`, so every writer indexes as it writes —
the hook was once the only caller, which left the critic unable to see its own
previous verdicts. `index.verify()` compares the log to the index and
`index.sync()` repairs incrementally; drift is surfaced by `redcat status` and
`redcat doctor` rather than silently read as truth.

### 2. One brake

Nine signals write `logs/state.json`; `redcat/decide.py` is the only enforcement
point, with a fixed order:

```
halt → authorization → self-protection → secret reads → host-destructive
     → target-destructive → exfil → scope → debate → anti-grind
```

Safety checks (1-9) **fail closed**. The anti-grind block **fails open** inside a
try/except, because a counter bug must never stop a legitimate engagement while a
scope bug must never let a packet out.

Add a *signal* freely. Do not add an enforcement site.

### 3. The folder determines behaviour

`redcat/paths.py` discovers the root by walking up to `config/defaults.toml`.
Generated hook commands are relative. Runs are hermetic:
`--setting-sources project` and `--strict-mcp-config`, so the operator's personal
skills, memory files and MCP servers cannot change how the agent behaves.

redcat4 wrote `/home/kali/redcat4/lib/hook_log.sh` into every run's
`.claude/settings.json`. When the home directory changed, every hook died — and
the hook is fail-open, so it died silently, taking logging, the guard and the
debate with it. `core/hook.py` now writes `logs/.hook_alive` on its first call and
the launcher aborts if it never appears.

## Control flow of a run

```
redcat run <target>
  │
  ├─ config.resolve(profile)            defaults → profile → env → CLI
  ├─ provider.resolve/start             htb.py or generic.py
  ├─ engagement.scaffold_target         memory seeds, relative hook, config.json
  ├─ state.reset_transient              ONE function, not a hand-written rm list
  ├─ sidecars (tmux)
  │    rc_<t>_critic   redcat/critic.py   one reviewer + the debate driver
  │    rc_<t>_watch    redcat/watch.py    flags, health, status
  │
  └─ loop: claude -p --append-system-prompt prompt/system.md
              --dangerously-skip-permissions --output-format stream-json
           │
           ├─ PreToolUse  → hook.py pre  → decide() → allow / warn / exit 2
           └─ PostToolUse → hook.py post → classify → event + blob + state + index
```

On exit: reindex, objective status, `report.md`, `learn` proposals, sidecar
teardown, provider stop on a met objective.

## Data model

| file | owner | meaning |
|---|---|---|
| `engagement.toml` | operator | scope, authorization, rules, objective. The agent cannot write it |
| `config.json` | launcher | the frozen resolved configuration **every** process reads |
| `worldmodel.md` | agent | verified facts, the privilege map, negatives with depth |
| `hypotheses.md` | agent | the ranked board; each entry carries its falsifier |
| `journal.md` | agent | append-only decision trail |
| `logs/events.jsonl` | hook + sidecars | append-only truth |
| `logs/state.json` | hook + sidecars | the single coordination object |
| `logs/index.db` | derived | queries |
| `findings` table | agent via CLI | evidence-backed claims; the only report input |

**Intent versus accounting.** The agent owns the prose (`worldmodel`,
`hypotheses`, `journal`); the harness owns the counters (`state.json`). The hook
never trusts the agent's own numbers. This split is from redcat4 and is worth
preserving.

## The prompt

`prompt/system.md` (~9 KB) carries **reasoning obligations, not procedures**:
derive the privilege gap, measure observed complexity instead of trusting a
difficulty label, state the falsifier before testing, ask whether the mechanism
spoke, record negatives with depth.

Lookups go through **one** registered skill, `.claude/skills/redcat/`, which
routes by *the question you have* rather than by the service in front of you:

| folder | contains | forbidden |
|---|---|---|
| `reference/` | facts: error and protocol semantics, artifact meanings | ordering, next steps |
| `probes/` | questions that reduce uncertainty, with what each outcome rules out | attack chains |
| `recipes/` | mechanics only: signing, ticket handling, PTY upgrades, encoding | judgement |

Only the skill's frontmatter description (~98 tokens) is always resident. redcat4
concatenated seven doctrine files — 83,570 bytes — into every launch, every
relaunch and every sidecar tick.

**Promotion rule.** `redcat/learn.py` proposes a recipe only when a command's
classified failure reason was *mechanical* and the same tool later succeeded. A
refuted hypothesis never becomes a recipe, because a recipe would replace the
judgement the system exists to exercise.

### Prompt modes

`append` (default) adds the core to Claude Code's defaults. `replace` discards
them.

Claude Code's default system prompt **cannot be read locally** — verified on CLI
2.1.326: absent from `--output-format stream-json`, from `--debug` and from the
session transcript, and `--system-prompt-snapshot on` records it server-side only.
A replacement therefore cannot fork the original; it must restate what it drops,
which is `prompt/harness.md` (tool conventions, result semantics, hook messages).
Replace mode will not start without that file and `prompt.replace_acknowledged`.

## The critic

One reviewer replaces redcat4's five model-driven sidecars. It reads a ~5 KB
digest built from the index — per-surface effort *and* conclusiveness, the gating
metrics, recent actions, memory — so "strategy" and "evidence quality" are two
questions over one dataset instead of two processes.

It speaks **only in questions** (`prompt/roles/critic.md`). redcat4's reviewers
emitted `STOP / DO NEXT`, and a losing solver rode straight through those notes.

The stuck prefilter is an index query, not a hand-kept counter. When it trips the
critic judges and may decline with `DEBATE: PASS`. When it opens, the debate is
the one synchronous channel: an atomic ownership claim, turn-based, bounded by
rounds, with a hang release so a dead critic cannot wedge the solver. The solver
may rebut with evidence **and be right**.

## What this is for

`docs/goal.md` states the project goal, the capability bar (HTB Insane), the four
tiers of success criteria and the non-goals. `config/goal.toml` is the checkable
form and `redcat eval` scores against it, reporting MET / NOT MET / UNMEASURED per
criterion. When deciding whether a change is worth making, that file is the
authority — not taste.

## Invariants

1. No absolute path in generated state.
2. Every process reads the frozen `config.json`, never the environment.
3. One enforcement point. Safety fails closed; accounting fails open.
4. Results are classified once, at write time.
5. The agent cannot write `config/`, `prompt/`, `core/`, `.claude/`, `redcat/`,
   `providers/`.
6. `events.jsonl` is append-only; anything else is derivable.
7. `[model]` is ported verbatim and asserted by the selftest.
8. The knob reference is generated, never hand-written.

## Extension points

| change | edit |
|---|---|
| how the agent reasons | `prompt/system.md` |
| what the critic asks | `prompt/roles/critic.md` |
| what gets blocked | `redcat/decide.py` + a case in `eval/replay/test_decide.py` |
| what counts as conclusive | `config/surfaces.toml` `[[classify]]` |
| surface labels | `config/surfaces.toml` `[match]` (closed whitelist) |
| a knob | `config/defaults.toml` only, then `redcat config docs` |
| a lab or platform | `providers/<name>.py` — `resolve`, `start`, `stop`, `submit_proof`. (`is_complete` is declared in both providers but never dispatched; `objective.complete` is called directly. See known_gaps.md.) |
| what "done" means | `redcat/objective.py` |
| a dependency | `config/toolchain.toml`, with `loses:` if optional |
| the live board | `redcat/tui.py` (curses, stdlib only) |

## Gotchas

- `redcat/state.py` defaults must be **deep-copied**. A shallow copy let the first
  write poison the module constant, so every later reset silently did nothing.
- `[[classify]]` rules are **first match wins**, so order is priority: success
  markers before inconclusive, because one result can contain both.
- Never put `^\s*$` in a classify regex. Under `re.M` it matches any blank line
  and reads a perfectly good multi-line scan as empty.
- Never put a bare `[0-9a-f]{32}` in a success rule; it fires on any hash.
- `engagement.toml` sits **two** levels above the target dir. Use
  `engagement.find_file`, not a fixed parent.
- Every TUI write must go through `_put`. A raw `addnstr` on the bottom-right cell
  returns ERR and takes the whole board down.
- Watchers exit on `state["watchers_stop"]`, never a `.stop` file. A stale one is
  what killed every redcat4 watcher at t=0 on resume.
- The hook runs twice per tool call, ~65 ms each (redcat4's bash hook: 47 ms).
  Keep it stdlib-only.
- Anything that must read current data calls `index.sync()` first. The index is
  eventually consistent by design; `verify()` is how you find out it is not.
- `load_frozen(strict=True)` for anything in-run. The silent fallback to a live
  resolve would make the hook enforce a config the launch never froze.
