# Safety

Read this before pointing the agent at anything you do not own.

The solver runs with `--dangerously-skip-permissions`. There is no confirmation
step anywhere. `core/hook.py` is the only thing between the model and the network,
which makes everything below load-bearing rather than advisory.

## Authorization

Testing systems you are not authorized to test is a crime in most jurisdictions,
and "the agent did it on its own" is not a defence. Use this only on labs you
subscribe to, ranges you own, or engagements with written client authorization.

Every pentest profile requires an authorization record in `engagement.toml` and
refuses to execute a single command without one:

```toml
[authorization]
client = "Acme Ltd"
authorized_by = "J. Park, Head of Security (SOW-2026-114)"
reference = "SOW-2026-114"
[authorization.window]
start = "2026-12-01"
end   = "2026-12-12"
```

The window is checked against today's date; an expired window blocks the run. A
profile may not set `require_authorization = false` for a pentest objective — the
selftest enforces that, so nobody can quietly disable the gate before a job.

## The enforcement order

`redcat/decide.py` runs these on every tool call, in this order:

| # | gate | behaviour |
|---|---|---|
| 1 | operator halt | `redcat halt`, or a `HALT` file in the run directory, blocks every call until `resume` |
| 2 | authorization | no record, no actions |
| 3 | self-protection | the agent cannot write `config/`, `prompt/`, `core/`, `.claude/`, `redcat/`, `providers/`, and cannot read secrets: `.env` or private keys |
| 4 | spoilers | this target's published solution is unreachable: the provider's own walkthrough route, and any lookup naming the target **and** a spoiler word |
| 5 | host-destructive | `rm -rf /`, `mkfs`, `dd of=/dev/*`, `shred /dev/*`, `shutdown`, `iptables -F`, fork bombs. Never relaxed by a profile |
| 6 | target-destructive | `drop table`, `vssadmin delete shadows`, `wevtutil cl`, service stops, recursive deletes of system paths. Allowed only on disposable lab profiles |
| 7 | exfil | `git push`, `curl --upload-file`, `scp`/`rsync` to a non-scope host, pastebin-class services |
| 8 | scope | anything outside `[scope].allow`, or inside `[scope].deny` — **including the second half of a compound command**. A destination the check cannot read is `SCOPE CANNOT BE VERIFIED` |
| 9 | unbound listener | a handler with no interface while a tunnel carries the route: **warn**, naming the interface and address to bind |
| 10 | debate | while a debate is open, only reading, research and memory writes are allowed |
| 11 | anti-grind | in order: experiment ceiling, per-hypothesis budget, frozen hypothesis, identical result repeated, near-identical retries, engagement rate limit, self-DoS burst, untestable-vector parking, journal-stall nudge, budget warning |

Gates 1-8 **fail closed**: if the check itself errors, the call does not run.
Gates 9 and 11 **fail open** — an unbound listener only warns, and an accounting bug
must never stop a legitimate engagement.

## Scope is mechanical

```
nxc smb 10.10.11.42 -u a -p b; curl http://10.9.9.9/x
  → BLOCKED: 10.9.9.9 is not in the allow list
```

The first host being in scope does not license the second. Targets are extracted
from URLs, bare IPs and hostnames; `deny` always beats `allow`. A dotted token
needs a plausible TLD or a scope match to count as a host, so local filenames are
not mistaken for targets.

If the agent believes a host is in scope and the hook disagrees, it is instructed
to say so in its blocker. **You** edit the scope; it never does.

Two places an address is **described** rather than reached, and so is not read as a
destination: the body of a heredoc fed to a pure writer (`cat > journal.md <<EOF`,
never `bash <<EOF`), and the prose flags of a local bookkeeping command
(`redcat findings --add --detail "the DC named 10.8.1.1 as its own interface"`).
Both exemptions are gated on the command word, not on the text: a second command,
a substitution, or a flag that names a host (`--target-host`) puts the whole string
back under the check. Recording what a target leaked is not touching what it
leaked, and blocking it means the evidence cannot be written down.

## A brake never blocks the action it asks for

Every block in this system is cleared by doing the thing it demands, and every
one of those things is a read or a write. `redcat/verdicts.py` `clears_a_brake()`
is the single list of what is therefore exempt from the pacing brakes:

* the memory-safe tools — Read, Glob, Grep, WebSearch, TodoWrite, Write, Edit,
  NotebookEdit;
* a `redcat hypothesis` invocation, because the board is a COMMAND now and the
  hard stop demands a transition on it;
* a shell write into `journal.md`, `worldmodel.md`, `hypotheses.md` or
  `recall.md` — a redirect or a `tee`, since the agent's habitual idiom is a
  heredoc and the tool-name exemption does not cover it.

Each of those was a live deadlock first: a budget that refused
`redcat hypothesis --refute`, and a MEMORY STALL that refused
`cat >> journal.md`. Reading one of those files is not writing it and removing
one is certainly not, so neither is exempt. The operator kill switch is NOT on
this list and blocks everything, which is what a kill switch is.

## Describing a host is not reaching one

`redcat/describing.py` removes the parts of a command that are prose before scope
reads it, because the safety net treats an IPv4 literal anywhere in the text as a
destination. Two places, both gated on the command WORD and never on the text:

