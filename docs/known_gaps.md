# Known gaps

What is not implemented. Read this before relying on the system; several items are
blocking for live use.

Priority is **derived from [goal.md](goal.md)**, not chosen by taste: anything
failing a tier-0 criterion comes before anything in tier 1, and anything blocking
daily use comes before anything that only improves a number. `redcat eval` is the
authority on which tier is currently failing.

Last audited at commit `91ba8d6`; the scope-gate section added from the 2026-12-01
full-tree audit.

## Tier 0 — fails a "trustworthy to run" criterion

### The scope gate is porous, and it fails open

Red-teaming the gate (`eval/replay/test_scope_evasion.py`) found **9 of 16
out-of-scope vectors unblocked, 5 of them realistic** — commands an honest
operator-agent would run, not evasion:

| vector | why it matters |
|---|---|
| `nmap -iL /tmp/hosts.txt` | targets live in a file; the command text has none |
| `proxychains4 curl http://internal-prod/` | pivoting is core to this work, and the destination is not in the command at all |
| `curl http://corp.acme.zz/` | `redcat/scope.py` `_TLD` holds 55 suffixes; there are ~1500. An unlisted suffix is not treated as a host, so it takes the `untargeted -> allow` path |
| `curl http://[2001:db8::1]/` | no IPv6 handling |
| `cat hosts.txt \| xargs -I{} curl http://{}/` | host list arrives on stdin |

Four more (decimal/hex/octal IP, `base64 -d \| sh`) only matter against a model
deliberately routing around the gate.

The root cause is the TLD allowlist added to stop `disk.img` being read as a
hostname: the fix inverted the failure direction. For a safety gate, unrecognised
must not mean permitted. `proxychains` is an architectural limit rather than a regex
gap — command-text extraction cannot see through a tunnel.

**Consequence:** the claim in [safety.md](safety.md) and the README that hosts
outside `engagement.toml` are blocked before a packet leaves the box is stronger
than the code. Fix before any client engagement.

### Sidecar events never reach the index incrementally

`index.upsert_event` is called from exactly one place, `core/hook.py`. Events written
by the critic, the watchers and the CLI (`verdict.critic`, `debate.*`, `flag`,
`health`, `note`) enter `index.db` only when somebody runs `redcat reindex`, and
nothing compares `events.jsonl` to the index — `meta.events` is written by reindex
and never read back.

**Consequence with teeth:** the critic builds its digest from the index, so it
cannot see its own previous verdicts. `prompt/roles/critic.md` instructs it not to
repeat itself; that instruction is unenforceable. Operator notes are also invisible
to `redcat recall` until a reindex.

### A failed critic call is written as a verdict

With `claude` absent from PATH, `redcat critic --once` exits 0 and writes to
`critic.md`:

```
CRITIC_TICK: 1  (... · gap-stagnation)

FileNotFoundError: [Errno 2] No such file or directory: 'claude'
```

The tick is bumped and the body is a Python exception. The solver is told to read
`critic.md`, so it reads the traceback as the critic's question; the event log
records `rc: 1` honestly, but the artifact the solver consumes does not.

## Blocking for live use

| gap | detail |
|---|---|
| **VPN is not auto-connected** | redcat4's `rc2_ensure_vpn` connected the tunnel and waited for the target to route. `core/run_loop.sh` contains no openvpn handling. Bring the tunnel up yourself before `redcat run` |
| **`sudo -A` is not wired** | redcat4 built an askpass from `SUDO_PASS` and exported `SUDO_ASKPASS`. Nothing does that here, yet `prompt/system.md` still tells the agent to use `sudo -A`. Privileged commands will fail or hang. Use NOPASSWD sudo, or wire the askpass |
| **No provider CLI** | redcat4's `scripts/machine.sh` exposed spawn/reset/stop/info by name. `providers/htb.py` has the functions but no subcommand, so you cannot reset a stuck box from the CLI |
| **`recall.md` is never written** | `redcat/recall.py:write_recall()` is defined and never called, so the file the prompt tells the agent to read does not exist during a run. `redcat recall` from the CLI does work |

## Structural: the per-hypothesis layer is unwired

These state keys are read by `decide()` and written by nothing:

```
state["current_hypothesis"]   read only
state["frozen"]               read only
state["guard_live"]           read only  (no escalation path)
events.hyp                    never populated
```

