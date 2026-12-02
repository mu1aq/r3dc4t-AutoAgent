# r3dc4t-AutoAgent

`redcat5` — fifth generation of the redcat lineage.

An autonomous red-team operator harness. The engine is Claude Code headless; this
folder supplies the evidence, memory, scope enforcement and measurement that turn
it from a prompt in a loop into something whose conclusions you can check.

**Authorized engagements and labs only.** The solver runs with
`--dangerously-skip-permissions` — commands execute with no confirmation step, and
`core/hook.py` is the only control between the model and the network. Read
[docs/safety.md](docs/safety.md) before pointing it at anything.

## Goal

> A personal penetration-testing agent that works on real authorized engagements,
> not only lab boxes: it reasons from evidence it can be checked against, stays
> inside the scope it was given, and produces a report somebody can act on.

The bar that makes that falsifiable is **solving HTB Insane machines**, and the
thesis is that the harness — not the prompt — is what lifts capability above the
bare model. [docs/goal.md](docs/goal.md) states the success criteria;
`config/goal.toml` holds the checkable form; `redcat eval` scores the project
against it and reports **MET / NOT MET / UNMEASURED** per criterion.

```bash
redcat eval          # which of this project's own criteria are met
```

## Quick start

```bash
redcat init                                   # .env + claude setup-token + var/
redcat doctor                                 # looks up every declared dependency
redcat --profile htb-box run Blizzard         # a lab box
redcat attach                                 # the board: budget, surfaces + the live run
redcat attach --follow                        # the same run as plain lines
redcat report                                 # the deliverable
```

Real engagement:

```bash
redcat new acme-internal --scope 10.0.0.0/24 '*.acme.local'
$EDITOR var/engagements/acme-internal/engagement.toml   # authorization + scope
redcat --profile pentest-internal run 10.0.0.15 --engagement acme-internal
```

## What makes it different

- **Evidence, not narration.** A hook records every command and its full result
  independently of the model, classifies each result at write time as
  `conclusive_success | conclusive_failure | inconclusive(reason)`, and indexes it
  in sqlite. "Did the mechanism actually answer?" is a column, so the rule
  *conclusiveness, not effort, decides when to stop* is enforceable rather than
  advisory.
- **Scope is mechanical.** Hosts outside `engagement.toml` are blocked before a
  packet leaves the box, in compound commands too.
- **One brake.** Nine signals, one `decide()`, 36 offline enforcement cases.
- **Thinking tools, not playbooks.** The prompt carries reasoning obligations;
  one routing skill points at facts, probes and mechanics. No attack procedures
  anywhere, deliberately.
- **It hands over.** Everything operator-specific lives in `var/`, every
  dependency is declared, and `redcat doctor` tells a new user exactly what is
  missing.

## Documentation

| | |
|---|---|
| [goal.md](docs/goal.md) | **what this is for and how you would know it worked** |
| [quick_usage.md](docs/quick_usage.md) | the first ten minutes |
| [usage_full.md](docs/usage_full.md) | every command and flag |
| [knobs.md](docs/knobs.md) | configuration reference (generated) |
| [safety.md](docs/safety.md) | the enforcement model — read before a real engagement |
| [developers.md](docs/developers.md) | architecture, data model, invariants |
| [contribute.md](docs/contribute.md) | tests, conventions, what is off limits |
| [known_gaps.md](docs/known_gaps.md) | **what does not work yet** |
| [roadmap.md](docs/roadmap.md) | open design questions (Pro Labs, setup customisation) |
| [docs.kr/](docs.kr/) | 한글 문서 — goal, quick usage, full usage, safety, developers |

## Branches

Each generation is its own repository with an unrelated history, so:

- **`redcat<N>`** is where that generation lives. **Develop and send PRs here.**
- **`main`** is a read-only, force-pushed **mirror** of the current generation,
  republished by `.github/workflows/promote-main.yml`.

A PR against `main` cannot land: the next promotion overwrites it. Retarget to
`redcat5`.

Clone `main` for the newest code; track `redcat<N>` for a stable history.
`git pull` on `main` refuses across a generation bump because the two trees share
no commits — inherent to unrelated histories, not a fault.

Promotion is deliberately hard to hijack. The workflow does not run in a fork, only
the repository owner's push triggers it, the branch name must match `redcat<N>`
exactly (`redcat5-wip` is ignored), and the branch must **self-declare** its
number — `redcat<N>` is published only if that branch's own
`config/defaults.toml` says `generation = N`. So pushing a branch called
`redcat9` cannot take over `main` without also editing repository content, which
is a reviewable change rather than a branch name.

## Tests

```bash
redcat eval          # every suite, plus this project's own criteria
eval/selftest.sh     # wiring invariants only, seconds
```

No model, no network, no target: enforcement, classification, the debate state
machine, scope evasion, index integrity, the objective, the hypothesis layer,
recall, the guard tiers, and every branch of the launcher — driven by a stub
`claude`. Each check exists because its absence was a real failure in the
predecessor.

## Status

`redcat eval` is the authority. At the last audit:

| tier | | |
|---|---|---|
| 0 | trustworthy to run | **NOT MET** — doctor blockers on a fresh checkout, and 9 of 16 out-of-scope vectors are not blocked |
| 1 | lab capability (the bar) | **UNMEASURED** — no real run exists yet |
| 2 | engagement capability | **UNMEASURED** — no real engagement yet |
| 3 | handoff | partly met; a second operator has not tried it |

Working: evidence pipeline, scope and safety enforcement, the critic and its
blocking debate, the live board, findings and reports, cleanup tracking,
cross-engagement recall, HTB provider with hands-off token refresh.

Not yet: real runs, to replace tier 1's provisional targets with measurements —
the only thing left between the project and a measured bar. The scope gate, VPN
auto-connect, `sudo -A` wiring and the per-hypothesis guard layer are closed; see
[known_gaps.md](docs/known_gaps.md). Pro Labs are deliberately open; see
[roadmap.md](docs/roadmap.md).
