# r3dc4t-AutoAgent

`redcat5` — fifth generation of the redcat lineage.

An autonomous red-team operator harness. The engine is Claude Code headless; this
folder is the infrastructure that makes it reason from evidence, keeps it inside
the engagement's scope, and turns everything it does into a queryable record.

Authorized engagements and labs only. The solver runs with
`--dangerously-skip-permissions`, so it executes commands with no confirmation
step — `core/hook.py` is the only control between the model and the network.
Read "Safety" before pointing it at anything.

## What makes it different from a prompt plus a loop

- **Evidence, not narration.** A hook records every command and its full result
  independently of the model, classifies each result at write time as
  `conclusive_success | conclusive_failure | inconclusive(reason)`, and indexes it
  in sqlite. "Did the mechanism actually answer?" becomes a column, so the rule
  "conclusiveness, not effort, decides when to stop" is enforceable rather than
  advisory.
- **Scope is mechanical.** Hosts outside `engagement.toml` are blocked before a
  packet leaves the box, in compound commands too.
- **One brake.** Nine signals, one `decide()`. 36 replay cases cover it with no
  model, no network and no target.
- **Thinking tools, not playbooks.** The prompt carries reasoning obligations; one
  routing skill points at facts, probes and mechanics. There are no attack
  procedures anywhere, deliberately — procedure is what the agent must derive.
- **It hands over.** Everything operator-specific is in `var/`. `redcat doctor`
  probes every declared dependency and tells a new user exactly what is missing.

## Quick start (a fresh machine)

```bash
redcat init            # .env (0600) + claude setup-token + dirs
redcat doctor          # probes every dependency; READY means no blockers
redcat fetch           # pinned wordlists/refs into var/data (optional)

redcat new acme-internal --scope 10.0.0.0/24 '*.acme.local'
$EDITOR var/engagements/acme-internal/engagement.toml   # authorization + scope
redcat --profile pentest-internal run 10.0.0.15 --engagement acme-internal
```

Lab:

```bash
redcat --profile htb-box    run Blizzard        # HTB resolve/spawn/submit
redcat --profile htb-insane run Blizzard        # same loop, larger budget
```

Auth is `claude setup-token` (subscription OAuth) in `.env`. Never set
`ANTHROPIC_API_KEY` — it would override OAuth and bill per token; the launcher
unsets it.

HTB's lab token is hands-off: drop a DevTools HAR from a logged-in
`app.hackthebox.com` into `var/har/` and redcat extracts, verifies and caches it
to `var/state/htb_token`. Nothing ever machine-writes `.env`.

## Watching and steering

```bash
redcat attach          # live board (curses, one screen, stdlib only)
redcat status          # objective, budget, evidence quality, surfaces, debate
redcat gaps            # per-surface effort AND whether it reached a verdict
redcat recall nginx    # what prior engagements PROVED about this tech
redcat halt            # kill switch: every tool call blocks
redcat resume
redcat findings        # evidence-backed only
redcat report          # the deliverable
redcat cleanup         # what you wrote to their hosts, and how to remove it
redcat learn           # propose recipes/labels from this run (never applies)
redcat prune --yes     # drop noise blobs; evidence is always kept
```

`redcat attach` keys: `j/k` move, `e` full output of the selected event, `f`
filter by surface, `p` halt/resume, `r` reindex, `g` gaps, `n` inject an operator
note into the journal and the event log. The note key is the cheapest accuracy
lever here: a human reading the board can redirect in five seconds what the critic
needs a tick to half-detect.

A run starts two sidecars in tmux: `<prefix>_critic` (the single reviewer) and
`<prefix>_watch` (flag submission, target health, status snapshots).

## The system prompt

`prompt.mode = "append"` (default) adds `prompt/system.md` to Claude Code's
defaults. `"replace"` discards them.

Claude Code's default system prompt **cannot be read locally** — it is absent from
`--output-format stream-json`, from `--debug` and from the session transcript, and
`--system-prompt-snapshot on` records it server-side only (verified on CLI
2.1.326). A replacement therefore cannot fork the original; it has to restate what
it drops, which is `prompt/harness.md` (tool conventions, result semantics, hook
messages). Replace mode will not start without that file and an explicit
`prompt.replace_acknowledged = true`, because the trade is real and not yet
eval-validated.

## Configuration

One documented file: `config/defaults.toml` (86 keys, every one with a comment).
Profiles in `config/profiles/` layer on top. `.env` holds secrets and nothing
else. Resolution is `defaults -> profile -> REDCAT_* env -> CLI flag`, frozen to
`<target>/config.json` at launch, and **every process reads that file** rather
than the environment.

```bash
redcat config check    # types, ranges, required secrets, prompt baseline
redcat config --diff   # effective vs default
```

## Safety

Permissions are bypassed, so the hook enforces, in this order: operator halt,
authorization record, self-protection (the agent cannot edit its own config,
prompt, hook or agents), secret reads, destructive commands on the attack host,
destructive actions against the target, outbound data transfer, scope, the debate
block, then the anti-grind budget. Safety checks fail closed; accounting checks
fail open, so a counter bug cannot stop a legitimate engagement.

Every pentest profile requires `client`, `authorized_by` and `window.end` in
`engagement.toml` or the run refuses to start. That gate is what makes this safe
to hand to someone else.

Files written to target hosts are tracked so `redcat cleanup` can produce the
removal list. Credentials never go on a command line — the hook logs it.

## Layout

```
bin/redcat            one CLI
redcat/               config, events, index, classify, scope, decide, state,
                      engagement, objective, recall, report, cleanup, doctor
core/hook.py          force-logging + the only enforcement point
core/run_loop.sh      resilient launch loop (overflow, hang, usage limit)
prompt/system.md      the operator core (~9 KB)
prompt/roles/critic.md  the single reviewer, Socratic by contract
.claude/skills/redcat/  one routing skill -> reference / probes / recipes
.claude/agents/       researcher, recon-analyst, exploit-dev, verifier, reverser
providers/            htb.py (HAR + labs API), generic.py
config/               defaults.toml, toolchain.toml, surfaces.toml, profiles/
eval/                 selftest.sh + replay suites (no model, no network)
var/                  gitignored: engagements, blobs, data, state, har
```

## Tests

```bash
eval/selftest.sh                    # 38 wiring invariants
python3 eval/replay/test_decide.py  # 36 enforcement cases
python3 eval/replay/test_classify.py # 13 classification cases
```

Each check exists because its absence was a real failure in the predecessor.

## Handing it to someone else

Give them the repo without `var/` — it holds client data, credentials, VPN
profiles and HARs. They run `redcat init` then `redcat doctor`. `--setting-sources
project` and `--strict-mcp-config` keep a run hermetic, so their machine's
personal skills, memory files and MCP servers cannot change how the agent behaves.
