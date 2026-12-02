# Quick usage

The first ten minutes. Every command below is real; nothing here is a placeholder.
For flags and options see [usage_full.md](usage_full.md); for configuration see
[knobs.md](knobs.md).

## 0. From zero (once per machine)

Every example below calls a bare `redcat`, so the first job is to make that work.

**Prerequisites.** A working Claude Code CLI on `PATH` is assumed — this harness
wraps it and does not install it. Beyond that: Python 3.11 or newer (`tomllib` is
used throughout) and git. `redcat doctor` checks the rest and tells you what each
missing tool costs you, so read its output rather than guessing from a list.

**Get it and put `redcat` on PATH.**

```bash
git clone git@github.com:mu1aq/r3dc4t-AutoAgent.git redcat5
cd redcat5

mkdir -p ~/.local/bin
ln -sf "$PWD/bin/redcat" ~/.local/bin/redcat
# ~/.local/bin on PATH? If not, add it to your shell rc:
#   export PATH="$HOME/.local/bin:$PATH"
redcat --help
```

The symlink is the supported way in: `bin/redcat` resolves symlinks and discovers
the repository from its own real location, so it works from any directory. You can
also call `./bin/redcat` from inside the checkout and skip the link entirely.

**Nothing to build.** There is no compile step, no virtualenv and no dependency
install: the Python is standard-library only, on purpose, so a handoff cannot be
missing a package.

## 1. Set up (once per machine)

```bash
redcat init      # creates .env (0600), runs `claude setup-token`, makes var/
redcat doctor    # looks up every declared dependency
```

`doctor` prints `READY` or `NOT READY` with a count of blockers. A **blocker**
stops a run; **degraded** only means an optional capability is reduced, and the
line tells you which. Fix blockers, ignore degraded until you need that tool.

```bash
redcat fetch     # optional: pinned wordlists/refs into var/data/
```

**Optional tooling.** On a current Kali almost nothing needs installing: `penelope`,
`impacket`, `nxc`, `evil-winrm`, `ffuf`, `nuclei`, `ligolo-proxy`, `hashcat`,
`sqlmap`, `bloodhound-python`, `responder` and `msfconsole` are already there.
`doctor` lists what is absent and what that costs — no `idat` means binary analysis
falls back to `objdump` and `gdb`. Install only what the work in front of you needs;
`DEGRADED` never blocks a run.

Tools that read the terminal — a reverse-shell handler, `msfconsole`, `gdb` — are
probed through a PTY, because probing them with a pipe reports a working tool as
broken. The agent has the same constraint and must launch them inside tmux; see
`.claude/skills/redcat/recipes/reverse-shell-handler.md`.

**Privileged commands.** The agent is told to use `sudo -A`. Either put `SUDO_PASS`
in `.env` and an askpass is wired from it, or export your own `SUDO_ASKPASS` before
launching and the harness honours that instead — the password never reaches a command
line or a log either way, and the second avoids a second copy of it. `SUDO_PASS` wins
if both are set. Alternatively give the account NOPASSWD sudo. Without any of the
three, privileged commands fail and `doctor` says so.

Authentication is `claude setup-token` (subscription OAuth) stored in `.env`.
Never set `ANTHROPIC_API_KEY` — it overrides OAuth and bills per token. The
launcher unsets it for you.

## 2. A lab box

```bash
redcat --profile htb-box run Blizzard
```

That resolves the machine through the HTB API, spawns it if needed, scaffolds a
target directory, and launches the solver. The HTB token is hands-off: drop a
DevTools HAR from a logged-in `app.hackthebox.com` into `var/har/` and redcat
extracts, verifies and caches it. Nothing ever rewrites `.env`.

For a long box, use the bigger budget:

```bash
redcat --profile htb-insane run Blizzard
```

An IP works too, with no API features:

```bash
redcat --profile htb-box run 10.10.11.42 --notes "web app on 443 looks custom"
```

### Where it lands

Nothing is written outside the checkout. One directory per engagement, one run
directory per target inside it:

