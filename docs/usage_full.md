# Full usage

Every command and every option. Configuration values live in [knobs.md](knobs.md)
(generated from `config/defaults.toml`) and are not repeated here.

`redcat --help` lists commands in six groups: **setup** (init, doctor, fetch,
config), **goal** (eval), **engage** (new, run, target), **watch** (attach, status, halt, resume),
**results** (findings, report, cleanup, recall), **maintain** (learn, prune,
reindex). `critic`, `gaps` and `prompt` still work but are hidden: `gaps` is
`status --gaps` and `prompt` is `config prompt`.

`redcat` takes a global `--profile` **before** the subcommand:

```bash
redcat --profile pentest-internal run 10.0.0.15
```

Default profile is `htb-box`.

---

## Setup and health

### `redcat init`
Creates `.env` from `.env.example` at mode 0600, offers to run
`claude setup-token`, stores the token you paste, and creates `var/state`,
`var/har`, `var/vpn`, `var/engagements`. A `.ovpn` profile goes in `var/vpn/` and is
named from `engagement.toml` `[network].vpn` (or `HTB_OVPN` in `.env` as a fallback);
`var/` is gitignored wholesale and `*.ovpn` again on its own, so a profile left there
cannot be committed. `--yes` skips the confirmation prompt. Never
overwrites an existing `.env`.

### `redcat doctor [--fix] [--quiet]`
Looks up every entry in `config/toolchain.toml` and reports `OK | DEGRADED |
BLOCKER` with a fix hint. A tool is resolved on `PATH` by its `find` name and never
executed, so a found row prints the path. Also checks `.env` permissions, the HTB token, config
validity, absolute hook paths in existing runs, and whether the hook actually
executes — it runs the hook twice in a scratch directory and asserts that an
in-scope command returns 0, an out-of-scope one returns 2, and events were
written. Exit 1 if any blocker.

- `--fix` applies only reversible repairs: rewrites absolute hook paths to
  relative, removes broken symlinks, `chmod 600 .env`, creates missing `var/`
  dirs. It never touches `.env` contents or engagement scope.
- `--quiet` hides OK rows.

### `redcat fetch [names...]`
Clones the data sets declared under `[data]` in `config/toolchain.toml` at their
pinned refs into `var/data/`. No argument fetches all. Already-present sets are
skipped. Nothing is committed.

### `redcat config [show|check|docs] [--diff]`
- `show` prints the fully resolved configuration as JSON.
- `show --diff` prints only what differs from `config/defaults.toml`, as
  `section.key default -> effective`.
- `check` validates types against the schema, range rules (`warn_at` below
  `ceiling`, `guard.mode` in `off|warn|block`), required secrets, and the
  replace-mode gate. Exit 1 on a blocker.
- `docs` regenerates `docs/knobs.md`.

---

### `redcat eval [--fast]`
Scores the project against `config/goal.toml` and prints every criterion as
**MET**, **NOT MET** or **UNMEASURED**, grouped by tier. Exit 1 unless tiers 0 and 1
are both met. `--fast` skips running the offline suites. UNMEASURED is distinct from
NOT MET on purpose: it means nothing has been run, which is neither a pass nor a
failure. See [goal.md](goal.md).

## Engagements

### `redcat new <name> [--scope ...]`
Creates `var/engagements/<name>/engagement.toml` from the profile's objective
type. `--scope` seeds `[scope].allow`. The file is yours to edit and the agent
cannot write it.

```toml
[engagement]
name = "acme-internal"
profile = "pentest-internal"

[authorization]
client = "Acme Ltd"
authorized_by = "J. Park, Head of Security (SOW-2026-114)"
reference = "SOW-2026-114"

[authorization.window]
start = "2026-12-01"
end   = "2026-12-12"

[scope]
allow = ["10.0.0.0/24", "*.acme.local", "https://portal.acme.com"]
deny  = ["10.0.0.9", "10.0.0.250"]

[network]
# VPN profile this engagement needs. Absolute path or ~. Kept here, not in tracked
# config, because it is yours rather than a project default. Falls back to HTB_OVPN
# in .env.
vpn = "~/vpn/acme-internal.ovpn"

[rules]
notes = "No DoS. No changes to production data. Business hours only."

[objective]
min_findings = 1
```

