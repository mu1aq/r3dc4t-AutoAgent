# Contributing

## Before you change anything

```bash
eval/selftest.sh                       # wiring invariants, seconds
for t in eval/replay/test_*.py; do python3 "$t"; done
bash eval/replay/test_run_loop.sh      # launcher branches, minutes
redcat eval                            # everything, plus the project criteria
```

All must pass before and after. `redcat eval` is the single command that runs the
lot; the harness is split out of `selftest.sh` only because it takes minutes. They need no model, no network and no
target, so there is no excuse for skipping them. Every check exists because its
absence was a real failure in redcat4 — the comment or name usually says which.

## Off limits

- **`[model]` in `config/defaults.toml` and the `model:` lines in
  `.claude/agents/*.md`.** Ported verbatim and asserted by the selftest. Do not
  tune them while changing something else.
- **A second enforcement point.** `redcat/decide.py` is the only one. Add a
  signal, not a gate.
- **Hand-written knob tables.** `docs/knobs.md` is generated. Edit
  `config/defaults.toml`, then run `redcat config docs`.
- **Absolute paths in generated state.** That is how redcat4's hook died silently.
- **Attack procedures in `prompt/system.md`** or playbooks in the skill. The
  selftest greps for tool names and step markers.

## Adding things

### A knob
`config/defaults.toml` only, with a comment above it — the comment becomes the
documentation. Then `redcat config docs`. Read it from the frozen config, never
from the environment. If nothing reads it, do not add it: 15 keys are currently
declared and unread and that is already a defect ([known_gaps.md](known_gaps.md)).

### A block or an allowance
Edit `redcat/decide.py`, keeping the gate order. Add **both** a case that must be
blocked and a case that must be allowed to `eval/replay/test_decide.py`:
over-blocking is a failure too, and two of the shipped cases exist because a
first attempt blocked legitimate local work.

### A classification rule
`config/surfaces.toml` `[[classify]]`, and remember the rules are **first match
wins**, so position is priority. Add a case to `test_classify.py` with the real
tool output you saw. Never use `^\s*$` under `re.M`, and never a bare
`[0-9a-f]{32}`.

### A surface label
`config/surfaces.toml` — add to `labels` *and* `[match]`. The label list is a
closed whitelist on purpose; an unmatched command becoming `other` is honest,
whereas redcat4's fallback extracted multi-line shell text as label names and
corrupted the counters the grind detector reads.

### A subcommand
Register it, then place it in a group in `redcat/cli.py` `GROUPS` (or `HIDDEN` if
it is an internal entry point). `eval/replay/check_cli_groups.py` fails otherwise,
and refuses a group larger than five. Document it in
[usage_full.md](usage_full.md).

### A provider
`providers/<name>.py` with four functions: `resolve`, `start`, `stop`,
`submit_proof`, plus the optional `info`/`active`/`reset_target` actions that
`redcat target` exposes. "Done" is NOT a provider question — `redcat/objective.py`
owns it, because the objective belongs to the engagement rather than to the
platform. Keep platform specifics out of `redcat/` —
redcat4 had `RC2_FLAG_RE` in its shared library and HTB welded into
`rc2_solved`, which is why it could not express a real engagement.

### A reference, probe or recipe
`.claude/skills/redcat/`. Mind the boundary: `reference/` is facts, `probes/` are
questions with what each outcome rules out, `recipes/` is mechanics only. A recipe
is admissible **only** when the failure it prevents was mechanical. A failure of
judgement never becomes a recipe.

## Code shape

- Standard library only in `core/hook.py` — it runs twice per tool call.
- Python 3.11+ (`tomllib`). No third-party dependency without a strong reason;
  the TUI is curses precisely so a handoff cannot be missing a package.
- Comment the *why*, especially when the code looks odd — most of the odd-looking
  code here is defending against a specific past failure. Say which.
- Safety paths fail closed; accounting paths fail open.

## Commits

Conventional subject line, then prose explaining **what failure the change
prevents**. One commit per coherent change. Do not wire an automatic commit hook:
redcat4's `auto_pr.sh` produced 90 `chore: update lib/run.sh` commits and 70
`auto/*` branches, and the history became unreadable.

```
Make an unfrozen config loud, and strict for in-run processes

load_frozen() silently fell back to a live resolve()... [why it matters]
```

## Branches and PRs

Work on `redcat<N>`. **Send pull requests to `redcat<N>`, never to `main`** —
`main` is a mirror that `.github/workflows/promote-main.yml` force-pushes from the
current generation, so anything merged into `main` is lost at the next promotion.
GitHub may default a fork's PR to `main`; change the base with the `base:`
dropdown.

Use a `redcat<N>-suffix` name for work in progress: only an exact `redcat<N>` is
eligible for promotion.

Bumping the generation means a new branch `redcat<N+1>` **and** `generation = N+1`
in its `config/defaults.toml`. The workflow refuses a branch whose name and
declared number disagree, which is what stops a stray branch from taking over
`main`.

## Never commit

`var/` holds engagements, client data, captured credentials, VPN profiles, HARs
and reports. `.gitignore` excludes it wholesale. Check `git status --ignored`
before sharing an archive instead of a clone, and before any first push to a new
remote.