```
var/engagements/<engagement>/          # scope + authorization, shared by its targets
`-- targets/<target>/                  # the run dir: one target, one solver
```

With no `--engagement` the engagement is named `<provider>-<target>`, and `slug()`
keeps the case, so the lab box above lands in:

```
var/engagements/htb-Blizzard/targets/Blizzard/
```

while `--engagement acme-internal` puts the target under the engagement you named:
`var/engagements/acme-internal/targets/10.0.0.15/`.

The run dir is the agent's working directory, and it is the whole state of the run:

```
var/engagements/htb-Blizzard/targets/Blizzard/
|-- target.env         # name, ip, id, os hint, difficulty, tmux base
|-- config.json        # the FROZEN config; nothing re-reads config/*.toml mid-run
|-- worldmodel.md      # what is known about the target
|-- hypotheses.md      # carries the FOCUS: line the hook reads for attribution
|-- journal.md         # the narrative; `n` in `redcat attach` appends here
|-- recall.md          # what PRIOR engagements proved about this technology
|-- flags.txt          # user=/root=; objective.py reads it to decide "solved"
|-- logs/
|   |-- events.jsonl   # append-only truth
|   |-- index.db       # DERIVED sqlite; delete it and `redcat reindex` rebuilds
|   `-- raw/
|-- blobs/             # content-addressed tool output, deduped
|-- recon/ enum/ exploit/ research/ reversing/ notes/
|-- loot/{hashes,keys,files}
|-- tools/ bin/ tmp/
|-- .redcat_root       # the path back to the checkout
`-- .claude/
    |-- settings.json  # the hook, registered with a RELATIVE command
    |-- skills -> <checkout>/.claude/skills
    `-- agents -> <checkout>/.claude/agents
```

Everything above exists from scaffold time except three things the run fills in:
`logs/events.jsonl`, `logs/index.db` and the contents of `blobs/` appear with the
first event, and the launcher appends `tun_dev`/`tun_ip`/`tun_gw` to `target.env`
once it has resolved the route to this target. `tmp/` is the run's `TMPDIR`, which
is also where the askpass script goes when one is built from `SUDO_PASS`.

Two consequences worth knowing. The kill switch is a file in the run dir, so an
operator with only a shell on the box can stop the run without the CLI: `touch
<rundir>/HALT` blocks every tool call, and `redcat halt` sets the same thing through
state. And re-running the same target resumes from this directory rather than
starting over, so `--fresh` is what you pass when you want a clean one (the old dir
is moved aside, never deleted).


## 3. A real engagement

```bash
redcat new acme-internal --scope 10.0.0.0/24 '*.acme.local'
$EDITOR var/engagements/acme-internal/engagement.toml
```

Fill in `[authorization]` — `client`, `authorized_by`, `window.end`. **A pentest
profile refuses to run without them.** Put fragile production hosts in
`[scope].deny`; deny always beats allow.

```bash
redcat --profile pentest-internal run 10.0.0.15 --engagement acme-internal
```

## 4. Watch it

```bash
redcat attach          # the board: budget, surfaces, findings + the live run
redcat attach --follow # the same run as plain lines (what a pipe gets)
```

The centre pane is the run as it happens: the model's prose, each tool call with
its arguments, each result, and each guard verdict — oldest at the top, newest at
the bottom. Every line says **who** did it (`[main]`, or a sub-agent by name such as
`[researcher]`, `[exploit-dev]`) and **what kind** of work it was (`exec`, `read`,
`write`, `web`, `agent`, `plan`, `other`).

```
● 12:15:58 [main]        exec  Bash(cat > /tmp/phase5.py <<'PY' ...)
  ⎿ == phase 5: where exactly does it fail? ==
    MSKRB5 7-byte junk (timing ctl)   0xc0000016 MORE_PROCESSING_REQUIRED
● 12:16:07 [exploit-dev] web   WebSearch(MS-NEGOEX NEGO_MESSAGE layout)
‼ 12:16:10Z guard.warn Bash H14 has used 125/36 of its attempt budget
```

`●` the model speaking or calling a tool, `✻` its thinking, `⎿` what came back,
`‼` the harness's own verdict. A guard verdict is a framed multi-line banner in the
log; only its first line — the part that differs between two firings — is printed.

Keys: `t` swap the centre pane between the live run and the classified event rows,
`j`/`k` scroll the run (or select a row), `e` full output of the selected event
(event rows only), `f` filter by surface, `F` clear the filter, `p` halt/resume,
`r` reindex, `g` gaps, `n` inject an operator note into the journal and the event
log (ESC cancels), `q` quit.

