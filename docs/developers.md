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
| `hypotheses.md` | **the harness** | a projection of `state["hypotheses"]`; changed only through `redcat hypothesis`, and a direct edit is overwritten |
| `journal.md` | agent | append-only decision trail |
| `logs/events.jsonl` | hook + sidecars | append-only truth |
| `logs/state.json` | hook + sidecars | the single coordination object |
| `logs/index.db` | derived | queries |
| `findings` table | agent via CLI | evidence-backed claims; the only report input |

**Intent versus accounting.** The agent owns the prose (`worldmodel`,
`hypotheses`, `journal`); the harness owns the counters (`state.json`). The hook
never trusts the agent's own numbers. This split is from redcat4 and is worth
preserving.

## The link to the target

More than one tunnel is normal: a Pro Lab and a machine VPN, or a lab and a client
VPN, can be up at the same time. So `tun0` is never an answer — the right interface
is **per target**.

`redcat/route.py` resolves it with `ip route get <target>`, which is authoritative
and answers both halves at once:

```
10.10.11.42 via 10.129.0.1 dev tun1 src 10.129.14.9
                               ^^^^     ^^^^^^^^^^^
                               bind here    callback address
```

The launcher writes `tun_dev`, `tun_ip` and `tun_gw` into `target.env` and names
them in the kickoff. The health watcher re-resolves when the route changes — a
tunnel coming up or another taking the route — and rewrites `target_health.md` as
`ROUTE CHANGED`, because a handler bound to the old interface is then listening on a
link that no longer carries the traffic. One parser, used by both, so the launcher
and the watcher cannot disagree.

`decide()` warns when a listener has no interface while a tunnel carries the route.
A warn rather than a block: unbound is harmless with one tunnel up, and on an
internal network it puts the listener on every reachable segment.

That rule exposed a false positive worth keeping in mind when touching the scope
code: **our own address on the link is not a remote target.** The IP safety net
read `nc -lvnp 4444 -s 10.129.14.9` as touching a host and blocked the exact thing
the warning had just advised. `ctx.tun_ip` is now exempt from the scope check, and
`eval/replay/test_decide.py` asserts the exemption does not become a licence to
reach elsewhere.

## No controlling terminal

The solver is headless, so a tool that reads the terminal at startup dies at import:

```
termios.error: (25, 'Inappropriate ioctl for device')
```

This is classified `inconclusive / no-pty` rather than a negative, because it says
nothing about the target and the fix is specific — launch it in tmux. A generic
`tooling` class would not say that.

This wall used to catch `doctor` too, which ran `<tool> --version` on every entry
and so reported a working `penelope` as absent. It no longer executes anything: a
`config/toolchain.toml` entry declares a `find` name, `doctor` resolves it on `PATH`
with `shutil.which` and prints where it landed. Taking inventory does not run
third-party code, and the constraint above stays the agent's alone.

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

## Giving up, audited

A clean solver exit that does not meet the objective is not accepted on the solver's
word. `critic.surrender_audit()` reads the raw evidence and answers `REOPEN` with
the event that shows a test never arrived, or `STAND`. `REOPEN` relaunches, bounded
by `critic.surrender_max` so a genuinely finished run is not relaunched forever.
The guarded failure is the shallow dismissal: a surface judged dead on a test that
never reached it, written up as a blocker and believed.

The launcher captures that exit code **directly** rather than through a pipe. Via a
pipe it depended on `set -o pipefail` to propagate, and dropping either would have
silently inverted the decision — every blocker re-opening to `MAX_RESTARTS`.

## Translated documentation

`docs.kr/` is deliberately partial: generated and fast-changing documents stay
English-only, because a translation is a second source of truth and that is the
failure this project criticises its predecessor for. Each translated file records
its source and a **content hash** of it in a `translated-from:` header, and
`eval/replay/retag_docs_kr.py` rewrites those hashes after a re-translation. A
commit-based marker was tried first and was stale on arrival, because a translation
commit necessarily touches its own sources.

Nothing enforces those hashes any more. `check_docs_kr.py` used to fail the selftest
when a source had moved ahead of its translation; it was removed, so the header is
now a record of what a translation was made from rather than a gate. A Korean
document can therefore go stale silently, and only a reader will notice.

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

## Code map

