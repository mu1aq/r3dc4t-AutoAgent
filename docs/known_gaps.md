# Known gaps

What is not implemented. Read this before relying on the system; several items are
blocking for live use.

Priority is **derived from [goal.md](goal.md)**, not chosen by taste: anything
failing a tier-0 criterion comes before anything in tier 1, and anything blocking
daily use comes before anything that only improves a number. `redcat eval` is the
authority on which tier is currently failing.

Last audited at commit `91ba8d6`; the scope-gate section added from the 2026-12-01
full-tree audit.

## Resolved since the audit

### A PTY-requiring tool was reported broken, and its failure read as a dead vector
Found while switching the handler to `penelope`. Two separate defects:

`doctor` probed every tool by running `<tool> --version` with a pipe on stdin.
`penelope` calls `termios.tcgetattr(sys.stdin)` at module level, so it raises
`Inappropriate ioctl for device` and was reported absent while working perfectly.
The first fix was a `pty = true` flag that ran the probe through `script -qec`. The
second, and the one in the code now, removes the cause: a toolchain entry declares a
`find` name and `doctor` resolves it on `PATH` without executing it, so no tool can
be misreported for how it reacts to a pipe.

Worse, the headless solver hits the same wall, and nothing told it why. The
classifier caught the traceback as generic `tooling`, which is right by accident and
says nothing actionable. There is now a dedicated `inconclusive / no-pty` class
matching `termios.error`, `Inappropriate ioctl`, `not a tty` and friends, because
the fix is specific — launch it in tmux — and "tooling" does not say that.
`prompt/system.md` states it as a hard fact rather than a style preference,
`reference/errors.md` carries the signature, and
`recipes/reverse-shell-handler.md` has the mechanics (admitted under the recipes
rule: a shell without a TTY is explicitly the mechanical class).

### A plain listener was invisible to the coverage query
The `shell` surface rule required `nc .* -e`, so `nc -lvnp 4444` — the most common
command in this work — fell through to `other`, and every reverse-shell attempt was
missing from `redcat status --gaps` and from the critic's digest. It now matches
handlers and listeners (`penelope`, plain `nc -l`/`ncat -l`, `socat ... LISTEN`,
`rlwrap`, `pty.spawn`, `stty raw`), verified against 13 cases including five that
must NOT become `shell`.

### The scope gate — closed
Red-teaming found 9 of 16 out-of-scope vectors unblocked, 5 of them realistic. Now
**0 of 16, with 0 of 20 ordinary in-scope commands over-blocked**
(`eval/replay/test_scope_evasion.py`, a tier-0 criterion whose ceiling is 0, so a
regression fails the build). `redcat/scope.py` was rewritten to extract targets from
the positions a command's grammar puts them in, rather than pattern-matching any
dotted token and filtering with a TLD allowlist that made unknown domains invisible.
A third verdict, `unverifiable`, blocks a command that reaches the network through a
destination the check cannot read.

What remains is a usability contract, not a hole: **name targets as a literal IP or
FQDN in the command**. A target-list file, a run-time placeholder or a decoded
command is blocked with `SCOPE CANNOT BE VERIFIED`. See [safety.md](safety.md).

### Sidecar events now reach the index
The upsert moved from `core/hook.py` into `events.Log.append()`, so every writer —
the critic, the watchers, the CLI — indexes as it writes. `index.verify()` compares
the log to the index and `index.sync()` repairs incrementally; `redcat status` warns
on drift and `redcat doctor` reports it per run. The critic calls `sync()` before
building its digest and the digest now includes **its own previous questions**, which
is what makes "do not repeat yourself" in its role prompt enforceable.

Text-bearing events (operator notes, critic verdicts, debate turns) are now
full-text indexed, so `redcat recall` can find them. Previously only `command` and
`result` were.

