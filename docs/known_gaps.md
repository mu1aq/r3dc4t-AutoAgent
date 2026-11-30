# Known gaps

What is not implemented, measured against redcat4. Read this before relying on the
system; several items are blocking for live use.

Last audited at commit `91ba8d6`.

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

## Suggested order

1. The per-hypothesis wiring, because the guard silently does less than it claims.
2. VPN, askpass and the provider CLI, because they block daily use.
3. `write_recall` wiring, because the prompt currently points at a file that does
   not exist.
4. The outcome eval, because nothing else can tell you whether a change helped.