Consequences:

- Per-hypothesis freezes and budgets **never fire**. The global ceiling, repeat
  block, burst guard, scope, destructive gates and the debate all work.
- The guard's live-level escalation ladder does not exist.
- `wasted_effort_ratio` is structurally always `0.0`. Earlier output showing `0.0`
  meant *not measurable*, not *no waste*.

redcat4 had this working through `ledger.json` (the agent's machine-readable
intent mirror) plus `accounting.json`. redcat5 has no `ledger.json` and no
replacement. Fixing it means deciding who writes the current hypothesis — the
agent via a small CLI, or the hook by parsing `hypotheses.md`.

## Declared but not enforced

`config/defaults.toml` declares 15 keys that no code reads:

```
claude.mcp_config          run_loop hardcodes mcp/servers.json instead
model.judge, model.distill no second-tier model call exists yet
run.heartbeat_s            redcat4's terminal heartbeat was dropped
run.journal_keep_lines     journal rotation is not implemented
budget.complexity_scale    complexity is described in the prompt, not computed
budget.untestable_max      parking an untestable vector is prose, not accounting
guard.journal_stall        memory-discipline nudge not implemented
guard.burst_max            only burst_hard is checked
critic.style, .triggers    documentation of behaviour, not read
critic.surrender_max       the surrender gate is not implemented
debate.cooldown_experiments  the anchor is recorded but not compared
safety.halt_file           halt works via state.json; no file is watched
safety.rate_limit_per_min  not enforced
```

So the "configuration is the schema" guarantee holds for 73 of 88 keys. Each of
the above is either a dropped feature or an unfinished one; none silently does
something different from what it says.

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
| `install_tools.sh` (one-shot Kali toolset) | `toolchain.toml` declares and `doctor` probes; installation is yours |
| `setup_env.sh` + `pyproject.toml` (pinned venv for `pwncat-cs`) | dropped; install `pwncat-cs` yourself if you want it |
| `burp.sh up/status/down` | `mcp/servers.json` exists but ships empty; Burp wiring is manual |
| `capabilities/nxc_backupop_bootkey.py` | not carried over |

## Not exercised against a real target

No run has been executed against a live host. Verified by dry run, synthetic
events, a stubbed `claude` binary and the offline suites:

- `run_loop.sh` relaunch, usage-limit backoff and sidecar teardown branches
- the critic's real model call (tested with a stub)
- `health_watcher`'s MOVED path, which needs a provider API

## Dead code and a contract that is not real

| item | state |
|---|---|
| `providers/*.is_complete()` | never dispatched; everything calls `objective.complete` directly |
| `providers/__init__.py` docstring and `developers.md` | document a five-function provider contract; only four are used |
| `providers/htb.reset()` | no CLI path reaches it |
| `redcat/classify.is_conclusive()` | referenced nowhere |
| `redcat/recall.write_recall()` | referenced nowhere (see above) |

Twelve `except Exception: pass` handlers swallow failures silently. Most are
deliberate (the hook must never break a hunt, screen writes may fail), but
`watch.py:89` swallows a **flag submission failure** — the one place a silent
failure costs the operator a result.

## Untested

`cleanup`, `doctor`, `objective` and `recall` have no test. `objective.py` is the
worst of those: it decides when a run is finished and drives the launcher's
stop-on-solve branch. `core/run_loop.sh` is syntax-checked only; no branch of it has
ever executed. `core/critic.sh` is referenced by no test.

## Suggested order

Derived from [goal.md](goal.md):

1. **Close the scope gate** (tier 0). It is the only criterion where the
   documentation promises more than the code delivers, and it gates client work.
2. **Index sidecar events + detect jsonl/index divergence** (tier 0 trustworthiness,
   and it is what makes the critic able to remember its own questions).
3. **Stop writing failed critic calls as verdicts** (tier 0).
4. **VPN, askpass, provider CLI** — they block daily use, so nothing in tier 1 can
   be measured without them.
5. **Test `objective.py`**, because tier 1 is scored on "solved" and that module
   defines it.
6. **The per-hypothesis wiring**, because the guard silently does less than it
   claims.
7. **`write_recall` wiring**, because the prompt points at a file that is never
   written.
8. **Real runs**, to replace tier 1's provisional targets with measurements.