| module | job |
|---|---|
| `redcat/config.py` | resolve defaults → profile → env → CLI, freeze to `config.json`, validate |
| `redcat/paths.py` | discover the repository root; never a hardcoded path |
| `redcat/events.py` | the append-only log and the content-addressed blob store; also indexes |
| `redcat/index.py` | the derived sqlite view: coverage, metrics, complexity, FTS, verify/sync |
| `redcat/classify.py` | surface labels and the outcome class, decided once at write time |
| `redcat/scope.py` | what a command is touching, and whether it is allowed |
| `redcat/pivot.py` | scope DERIVED from the route table: private ranges routed through an interface this run created |
| `redcat/revive.py` | putting a dead critic or watcher back, and saying so every time |
| `redcat/describing.py` | text that DESCRIBES a host is not a command that reaches one: heredoc bodies and the prose flags of a bookkeeping command |
| `redcat/hypothesis.py` | the board as records the harness owns: transitions, derived state, and the `hypotheses.md` projection |
| `redcat/board.py` | `redcat hypothesis` — one transition per call, each one an event |
| `redcat/verdicts.py` | the three verdicts, the tools no brake may block, the banner — a leaf so the two brakes share a vocabulary without importing each other |
| `redcat/pacing.py` | the brake that fails OPEN: ceiling, per-hypothesis budget and its hard stop, repeats, rate, serial-work nudge, journal stall |
| `redcat/decide.py` | the brake that fails CLOSED: halt, authorization, self-protection, destructive, scope, debate |
| `redcat/state.py` | the single coordination object, with the transient reset |
| `redcat/route.py` | which interface reaches the target, and our address on it |
| `redcat/engagement.py` | engagement and target scaffolding, authorization |
| `redcat/objective.py` | what "done" means |
| `redcat/critic.py` | the one reviewer, its levers, the debate driver, the surrender audit |
| `redcat/watch.py` | flag submission, target health, status and recall ticks |
| `redcat/recall.py` | cross-engagement precedent, by surface metadata and by full text |
| `redcat/report.py` | the deliverable, with the evidence chain resolved |
| `redcat/cleanup.py` | what was left on target hosts, as a query over the log |
| `redcat/learn.py` | proposals; never applied |
| `redcat/prune.py` | blob retention; evidence is never removed |
| `redcat/launch.py` | the resilient launch loop: relaunch, usage backoff, dead-attempt stop, watchdog |
| `redcat/kickoff.py` | what the solver is told at launch, and how much journal history it re-reads |
| `redcat/review.py` | what a critic verdict DOES: park an untestable vector, refute a recorded claim, compare two runs' world models, declare the board stale |
| `redcat/session.py` | the OS verbs: tmux sessions, `sudo -A` without a TTY, the VPN and the route |
| `redcat/doctor.py` | the handoff gate: look up every declared dependency |
| `redcat/goal.py` | score the project against `config/goal.toml` |
| `redcat/tui.py` | the live board (curses, stdlib only): totals, and a centre pane carrying the live run |
| `redcat/transcript.py` | renders `logs/session_*.log` (stream-json): the model's prose, each call, each result |
| `redcat/stream.py` | `redcat attach` as a pipe-safe line feed: the transcript plus the harness's own verdicts |
| `redcat/cli.py` | one entrypoint; a dispatch table, not logic |
| `core/hook.py` | force-logging and the only enforcement call site |
| `core/run_loop.sh` | a 5-line shim: it execs `redcat/launch.py` and nothing else |
| `core/critic.sh`, `core/net.sh` | the critic sidecar's entry point, and the VPN pre-flight |
| `providers/htb.py`, `generic.py` | platform mechanics, and HAR-driven endpoint discovery |

## What a run may touch, and what it is only describing

Three modules, one question each, and they are separate because each was a
source of the same failure in a different disguise — text that describes a host
read as a command that reaches one.

| module | question |
|---|---|
| `redcat/scope.py` | is this token a DESTINATION, and is that destination allowed |
| `redcat/describing.py` | which parts of this command are prose rather than action |
| `redcat/pivot.py` | which ranges did this run's own tunnel bring into reach |

`describing.strip()` runs before extraction and before the spoiler gate. Its two
exemptions are gated on the command word: a heredoc body fed to a pure writer
(attributed to the segment that OWNS the heredoc, so `ls … ; cat >> f.py <<PY`
is covered and `bash <<EOF` is not), and the prose flags of a local bookkeeping
command. A substitution anywhere, or a shell operator outside the prose, puts the
whole string back under the check.

`pivot.networks()` reads `ip -j route` and returns `ip_network` objects, so the
scope test on an address is containment rather than a text match. The baseline of
interfaces is written at launch, BEFORE the VPN comes up, which is the only
moment "did this run create that interface" has a true answer.

## Every brake has an exemption, and it is the same list

`redcat/verdicts.py` `clears_a_brake()`. Every block here is cleared by doing
what it asks, so the action it asks for can never be the action it refuses — a
budget that blocked `redcat hypothesis --refute` and a MEMORY STALL that blocked
`cat >> journal.md` were both live deadlocks. The list is tools (the memory-safe
set), the board command, and a shell write into one of the four memory files.
Add a brake and you inherit the list; add an action a brake demands and it goes
in the list.

## The board belongs to the harness