### A finding is now an event
Found while fixing the above: `redcat reindex` deleted the database and rebuilt it
from events, but findings were written straight to the table and were **destroyed**
by a rebuild — while the architecture claimed `events.jsonl` was the only durable
truth and `index.db` was safe to delete. Findings are now appended as `finding`
events and the table is rebuilt from them. `eval/replay/test_index_integrity.py`
pins all three defects.

### A failed critic call is no longer a verdict
`critic.md` is written only when the critic actually spoke. A failed model call is
logged with `published: false`, reported on stderr, and leaves the file untouched;
three consecutive failures stop the critic and record that the run is unreviewed
from that point. Previously the tick was bumped and a Python traceback was placed
where the solver is told to read its review.

### Daily-use blockers — closed
`core/net.sh` ports redcat4's VPN pre-flight and askpass wiring, both called by the
launcher and both shown by `--dry-run`:

- **VPN**: the profile comes from `engagement.toml [network].vpn` (or `HTB_OVPN`),
  the launcher connects it, waits for a route, and then *probes* the target —
  distinguishing routed-and-reachable from the wrong-region case where the gateway
  returns host-unreachable, which otherwise reads to the agent as a broken
  technique. Never fatal; a LAN target needs no tunnel.
- **askpass**: `sudo -A` is wired from `SUDO_PASS` through an askpass script, so the
  password never reaches argv or a tool log. An operator who already exported
  `SUDO_ASKPASS` is honoured instead, which avoids a second copy of the password:
  without that branch `net.sh`'s own VPN bring-up was the one caller left on
  `sudo -n` while the agent's own `sudo -A` worked, a split invisible until a tunnel
  failed to come up. With no source the launcher says so instead of letting
  privileged commands hang.
- **provider CLI**: `redcat target info|spawn|reset|stop|active`. The functions
  existed with no way to call them, so a stuck box could not be reset.

## Blocking for live use

Nothing currently blocks daily use. What remains is measurement and cleanup, below.

### The per-hypothesis layer — wired
`decide()` read `current_hypothesis`, `frozen` and `guard_live` while nothing wrote
them, so freezes and per-hypothesis budgets could never fire and
`wasted_effort_ratio` was structurally `0.0` — which read as "no waste" rather than
"not measurable".

The solver keeps a `FOCUS:` line at the top of `hypotheses.md`; the hook reads it,
records it in state, accrues per-hypothesis spend, and stamps every event with
`hyp`. `decide()` now enforces the per-hypothesis budget, and the critic owns the
two mechanical levers: `FREEZE: H3 — reason` freezes a hypothesis (resumable with
new evidence) and `GUARD: warn|block` raises the live level, honoured only after
`guard.gate_n` consecutive stuck verdicts on the same focus so one bad read cannot
clamp legitimate deep work. Relaxing with `GUARD: off` is immediate.

Judgement stays with the model — a number cannot tell deep enumeration from
grinding — but the consequence is mechanical, because a solver can ride through a
question. `eval/replay/test_hypothesis_layer.py` covers all of it, including that
`wasted_effort_ratio` is no longer structurally zero.

### `recall.md` is written
Terms are derived from the surfaces the run has actually touched plus the
service/version facts in `worldmodel.md`, refreshed on the status tick only when
those change. A surface label is metadata rather than text, so surface precedent is
queried by metadata — the full-text path cannot find "kerberos" in
`getuserspns.py ...`. The file now exists from scaffold time, so the instruction in
`prompt/system.md` is never a dead pointer, and it says plainly when no prior
engagement touched the technology.

### `objective.py` is tested, and had a false-win bug
It decides when a run is finished, so the launcher kills the solver and the provider
stops a paid machine on it — and it had no test. Writing one found that a
`flags.txt` holding `user=` and `root=` with **empty values** read as solved,
because key presence was the whole check. That is the false-win class redcat4's flag
integrity guard was built for. `eval/replay/test_objective.py` pins it along with
the property that matters most: a flag that was CAPTURED but not ACCEPTED is not a
solve.