`allow`/`deny` entries are a CIDR, an exact host, a `*.wildcard` domain, or a URL.
`deny` always wins. `[rules].notes` is carried into the agent's kickoff verbatim.

Objective forms, selected by the profile's `objective`:

| objective | done when | `[objective]` key |
|---|---|---|
| `flags` | each required proof value captured, and accepted by the provider when one exists | `require = ["user","root"]` |
| `access` | each named access level appears as a verified fact in `worldmodel.md` | `require_access = [...]` |
| `coverage` | the finding count is reached | `min_findings = N` |
| `report` | at least one evidence-backed finding exists | `min_findings = N` |

### Profiles

| profile | objective | authorization | target-destructive | guard | ceiling |
|---|---|---|---|---|---|
| `htb-box` | flags | not required | allowed (disposable box) | warn | 800 |
| `htb-insane` | flags | not required | allowed | warn | 2400 |
| `pentest-internal` | report | **required** | blocked | block | 4000 |
| `ctf` | flags | not required | allowed | warn | 400 |

Copy one in `config/profiles/` to make your own. A profile may not override
`[model]`, and a pentest profile may not disable `require_authorization` — both
are selftest-enforced.

---

## Running

### `redcat run <target> [options]`
Resolves the target through the profile's provider, spawns it if the provider
can, scaffolds the target directory, freezes the configuration, registers the
hook with a relative path, starts the critic and watcher sidecars, and launches
the solver.

| option | effect |
|---|---|
| `--engagement <name>` | engagement to run under (default `<provider>-<target>`) |
| `--notes "<text>"` | appended to the kickoff prompt verbatim |
| `--fresh` | archive the existing target dir to `<name>.bak.<epoch>` first |
| `--dry-run` | print the resolved launch (model, prompt mode, argv shape, kickoff) and exit without calling the model |

Resume is implicit: run the same target again and it continues from the three
memory files. Within a run, a crash or context overflow relaunches automatically
up to `run.max_restarts`; a usage limit backs off and resumes **without**
consuming a restart; an attempt producing zero tool calls counts toward
`run.dead_attempts_stop`; no output for `run.hang_kill_s` kills that attempt.

The launcher **aborts** if the hook never fired, because nothing would be logged
or enforced.

### `redcat target <action> [name]`
Platform actions through the engagement profile's provider.

| action | effect |
|---|---|
| `info <name>` | the platform's record for that target |
| `spawn <name>` | start it and wait for an address |
| `reset [name]` | reset a stuck target; no name uses the most recent run |
| `stop [name]` | stop it |
| `active` | what the platform currently has running |
| `endpoints [har\|dir]` | discover the live API from a DevTools capture, and cross-check it against the endpoints this provider relies on |

On the `generic` provider these report that there is no platform channel rather
than pretending to act.

`endpoints` exists because HTB publishes no usable API reference: the paths come
from the same HAR as the token. It prints what a capture contains, which of the
relied-on endpoints appear in it, and which are still unverified. See
[roadmap.md](roadmap.md) for what the last audit found.

### `redcat attach [target]`
The live board: budget, surfaces, findings, critic, and a centre pane streaming the
run itself — the model's prose, every tool call with its arguments, every result,
and every guard verdict, oldest at the top and newest at the bottom. `t` swaps that
pane for the classified event rows, where `j/k` select and `e` opens an event's full
output. In the stream, `j/k` scroll back through history. Other keys are unchanged.

Without a terminal — or with `--follow` — the same stream prints as plain lines, so
`redcat attach | grep` works. `--brief` caps each field at 160 characters and says
how much it dropped; `--no-thinking` leaves the model's thinking out.

