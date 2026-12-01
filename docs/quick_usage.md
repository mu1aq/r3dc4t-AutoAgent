# Quick usage

The first ten minutes. Every command below is real; nothing here is a placeholder.
For flags and options see [usage_full.md](usage_full.md); for configuration see
[knobs.md](knobs.md).

## 0. From zero (once per machine)

Every example below calls a bare `redcat`, so the first job is to make that work.

**Prerequisites.** Python 3.11 or newer (`tomllib` is used throughout), git, and the
Claude Code CLI. `redcat doctor` checks the rest and tells you what each missing
tool costs you, so install it and read its output rather than guessing from a list.

```bash
# Claude Code CLI. config/defaults.toml pins the version it was verified against:
#   claude.cli_version = "2.1.326"
npm i -g @anthropic-ai/claude-code
claude --version
```

A different CLI version is not fatal — `doctor` reports it as `DEGRADED` — but the
system prompt and the flags were verified on the pinned one.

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
redcat doctor    # probes every declared dependency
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
`doctor` lists what is absent and what that costs — no `ida` means binary analysis
falls back to `objdump` and `gdb`. Install only what the work in front of you needs;
`DEGRADED` never blocks a run.

Tools that read the terminal — a reverse-shell handler, `msfconsole`, `gdb` — are
probed through a PTY, because probing them with a pipe reports a working tool as
broken. The agent has the same constraint and must launch them inside tmux; see
`.claude/skills/redcat/recipes/reverse-shell-handler.md`.

**Privileged commands.** The agent is told to use `sudo -A`. Put `SUDO_PASS` in
`.env` and an askpass is wired from it, so the password never reaches a command line
or a log. Alternatively give the account NOPASSWD sudo. Without either, privileged
commands fail and `doctor` says so.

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
redcat attach          # one screen: budget, surfaces, events, findings, critic
```

Keys: `j`/`k` move, `e` full output of the selected event, `f` filter by surface,
`F` clear the filter, `p` halt/resume, `r` reindex, `g` gaps, `n` inject an
operator note into the journal and the event log, `q` quit.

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

## What to read next

- Something unclear or an unusual flag: [usage_full.md](usage_full.md)
- Before a real client engagement: [safety.md](safety.md) — not optional
- Changing the code: [developers.md](developers.md), [contribute.md](contribute.md)
- Things that do not work yet: [known_gaps.md](known_gaps.md)