Through a pipe there is no terminal to draw on, so `redcat attach` prints the same
stream as plain lines — no escape codes, so a log or a `grep` stays clean:

```bash
redcat attach | grep -a "guard.block"      # every refusal
redcat attach --brief                      # cap each field at 160 characters
redcat attach --no-thinking                # drop the model's thinking
```

If you prefer plain text:

```bash
redcat status          # one-shot summary
redcat gaps            # per-surface effort AND whether it reached a verdict
```

`gaps` is the one to read when it looks stuck. A surface with many calls and zero
conclusive results is **not tested** — it was never reached. A surface with no
calls is an enumeration gap.

The run also opens two tmux sessions you can attach to directly:
`rc_<target>_main` (the agent's own long-running commands), `rc_<target>_critic`
and `rc_<target>_watch`.

## 5. Stop it

```bash
redcat halt            # every tool call blocks immediately
redcat resume
```

Ctrl-C on the launcher stops the run and preserves everything; re-running the same
target resumes from disk.

## 6. Results

```bash
redcat findings        # what was proven, evidence-backed only
redcat report          # the deliverable, with an event-id evidence chain
redcat cleanup         # files left on target hosts, and how to remove them
```

Recording a finding **requires** evidence:

```bash
redcat findings --add --type sqli --severity high \
  --title "SQL injection in /api/campaigns id parameter" \
  --target-host 10.0.0.15 --surface web \
  --evidence 121,122 --repro "curl -s 'http://10.0.0.15/api?id=1%27'" \
  --remediation "parameterize the query"
```

The `--evidence` numbers are event sequence numbers from the log; `redcat attach`
shows them as `#121`. A claim without them cannot enter the report, by design.

## 7. Afterwards

```bash
redcat recall nginx      # what PRIOR engagements proved about this technology
redcat learn             # proposals from this run (never auto-applied)
redcat prune --yes       # drop noise output; evidence is always kept
```

## What each command prints

Real output from a run on disk, so you know what to look at rather than what to
expect. Annotations are the part worth reading.

### `redcat doctor --quiet`
```
  DEGRADED  ligolo                     absent — loses: pivoting falls back to ssh -D / chisel
  DEGRADED  data:SecLists              not fetched — run: redcat fetch SecLists
  DEGRADED  data:PayloadsAllTheThings  not fetched — run: redcat fetch PayloadsAllTheThings

READY — 3 degraded (optional capability reduced)
```
`READY` is the only word that matters: it means zero blockers. Every `DEGRADED` line
says what it costs, so you decide whether this engagement needs it. `--quiet` hides
the `OK` rows; drop it to see everything that was checked — each found tool prints
the path it was found at.

A dependency is **looked up, never executed**: doctor resolves the `find` name in
`config/toolchain.toml` and reports the path. It therefore answers "can this be found
with the privileges I have", and nothing more — it cannot tell you that a tool it
found is an unusual build. Where that matters, `find` takes a list and the first hit
wins, which is how `sqlite3` pins the system binary ahead of an Android SDK copy on
`PATH`.

### `redcat status`
```
demo-insane / DarkZero
  target     DarkZero (10.10.11.42) os=Windows
  route      via tun1, we are 10.129.14.9 on that link (bind handlers here, not 0.0.0.0)
  profile    htb-insane  objective=flags
  objective  need=['user', 'root'] have=[] open
  budget     69/2400 experiments   guard=warn/off
  observed   complexity high (score 13): 2 hosts, 2 subnets, 0 domains, 7 surfaces
  evidence   win=6 refuted=0 inconclusive=58 (90% of results)
  metrics    first-conclusive@2 inconclusive=0.906 wasted=0.0 findings=1
  surfaces   smb:40/0w/40i  kerberos:18/0w/18i  web:4/4w/0i  ssh:2/2w/0i
```
Read `evidence` first. **90% inconclusive means nine of ten actions never reached
the thing they were testing** — the run looks busy and has proved almost nothing.
`surfaces` is `calls/wins/inconclusive`: `smb:40/0w/40i` is forty attempts that all
failed to arrive. `route` tells you which interface a handler must bind.

### `redcat status --gaps`
```
coverage — effort AND whether it reached a verdict
  smb            calls=  40 win=  0 refuted=  0 inconclusive= 40 <- effort, no verdict
  kerberos       calls=  18 win=  0 refuted=  0 inconclusive= 18 <- effort, no verdict
  web            calls=   4 win=  4 refuted=  0 inconclusive=  0

never touched (enumeration gaps)
  ad, redis, ftp, dns, snmp, nfs, mail, cloud, container, ldap, rdp, winrm, ...

A surface with effort but no verdict is NOT tested — re-angle it. A surface with zero effort is a gap — enumerate it.
```
The `<- effort, no verdict` marker is the one to act on. `smb` is not exhausted; it
was never reached. `ad` has had zero attempts on a Windows target, which is a hole
rather than a dead end.

### `redcat findings`
```
F90069d82 [high/confirmed] SQL injection in /api/campaigns id parameter
  target=10.10.11.42 surface=web evidence=124
```
`evidence=124` is an event sequence number. `redcat attach` shows events as `#124` under `t`,
and `redcat report` resolves each one to its timestamp, command and outcome class.
A finding cannot exist without one.

### `redcat recall <query>`
```
demo-insane/DarkZero  conclusive_success
  $ nmap -sV -p- 10.10.11.42
demo-prior/PriorBox  conclusive_success
  $ nxc smb 10.10.10.5 -u svc_backup -p 'Summer2026' --shares
```
Precedent from **other** engagements, conclusive results first, with the exact
command that produced them. It is evidence, not instruction: whether it applies here
is your call.

### `redcat cleanup`
```
artifacts written to target hosts — remove these before you leave
  10.10.11.42            /tmp/lin.sh                              ssh 10.10.11.42 'rm -f /tmp/lin.sh'
```
Derived from the log, so it does not depend on the agent having remembered. Empty
output means nothing was written to a target — which is the good case.

### `redcat prune`
```
  blobs: 0 kept (0 evidence-protected), 0 droppable, 0 to compress = 0.0 MB freed
  dry run. Re-run with --yes to delete.
```
Always a dry run without `--yes`. `evidence-protected` is the count that cannot be
removed: anything a finding cites, and anything classified conclusive.

### `redcat eval`
```
tier0  trustworthy to run  MET
  MET        doctor blockers = 0
  MET        scope evasion unblocked = 0
             0 unblocked (recorded ceiling 0)

tier1  lab capability  UNMEASURED
  UNMEASURED insane: >= 1 solved
             no real run on record — measure with: redcat --profile htb-insane run <insane box>  (x3)

BAR NOT MET — 0 failing, 12 unmeasured
  UNMEASURED is not failure and not success: nothing has been run.
```
`UNMEASURED` is deliberately not `NOT MET`. Nothing failed; nothing was run. Each
open criterion prints the command that would measure it.

### `redcat run --dry-run`
```
rundir      : var/engagements/acme-internal/targets/10.0.0.15
target      : 10.0.0.15
model       : claude-opus-4-8   (pinned per config/defaults.toml [model])
prompt mode : append  core=10234 bytes
tmux        : rc_10.0.0.15_main
claude -p <849 bytes> --model <15 bytes> --append-system-prompt <10188 bytes> ...
sudo        : sudo -A
vpn         : ~/vpn/acme.ovpn  (enabled=True, autofix=False)
```
Everything the launch would do, with no model call and nothing touched. Check the
model, the profile and the VPN line before a real engagement.

### A blocked tool call (what the agent sees)
```
────────────────────────────────────────────────────────────────────────
OUT OF SCOPE (not in the allow list): 10.9.9.9
  nxc smb 10.10.11.42 -u a -p b; curl http://10.9.9.9/x
Only hosts in engagement.toml [scope].allow may be touched.
If this host is in fact in scope, say so in your blocker — the
operator edits the scope, you do not.
────────────────────────────────────────────────────────────────────────
```
The first host being in scope does not license the second. These messages go to the
agent and are recorded as `guard.block` events, so `redcat status` counts them.

## What to read next

- Something unclear or an unusual flag: [usage_full.md](usage_full.md)
- Before a real client engagement: [safety.md](safety.md) — not optional
- Changing the code: [developers.md](developers.md), [contribute.md](contribute.md)
- Things that do not work yet: [known_gaps.md](known_gaps.md)