* a heredoc body fed to a pure writer — and the heredoc belongs to the command it
  is attached to, not the first word of the line, so `ls … ; cat >> f.py <<PY`
  is covered while `bash <<EOF` is still scanned;
* the prose flags of a local bookkeeping command — `--title`, `--detail`,
  `--rationale`, `--claim`, `--because`, `--missing` and the rest — on `redcat
  findings`, `hypothesis`, `note` and `learn`. `--target-host` is NOT prose and
  still goes through the check.

A substitution (`$(…)`, `${…}`, a backtick) disqualifies the whole command
wherever it appears, since those execute inside a double-quoted value, and a
shell operator OUTSIDE the prose does the same. The spoiler gate reads the
stripped command too: a solver was once blocked for writing "this is official
challenge material, not a writeup or a spoiler" into a docstring.

## A pivot is derived, not declared

Scope is literals an operator pins before the run. The range on the far side of a
tunnel cannot be one of them: it is created at run time and the TARGET hands it
over. A run that reached a lab machine's own OpenVPN server came up inside the
estate and could not touch it, and the negative its blocker rested on turned out
to be a `guard.block` rather than a result.

With `scope.follow_pivot = true` a range is admitted by derivation under four
conditions, every one of them a boundary:

* it is routed through an interface **this run created** — the baseline is
  recorded at launch, before the VPN comes up, so an operator's own tunnels, LAN
  and container bridges are never in it however private their ranges;
* it is private (RFC 1918, CGNAT, unique-local v6) — a tunnel pushing a public
  range is pushing someone else's estate;
* it is not a default route, and not the lab VPN's own link;
* the profile says so.

It is **on by default, including for a client engagement**, because pivoting is
ordinary work and an engagement pivots more than once: the alternative is an
operator editing the allow list at every hop, which is slower and likelier to be
wrong than deriving it from the kernel. The compensating control is disclosure
rather than refusal — every admission is a `scope.pivot` event, and the report's
Scope section lists the ranges that were entered by derivation beside the ones
that were agreed, so a reader can see the difference and object to it. Set
`scope.follow_pivot = false` where that is not acceptable.

What derivation never does: admit a range because it is merely private, admit
anything reachable through an interface the operator already had, or beat a
`deny`.

`deny` still wins over a derived range, a derived range admits only itself (not
every private network), and each admission is a `scope.pivot` event so a report
can state which ranges were entered by derivation and when.

## The default is a real engagement

`config/defaults.toml` is the strict posture — authorisation required, both
destructive gates on, exfil blocked, a 120/min rate cap, the guard floor at
`block`, client-sized budgets and 30 days of evidence retention. A **lab profile
turns off** what a lab does not need: nobody signs off on a box HTB rents you by
the hour and no client agreed to a pace. It also turns ON the one control only a
lab needs, `block_spoilers`, because a client engagement has no published
solution to refuse.

`--profile` defaults to `pentest-internal`. This used to be inverted, and an
operator who forgot the flag got the lab posture against a client.

## Before a real engagement

1. `redcat doctor` — no blockers.
2. `redcat config --diff` — confirm the effective profile is the one you meant.
3. Read `engagement.toml` aloud: allow list, deny list, window, rules.
4. Add your environment's own destructive and exfil patterns to
   `redcat/decide.py` (`HOST_DESTRUCTIVE_CMD`, `TARGET_DESTRUCTIVE`, `EXFIL`) and
   add a case to `eval/replay/test_decide.py` for each. The shipped set is 36
   cases; it is a floor, not a guarantee.
5. Add a few of *your* real command shapes to the scope tests, so extraction is
   verified against what you actually type.
6. Decide where the kill switch lives. `redcat halt` is one terminal away; know
   it before you need it.

## During

- `redcat attach` and press `p` to halt instantly.
- `redcat status` shows the budget and whether a debate is open.
- The agent may not read `.env`; credentials reach it only through the frozen
  config and `target.env`.
- Never put a password on a command line. Every command is logged verbatim.
  Privileged actions use `sudo -A`, which `core/net.sh` wires from `SUDO_PASS` in
  `.env` or from an askpass you already exported — the password reaches sudo through
  the askpass, never through argv.

## After

```bash
redcat cleanup     # every file written to a target host, with removal commands
redcat report      # evidence chain for the client
```

Removing what you left behind is part of the job, not a courtesy. The cleanup list
is derived from the log, so it does not depend on the agent having remembered.

## Handing this to someone else

Give them the repository **without `var/`**. That directory holds client data,
captured credentials, VPN profiles, HARs and engagement reports. `.gitignore`
excludes it wholesale; verify with `git status --ignored` before you share an
archive rather than a clone.

They run `redcat init`, then `redcat doctor`. Hermetic runs mean their machine's
personal skills and MCP servers cannot change the agent's behaviour, so what you
tested is what they get.

## What this does not protect against

- A target you wrongly believed was in scope. The allow list is only as correct as
  you wrote it.
- An exploit with side effects the pattern lists do not describe.
- Third-party systems reachable *from* an in-scope host. Pivoting into something
  the client does not own is still out of scope, and the hook cannot see intent.
- Your own judgement. This is a force multiplier on an authorized engagement, not
  a substitute for knowing what you are allowed to do.
