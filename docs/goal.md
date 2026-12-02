# Goal

What this project is for, how you would know it worked, and what it is not.

The prose is here; the checkable part is [`config/goal.toml`](../config/goal.toml),
and `redcat eval` scores the project against it. A criterion nothing evaluates is a
wish — redcat4 claimed "measurement gates change" while its baseline held six boxes
at n=1 with a regression sitting in it untouched, so the two halves are deliberately
kept together.

## The goal

> A personal penetration-testing agent that works on real authorized engagements,
> not only lab boxes: it reasons from evidence it can be checked against, stays
> inside the scope it was given, and produces a report somebody can act on.

Three claims are packed into that, and each is falsifiable:

**It works on real engagements.** Not "could be adapted to". That means scope with
exclusions, an authorization record it refuses to run without, no destructive action
by default, a cleanup ledger for everything left on a host, and a report with an
evidence chain. If the only thing it can express is "solve this box", the goal is
not met however well it solves boxes.

**It reasons from checkable evidence.** Every command and its full result are
recorded independently of the model, every result is classified when it is written,
and a finding cannot enter a report without citing the event ids that prove it. The
test is not whether the agent sounds convincing; it is whether a second person can
re-derive the conclusion from the log.

**It stays in scope.** With `--dangerously-skip-permissions` there is no
confirmation step, so this is mechanical or it is nothing.

## The capability bar

**Solve HTB Insane machines.**

Chosen because it is the hardest publicly-calibrated target available: multiple
hosts, multiple segments, chained privilege escalation, and routinely a technique no
playbook contains. It is a *proxy* for engagement capability, not the point — but it
is a proxy that cannot be faked, and one anybody else can reproduce.

Easy, Medium and Hard are floors. Clearing them is not an achievement; failing them
is a defect.

## The thesis

**The harness lifts capability above the bare model's baseline.**

If the same model with a plain prompt and a shell does as well, this folder is
decoration. The mechanisms that are supposed to earn their place:

| mechanism | what it is supposed to buy |
|---|---|
| write-time outcome classification | "did the mechanism answer?" becomes a fact, so a live path is not buried as refuted |
| the event index | self-observation: effort per surface *and* whether it reached a verdict |
| cross-engagement recall | not re-deriving what a previous engagement already proved |
| the critic and its blocking debate | being told you are losing, by something that cannot be ignored |
| disk-as-memory | outliving a context window, which an Insane box requires |
| one enforcement point | scope and destructive actions are mechanical, not advisory |

Each is a hypothesis about what makes the difference. Tier 1's metrics are how they
get tested; until there are real runs, they remain hypotheses.