### Configuration is now the schema
15 of 88 keys were declared and never read. All 91 are now read, asserted by
`eval/replay/check_knobs_read.py`, because `docs/knobs.md` is generated from that
file and presents every key as settable.

Implemented: `run.journal_keep_lines` (the journal rolls to
`journal.archive.md` before launch, bounding what each resume re-hydrates),
`guard.journal_stall` (a memory-discipline nudge), `guard.burst_max` (a warn tier
below the hard block, which also tells the solver that results collected while
throttled are inconclusive), `safety.rate_limit_per_min` (a client agreed to a pace
as well as a scope), `safety.halt_file` (an operator with only a shell can `touch
HALT`), `debate.cooldown_experiments` (recorded but never compared, so debates could
chain), `claude.mcp_config` (the launcher hardcoded the path),
`budget.untestable_max` (a vector inconclusive this many times is PARKED as
untestable, naming the missing capability, not refuted), `budget.complexity_scale`
(observed complexity — hosts, subnets, domains, surfaces — computed in
`index.complexity()` and used to scale the per-hypothesis budget, so the harness
agrees with the reasoning `prompt/system.md` asks for), and `critic.surrender_max`
(a clean exit that misses the objective gets one critic audit of the blocker against
the raw evidence; `REOPEN` relaunches, `STAND` accepts it).

Removed rather than left aspirational: `model.judge`, `model.distill` (no
second-tier call exists), `run.heartbeat_s` (dropped feature), `critic.style` and
`critic.triggers` (prose duplicated from the role prompt).

## Dropped defences

| redcat4 feature | status |
|---|---|
| surrender gate (re-audit a clean-exit blocker) | knob only, not implemented |
| spoiler block (`htb` + box name + `writeup`) | not implemented |
| journal-stall nudge | knob only |
| Tier-2 inferred surface labels | deliberately dropped; the closed whitelist makes Tier-1 honest |

## Measurement

`eval/score.py`, `eval/boxset.json` and `eval/baseline.json` were deleted and not
replaced. There is no run-outcome scorecard.

The 120 offline checks cover **logic** — enforcement, classification, the debate
state machine, wiring invariants — which redcat4 could not test at all. But the
planned outcome eval (Easy/Medium/Hard ×2 plus **Insane ×2**, n≥3, gating on
time-to-first-conclusive-finding, inconclusive ratio and wasted-effort ratio) is
not built. Criticising redcat4's n=1 baseline and then shipping nothing in its
place is a regression.

## Reversing

`doctrine/60-reversing.md` carried IDA export-first methodology, the
`<base>_dbg` tmux convention and the `gdb-pwndbg`/`gef`/`peda` wrappers. None of
that is in the operator prompt. The `reverser` sub-agent still has its own
guidance, so delegation works, but the orchestrator has no debugging convention.

## Provisioning

| redcat4 | now |
|---|---|
| `install_tools.sh` (one-shot Kali toolset) | `toolchain.toml` declares and `doctor` looks up; installation is yours |
| `setup_env.sh` + `pyproject.toml` (pinned venv for `pwncat-cs`) | dropped, and correctly: a current Kali ships `penelope`, `impacket`, `nxc`, `evil-winrm`, `ffuf`, `nuclei`, `ligolo-proxy`, `hashcat`, `sqlmap`, `bloodhound-python`, `responder`, `msfconsole` and more. Building a pinned venv for what the OS already provides was work with no buyer. `pwncat-cs` was the exception and it is broken on Python 3.12+ anyway — `pkg_resources` was dropped by setuptools>=81 — so `penelope` is the handler and `pwncat-cs` is no longer declared at all |
| `burp.sh up/status/down` | `mcp/servers.json` exists but ships empty; Burp wiring is manual |
| `capabilities/nxc_backupop_bootkey.py` | not carried over |

## Not exercised against a real target

No run has been executed against a live host. Verified by dry run, synthetic
events, a stubbed `claude` binary and the offline suites:

- `run_loop.sh` relaunch, usage-limit backoff and sidecar teardown branches
- the critic's real model call (tested with a stub)
- `health_watcher`'s MOVED path, which needs a provider API

### Dead code removed, and the loud failure made loud
`providers/*.is_complete()` and `redcat/classify.is_conclusive()` were deleted
rather than documented: "done" belongs to `redcat.objective`, not to a platform, and
the provider contract is four functions plus the optional `redcat target` actions.
`providers/htb.reset()` is reachable now.

A flag submission failure is no longer swallowed. It is logged at `level: error`,
printed to stderr and appended to `logs/.flag_errors`, and a provider *rejection* is
reported too — a rejected proof is a result, not noise. The remaining
`except Exception: pass` handlers are deliberate: the hook must never break a hunt,
and a screen write may fail.

### The launcher is executed, not just syntax-checked
`core/run_loop.sh` and `core/critic.sh` were the last untested surface: syntax
checks and `--dry-run` only. `eval/replay/test_run_loop.sh` now drives every branch
with a stub `claude` ahead of `PATH` — no model, no network, no target:

| branch | asserted |
|---|---|
| hook-alive abort | exits 3 and says nothing was logged or enforced |
| clean exit, audit STANDS | accepts the blocker, does **not** relaunch |
| clean exit, audit REOPENS | relaunches, and is bounded by `surrender_max` rather than `MAX_RESTARTS` |
| usage limit | backs off, resumes, and does **not** consume a restart attempt |
| no tool calls | stops at `dead_attempts_stop` instead of spinning |
| objective met | stops the solver, renders the report, writes learn proposals |
| journal rotation | rolls to `journal.archive.md` and bounds `journal.md` |
| `core/critic.sh` | runs and records a verdict event |

It takes minutes, so `eval/selftest.sh` does not run it — `redcat eval` does, in
tier 0. `eval/replay/check_harness_wired.py` fails if that wiring, the stub, or any
covered branch disappears, which would otherwise leave the harness present and never
executed.

Running it corrected a misread of my own: the surrender audit's decision reached the
`if` through a pipe, which looked like it would always take the re-open path, but
`set -o pipefail` propagated the real exit code. The behaviour was right and the
dependency was fragile, so the exit code is now captured directly — dropping
`pipefail` or the pipe would otherwise have silently inverted the decision and
relaunched every blocker to `MAX_RESTARTS`.

### The capability score could be polluted by a dry run
Found while verifying the measuring instrument. A run was excluded from the tier-1
score only if it carried a `logs/.synthetic` marker, so every dev artifact and
stub-driven test counted as a real engagement until somebody remembered to touch a
file — and five had not, inflating `real` from 0 to 5. The rule now requires
**positive evidence**: a provider resolved the target, or the engagement carries a
valid authorization record. `eval/replay/test_measurement.py` asserts a fixture is
excluded, a provider record makes a run count, and an explicit marker still
overrides.

## Untested

Nothing in `redcat/`, `core/` or `providers/` is now without a suite, and every
branch of `core/run_loop.sh` and `core/critic.sh` executes under the harness. What
remains unverified is not coverage but reality: no run has executed against a live
target, so the VPN pre-flight's reachability probe, a provider spawn, and the
behaviour of the whole loop over hours are still unexercised. That is what tiers 1
and 2 measure, and it is the only thing left between the project and a measured
bar.

## Suggested order

Derived from [goal.md](goal.md). Items 1-3 are done; see "Resolved since the audit".

1. ~~Close the scope gate~~ — done.
2. ~~Index sidecar events + detect divergence~~ — done.
3. ~~Stop writing failed critic calls as verdicts~~ — done.
4. ~~VPN, askpass, provider CLI~~ — done.
5. ~~Test `objective.py`~~ — done, and it found a false-win bug.
6. ~~The per-hypothesis wiring~~ — done.
7. ~~`write_recall` wiring~~ — done.
8. **Real runs**, to replace tier 1's provisional targets with measurements. This is
   now the only thing standing between the project and a measured tier 1.