`hypotheses.md` used to be the source of truth: the solver wrote it and the hook
parsed a `FOCUS:` line out of it. Three things followed, all measured on one run.

* **Two counters that disagreed.** The file said `H14 | spend: 6/14` while the
  harness had counted 146 calls on H14 — 24x. That file is the agent's memory, so
  it judged "is this still worth it" against a number off by an order of
  magnitude, and H14 took a third of the run.
* **A budget that renamed away.** `spent` is keyed by the id in `FOCUS:`, and the
  model owned that string, so a one-character edit restarted the count. The same
  run already contained an `H14-old`.
* **Parsers multiplying.** FOCUS, and later "which are live", were both regexes
  over prose. Each new question about the board meant another regex that fails
  silently.

Now the solver PROPOSES a transition (`redcat hypothesis --open|--focus|--refute|
--confirm|--park|--reopen`), each one is an event, `logs/state.json` holds the
board, and `hypotheses.md` is regenerated from it carrying the spend the guard
actually enforces. A transition on an id that was never opened is refused rather
than created, and the hook adopts a stray `FOCUS:` exactly once — for a run that
started before this existed.

The escape is not closed by force, because opening a new line of work has to stay
cheap: `pacing._escape` names any hypothesis left over budget and still open, and
asks for the verdict that closing it requires. An abandoned hypothesis is spend
with nothing bought, and it is invisible in every other count.

## The two views, and why there are two

`logs/events.jsonl` is the classified truth: every tool call, its outcome and the
reason for that outcome. It cannot answer *why* the agent did a thing — the hook
fires on tool calls, so the model's own prose never reaches it. The launcher has
always written the full stream-json conversation to `logs/session_*.log`, and until
now nothing read it.

`redcat attach` reads both, and prints them interleaved in the order they happened:

| source | module | carries |
|---|---|---|
| `logs/session_*.log` | `redcat/transcript.py` | the model's prose and thinking, every tool call with its arguments, every result |
| `logs/events.jsonl` | `redcat/stream.py` | guard verdicts, flags, findings, critic verdicts, operator notes |

Four things the view layer decides, each of them a defect that was observed first:

* **Attribution.** A sub-agent's records carry the `parent_tool_use_id` of the
  `Task` call that started it, and that call declared its `subagent_type`. The
  mapping is built as the file is read, so on the first screen every record is
  *parsed* and only the last `backlog` are *printed* — the `Task` calls that name
  the agents are usually far above the window, and skipping them labelled all their
  work `[sub]`.
* **What a call is.** `CATEGORY` in `transcript.py` groups tools into `exec`,
  `read`, `write`, `web`, `agent`, `plan`. An unlisted tool falls to `other` and is
  still shown: a new tool must never become invisible.
* **Colour, and only for a terminal.** `sys.stdout.isatty()` gates it. Escape codes
  in a pipe outlive the session that produced them, so a log or a `grep` gets clean
  text. curses cannot render SGR either, so the board asks for a colourless feed and
  picks a colour pair per line from the mark it starts with (`stream_attr`).
* **One stdout, two producers.** The transcript and the event feed run on separate
  threads. `print()` is not atomic across a multi-line string, so without the lock
  in `stream.follow` a tool result lands inside a guard verdict.

Everything is verbose by default — the whole result, blobs resolved. `--brief` caps
each field at 160 characters *and says how much it dropped*; a truncation that hides
its own size is how a classification becomes something you have to trust.

## Extension points

| change | edit |
|---|---|
| how the agent reasons | `prompt/system.md` |
| what the critic asks | `prompt/roles/critic.md` |
| what gets blocked for SAFETY | `redcat/decide.py` + a case in `eval/replay/test_decide.py` |
| what gets braked for PACE | `redcat/pacing.py` + a case in `eval/replay/test_pacing.py` |
| what counts as conclusive | `config/surfaces.toml` `[[classify]]` |
| surface labels | `config/surfaces.toml` `[match]` (closed whitelist) |
| a knob | `config/defaults.toml` only, then `redcat config docs` |
| a lab or platform | `providers/<name>.py` — `resolve`, `start`, `stop`, `submit_proof`. (`is_complete` is declared in both providers but never dispatched; `objective.complete` is called directly. See known_gaps.md.) |
| what "done" means | `redcat/objective.py` |
| a dependency | `config/toolchain.toml`, with `loses:` if optional |
| the live board | `redcat/tui.py` (curses, stdlib only) |
| what `redcat attach` prints | `redcat/transcript.py` (the transcript) + `redcat/stream.py` (the verdicts, and what is worth printing) |
| which interface reaches a target | `redcat/route.py` |
| what a tool's absence costs, or a PTY-requiring probe | `config/toolchain.toml` (`loses:`, `pty = true`) |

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