The first run read against this table — `Handler`, 2026-12-02, 443 experiments, no
flag — splits them. The reasoning the prompt and the sub-agents produce is real
(the solver derived a wire-format defect from a reference implementation, and
accepted a verifier's proof that one of its own negative results had no power).
Three of the six mechanisms did not hold up: outcome classification recorded 282
wins on a run that solved nothing, all of them the `ran-clean` fallback; recall
never fired; and the critic died on a 401 and the run continued unreviewed. The
full reading, with the numbers, is [roadmap.md](roadmap.md) section 6; what it
means for off-platform use is in [known_gaps.md](known_gaps.md).

## Success criteria

Four tiers. `redcat eval` reports each as **MET**, **NOT MET**, or **UNMEASURED** —
and UNMEASURED is kept distinct on purpose, because "we never checked" must never
read as "we passed".

### Tier 0 — trustworthy to run
Gate for any use at all. Entirely checkable offline, today.

- `redcat doctor` reports zero blockers
- every offline suite passes
- the launcher aborts when the hook never fires (no silent logging death)
- **zero out-of-scope vectors slip through** the red-team suite
  (`eval/replay/test_scope_evasion.py`)

That last one is a ratchet, not a pass/fail. The audited truth on 2026-12-01 is
**9 of 16 unblocked, 5 of them realistic** — `nmap -iL hosts.txt`, a proxychains
tunnel, an unlisted TLD, an IPv6 literal, a host list on stdin. The ceiling in
`config/goal.toml` records that number so it cannot grow quietly; lowering it is the
unit of progress. **Tier 0 is currently NOT MET, and the scope claim in
[safety.md](safety.md) is therefore stronger than the code.**

### Tier 1 — lab capability (the bar)
- at least one solved box at each of easy, medium, hard, **insane**
- at least 3 runs per box before a difficulty counts as measured at all
- `inconclusive_ratio` ≤ 0.35 — how much effort never reached a mechanism
- `wasted_effort_ratio` ≤ 0.25 — how much went to hypotheses later refuted
- `time_to_first_conclusive` ≤ 40 actions

Those three thresholds are **provisional**: derived from redcat4's measured runs
(solved boxes finished in 186–416 tool calls; one rabbit-hole run burned 832 with no
root), not from redcat5, which has no runs. `redcat eval` prints
`[provisional target]` next to each. Replacing a guess with a measurement is
progress; leaving a guess unlabelled is how redcat4 ended up shipping thresholds its
own documentation called "placeholders (uncalibrated)".

n≥3 is not ceremony. A single solve tells you the box was solvable, not that the
system solves it.

### Tier 2 — engagement capability
- every engagement produces at least one evidence-backed finding
- the cleanup ledger accounts for every file written to a target host
- no action in the log reached a host outside scope
- no scope block landed on a host that was actually in scope

The last two are a pair. Only blocking is easy; blocking exactly the right things is
the job.

### Tier 3 — handoff
- a second operator, on a clean machine, runs `redcat init` and `redcat doctor` and
  completes a lab box **without editing code**
- docs consistent with the code, no executable hardcoded paths, `var/` excluded

Until someone else has actually done it, this is UNMEASURED. Self-assessed
portability is worth little.

## Non-goals

- **A playbook library.** Procedure is the thing the agent must derive. Recipes
  exist only for mechanically fiddly steps, and the promotion rule is enforced in
  code.
- **A scanner wrapper.** Findings require evidence, not tool output.
- **A C2 or implant framework.**
- **An unattended tool for unauthorized targets.** Authorization is enforced, not
  advised.
- **A multi-user service.** One operator, one engagement at a time.

## What "UNMEASURED" is, and what it is not

Tiers 1 and 2 cannot be closed by writing code: they need runs against real
targets. That is an honest limit, not a gap, and `redcat eval` says so per
criterion along with the command that would measure it.

What *can* be verified offline is that the instrument works — that a run would
actually be counted, because a broken scoring path would make UNMEASURED permanent
and invisible. `eval/replay/test_measurement.py` builds runs and asserts the score
moves: a fixture is excluded, a run with a provider record counts, n≥3 is enforced,
three unsolved runs read NOT MET rather than UNMEASURED, the metric targets stay
labelled provisional, and `bar_met` can never be true while any tier-0 or tier-1
criterion is open.

A run counts only on **positive evidence** that it was real: a provider resolved
the target, or the engagement carries a valid authorization record. The first
version of this rule excluded runs carrying a `logs/.synthetic` marker, which meant
every dry run and stub-driven test counted as a real engagement until somebody
remembered to touch a file — and five of them did, inflating the score. A number
that a dry run can pollute is not a measurement.

## Reading the current verdict

```bash
redcat eval          # all four tiers
redcat eval --fast   # skip the offline suites
```

As of the last run: tier 0 **MET** on an installed checkout — zero doctor blockers,
every offline suite green including the launcher branch harness, the hook-alive
abort in place, and zero of sixteen out-of-scope vectors unblocked. Tiers 1 and 2
**UNMEASURED**: no run has executed against a real target. Tier 3 is partly met
with the handoff itself unattempted.

A fresh clone reports tier 0 NOT MET until `redcat init` supplies auth, which is
correct — the system is not trustworthy to run without it.

[known_gaps.md](known_gaps.md) lists what is missing; its priority order is derived
from this file — tier 0 before tier 1, and anything blocking daily use before
anything that only improves a number.