The transcript comes from `logs/session_*.log` (the launcher's stream-json) and the
verdicts from `logs/events.jsonl`; a relaunch is followed into the next attempt's
log. See [quick_usage.md](quick_usage.md#4-watch-it) for the full key list.

### `redcat hypothesis [target] [--open|--focus|--refute|--confirm|--park|--reopen ID]`
The board. With no transition it lists every hypothesis with its state and the
spend the guard enforces. One transition per call:

```bash
redcat hypothesis --open H9 --claim "8443 is an OpenVPN server in tls-crypt mode"
redcat hypothesis --focus H9
redcat hypothesis --refute H9 --because "a keyed server drops a plain hard-reset"
redcat hypothesis --park H9 --missing "a credential for the 10.8.0.0/24 side"
redcat hypothesis --confirm H9 --evidence 412,418
redcat hypothesis --reopen H9 --because "a second instance answers on UDP"
```

`--claim` is required to open, and each closing transition requires its reason:
a refutation needs what the result showed, a park needs the capability you lack,
a confirmation needs evidence event ids. A transition on an id that was never
opened is refused — the budget is keyed to that id, so an id you can invent is
not a budget. `hypotheses.md` is regenerated from this and is overwritten.

### `redcat run <target> --fresh`
Attempt a target as if it had never been seen. Three doors have to close for that
to be true, and `--fresh` closes all of them: the run directory is moved aside,
the kickoff withholds any prior engagement's world model, recall drops every
engagement against the SAME machine from its corpus, and a read of another
engagement's target directory is refused while the run lasts. It also kills the
`rc_<target>_*` tmux sessions first, because those are named per target and a
fresh run would otherwise inherit the last one's — scrollback, running jobs and a
working directory that may no longer exist.

Use it when the question is whether the HARNESS improved. Without it a second
attempt inherits the first one's conclusions and the comparison measures nothing.

### `redcat status [target]`
One-shot: target, profile, objective progress, budget, evidence quality, debate
state, gating metrics, surface summary.

### `redcat status --gaps [target]`
Also available as `redcat gaps`. Per-surface calls / conclusive wins / refutations / inconclusive results, which
surfaces had effort without ever reaching a verdict, and which labels were never
touched.

### `redcat halt [target]` / `redcat resume [target]`
Operator kill switch, enforced by the hook on the next tool call.

### `redcat critic [target] [--once]`
Runs the critic loop in the foreground. Normally a sidecar; use `--once` for a
single review.

With no `target`, every command above uses the most recently modified target
directory. A name may be a target name, an engagement name, or a path; if several
match, the most recent is used and the others are reported.

---

## Results

### `redcat findings [target] [--add ...]`
Without `--add`, lists findings. With `--add`:

| option | notes |
|---|---|
| `--type` | free text, e.g. `sqli`, `credential-reuse` |
| `--title` | one line |
| `--detail` | body text |
| `--target-host`, `--surface` | where it lives |
| `--severity` | `info\|low\|medium\|high\|critical` |
| `--confidence` | `suspected\|likely\|confirmed` |
| `--evidence` | **required** — comma-separated event seq numbers |
| `--repro` | the command that reproduces it |
| `--verified-by` | who or what confirmed it |
| `--remediation` | the fix |
| `--id` | override the generated id |

### `redcat report [target] [--out path]`
Renders `report.md`: authorization, scope, outcome against the objective, each
finding with its evidence events resolved to timestamps and commands, artifacts
left on target hosts, and how to reproduce from the log.

### `redcat cleanup [target]`
Lists every file the agent wrote to a target host, with a suggested removal
command. Derived from `artifact.written` events, so it needs no extra
instrumentation.

### `redcat recall <query...> [--limit N]`
Full-text search across **all** past engagements' indexed evidence. Returns the
conclusive results first with the exact commands that produced them.

### `redcat learn [target]`
Writes proposals to `var/proposals/<engagement>-<target>-<stamp>.{md,json}`:
recipe candidates (only where a mechanically-failed command later succeeded),
surface-label gaps, and findings to carry forward. Nothing is applied.

### `redcat prune [target] [--keep-days N] [--yes]`
Reports how much stored output could be dropped. Without `--yes` it is a dry run.
Anything referenced by a finding, or classified conclusive, is never removed.

### `redcat reindex [target]`
Rebuilds `logs/index.db` from `logs/events.jsonl`. The index is derived; deleting
it loses nothing.

### `redcat config prompt` / `redcat config snapshot`
`prompt` prints the mode, the core file, the replace-mode harness supplement and
the pinned CLI version. `snapshot` explains why Claude Code's default system
prompt cannot be captured locally and what replace mode does instead. Both are
also reachable as `redcat prompt [show|snapshot]`.

---

## The target directory

```
var/engagements/<engagement>/
  engagement.toml        scope, authorization, rules, objective  (operator-owned)
  targets/<target>/
    config.json          the FROZEN configuration this run uses
    target.env           resolved target facts, incl. tun_dev / tun_ip / tun_gw
                         (which interface reaches the target, and the address it
                          sees us as — bind handlers there, not 0.0.0.0)
    worldmodel.md        verified facts + the privilege map
    hypotheses.md        the board, generated by `redcat hypothesis` (do not edit)
    journal.md           append-only decision trail
    recall.md            precedent from prior engagements
    status.md            periodic snapshot
    critic.md            the critic's latest questions
    target_health.md     UP / DOWN / MOVED
    report.md            the deliverable
    flags.txt            captured proof values
    logs/
      events.jsonl       append-only truth: every action and its outcome class
      index.db           derived sqlite index (rebuildable)
      state.json         the single coordination object
      debate.md          debate transcript
      kickoff.txt        the launch prompt actually used
      system_prompt.txt  the operator core actually used
      session_*.log      raw solver output per attempt
    blobs/               content-addressed tool output, deduped
    recon/ enum/ loot/ exploit/ research/ reversing/ notes/ tools/ bin/ tmp/
```

## Troubleshooting

| symptom | cause and fix |
|---|---|
| `NOT READY — n blocker(s)` | `redcat doctor` names each one with its fix |
| run aborts with "the hook never executed" | `redcat doctor --fix`, then re-run. Nothing was logged or enforced, so the abort is correct |
| `[hook] WARNING: no frozen config.json` | the process is not inside a target dir made by `redcat run` |
| every command blocked as out of scope | `[scope].allow` is empty or wrong in `engagement.toml` |
| `SCOPE CANNOT BE VERIFIED` | the destination is not in the command text. Name targets as a literal IP or FQDN instead of `-iL file`, a placeholder, or a decoded command — see [safety.md](safety.md) |
| `NO AUTHORIZATION RECORD` | fill `client`, `authorized_by`, `window.end` |
| HTB name will not resolve | drop a fresh logged-in HAR into `var/har/`; `redcat doctor` shows token state |
| `SCOPE CANNOT BE VERIFIED` on a listener you bound correctly | fixed: your own address on the link is exempt. If it recurs, the address in the command is not the one in `target.env` — check `redcat status` |
| a handler is up but nothing connects | check which interface it bound. `ss -lntp` shows the address, not just the port; `0.0.0.0:4444` with two tunnels up can take the callback on the wrong link |
| `termios.error: Inappropriate ioctl for device` | no controlling terminal. The tool is fine — launch it in tmux. Classified `inconclusive / no-pty`, never a refuted vector |
| privileged commands hang | put `SUDO_PASS` in `.env`, or export your own `SUDO_ASKPASS` before launching — either way an askpass is used, so the password never reaches argv or a log — or give the account NOPASSWD sudo |
| target unreachable | pass `--lab machine` or `--lab prolab` so the launcher picks the matching profile from `htb.vpn_dir`, or name one explicitly in `[network].vpn` (or `HTB_OVPN` in `.env`). It brings that profile up **alongside** whatever is already connected and never disconnects a tunnel, because another engagement may own it. If the target still routes through a tunnel whose gateway says host-unreachable, you are on the wrong lab or region and the launcher says so rather than burning the run |
| Pro Lab support | not implemented; the open questions are in [roadmap.md](roadmap.md) |
| solver ignores the critic | it cannot: a debate blocks target actions. Check `redcat status` for debate state |
| run dir very large | `redcat prune --yes` |
