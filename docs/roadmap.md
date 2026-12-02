# Open design questions

Deliberately unanswered. Recorded so the decision is made once, on purpose,
rather than invented by whoever touches the code next.

---

## 1. Environment setup has too many shapes

The concern: a lab machine, a Pro Lab, a CTF box and a client network need
different setup, and one `run` path cannot serve all four without either
pretending they are the same or sprouting flags.

Current seam: `config/profiles/*.toml` picks the objective, the provider and the
budget; `providers/<name>.py` owns platform mechanics. That seam is the right
place, but only two providers exist (`htb`, `generic`) and only the single-machine
shape is proven.

**Not yet decided:** how much of setup belongs in a profile (declarative, diffable)
versus a provider (code, can branch). Leaning declarative, because an operator
should be able to read `engagement.toml` plus one profile and know exactly what
will happen.

## 2. HTB single machine — reach redcat4 parity

For a single machine the answer is already settled: **keep redcat4's method
exactly.** The API contract, the HAR-driven token refresh, spawn/terminate and
flag submission are ported verbatim and work.

The three pieces that were missing are now closed, and none of them was a design
question — just work:

- VPN auto-connect (`rc2_ensure_vpn`) — `core/net.sh`, with a reachability probe
- `sudo -A` — `core/net.sh` wires it from `SUDO_PASS` in `.env`, or honours an
  askpass the operator already exported
- a provider CLI — `redcat target info|spawn|reset|stop|active`

What is left is not parity but proof: no run has executed against a live target, so
the probe, a provider spawn and the loop's behaviour over hours are still
unexercised. See [known_gaps.md](known_gaps.md).

## 3. Pro Labs — needs discussion before any code

A Pro Lab is not a bigger machine, and treating it as one would be the same
mistake redcat4 made by welding one box's shape into the core. Open questions,
with no implementation until they are answered:

**Topology and run unit.** A Pro Lab is many hosts across segments, most not
directly routable. Does each host get its own target directory and therefore its
own solver, with one engagement above them? Or one solver with a scope covering
the whole lab and a privilege map spanning it? The first keeps run directories
small and resumable; the second matches how a lab is actually solved, because
progress on host B depends on credentials from host A. Probably the second, with
per-host subdirectories for evidence — but that changes what `redcat run` takes.

**Lifetime.** There is no per-box spawn/terminate. The lab is persistent, resets
have different semantics and a different blast radius, and `htb.stop_on_solve`
makes no sense. The provider contract's `start`/`stop` may not fit at all.

**Objective.** Not `user` + `root`. It is N flags across M machines, where the
flag set is known up front. `redcat/objective.py` needs a form that tracks a
checklist against a roster, and `redcat status` needs to show it.

**Flag submission.** The Pro Lab endpoint is not `v5/machine/own`. The path,
payload and per-flag identity all need verification against a live capture before
anything is written. Same HAR mechanism, different route.

**Budget and horizon.** A Pro Lab runs for days or weeks across many sessions,
not one 4-hour window. `budget.ceiling` as a single number is the wrong shape;
per-host or per-objective budgets are probably needed, and the usage-limit
backoff becomes the normal case rather than the exception.

**Scope.** The whole lab CIDR is in scope, which makes the scope gate much
weaker as a safety net. Worth deciding whether a Pro Lab profile should enforce
a per-host allowlist that grows as hosts are discovered.

## 4. HTB's API has to be discovered, and two discoveries are unused

HTB publishes no usable API reference — the Postman doc points at
`www.hackthebox.com/api/v4`, which is now the marketing site. The live API is
`labs.hackthebox.com`, and its paths come from the same DevTools HAR as the token.
`redcat target endpoints [har]` does that discovery, and `providers/htb.py` records
each endpoint's provenance so the project's own evidence rule applies to itself.

An audit of six captures (2026-12-01) found:

**Three endpoints we rely on were never observed.** `v4/vm/spawn`, `v4/vm/reset`
and `v5/machine/own` come from redcat4 citing the htb-operator CLI, not from a
capture. They are the WRITE operations — spawn, reset, and flag submission — so
they are the ones a wrong path costs most. Verify them by capturing a real spawn
and a real submission and re-running `redcat target endpoints`.

**Two observed endpoints would replace something we currently infer:**

- `v5/connections` returns `assigned_server` and `location_type_friendly`
  (e.g. `AU - Machines VIP+`). `core/net.sh` infers the wrong-VPN-region case from
  a ping that comes back host-unreachable; the API simply says which server you are
  on. Worth wiring once a live token can verify the shape.
- `v4/machines/{id}/adventure` returns the flag roster: per-proof `title`
  (`Submit User Flag`), `masked_flag` (`32 hex characters`) and `completed`. That is
  the authoritative answer to "what proofs does this target require", which
  `redcat/objective.py` currently takes from config. It also matters for Pro Labs
  (§3): a roster across many machines is what that objective needs, and this is
  where a roster comes from.

Neither is wired yet because both need a live token to verify the response shape,
and guessing at a shape is the thing this section exists to stop.

`v4/machine/walkthrough/random` was also observed, which is why the spoiler block
is not optional: the published solution is reachable through the provider's own API,
not only through a search engine.

## 5. Customising setup without a flag explosion

Wanted: an operator can reproduce "the way I did it in redcat4" without editing
code, and without every option becoming a CLI flag.

Candidate: a profile may declare `[setup]` steps the launcher runs before the
solver — VPN bring-up, askpass, tool checks, routing assertions — each one a
named, idempotent action implemented in `core/` and selected by name rather than
by shell string. Declarative, diffable, and it keeps arbitrary shell out of a
config file.

Not decided. Discuss before building.

## 6. The search does not steer, and nothing measures whether it does

Not an open question about what to build — a reading of what the harness actually
did, kept here because items 1-5 are cheaper than this one and should not be
mistaken for it. The thesis in [goal.md](goal.md) is that the harness, not the
prompt, is what lifts capability. On the evidence below the *reasoning* half of
that thesis holds and the *search-control* half does not.

### The evidence

One Insane machine (`Handler`), resumed run, ended 2026-12-02T12:40Z with no flag
after 443 experiments — 18% of a 2400 ceiling, one attempt of a possible 60. The
solver stopped itself with a blocker and the critic's surrender audit upheld it.

What the agent wrote in `hypotheses.md`: 14 hypotheses — 5 REFUTED, 1 CONFIRMED,
1 UNTESTABLE with the missing capability named, 2 parked on a credential, 3 live,
2 subsumed or superseded.

What the instrument wrote in `logs/events.jsonl` over the same run:

```
conclusive_success  282   (ran-clean 282 — every one of them the fallback)
conclusive_failure    5   (refused-by-mechanism)
inconclusive         36   (tooling 12, transport 11, blocked 8, timeout 5)
noise                80   (local-io 79)
calls per hypothesis  H14 146, H1 76, H13 59, H10 37, H12 25, H16 20, H9 1
```

### What this says

**The reasoning transfers and is real.** The agent pulled MIT krb5's own writer
(`negoex_util.c`) to establish that its NEGO_MESSAGE header had to be 96 bytes and
not the 92 it was emitting — four bytes of explicit padding — which is a mechanism
-level explanation for a `0xC000000D` it had been guessing at. When the verifier
returned REJECT it accepted the substance: its all-ports UDP sweep carried an
OpenVPN hard-reset validated against a *plain* local server, and a *keyed* server
drops that packet silently, so the sweep had by construction **zero power** to
detect the second OpenVPN instance it had independent evidence for. It invalidated
its own negative result. That is research, not a checklist, and it is the half of
the thesis that is working.

**The search control does not.** Four numbers, each a mechanism that is present in
the design and absent in effect:

* **`conclusive_failure` is 5 of 443 (1.1%).** Refutation is the engine of a
  search: it is what shrinks the enumeration. The agent refuted five hypotheses
  *in its own file* and the log recorded almost none of it, because
  `config/surfaces.toml` has no rule that recognises "the mechanism was reached
  and answered no" for most of what this work produces. A harness that cannot see
  a refutation cannot reward one.
* **Every single "win" is `ran-clean`.** 282 of 282. Not one result matched a real
  success marker. The win count is a count of commands that exited 0.
* **One hypothesis took 33% of the run.** H14 at 146 calls against a budget of 36.
  The guard warned on every call past the budget and warned again at 137; nothing
  blocked. A budget that only warns is a log line, not a brake.
* **Two counters disagree.** `hypotheses.md` records `H13 spend: 2/14` while the
  guard counted 137/36 for the same hypothesis. The agent's self-report and the
  harness's measurement are not the same quantity and neither reconciles the other.

Add the critic dying on a 401 and the run continuing unreviewed for ~45 minutes
(`verdict.critic` carried `API Error: 401 Invalid bearer token`, then a note that
it had stopped after three consecutive failures), and the 282 unreviewed wins
reached the report with nothing having argued against them.

### What a target with no known answer needs, and does not have

A lab box has a guaranteed path; a client network may have none. The deliverable
there is not "we did not get in" but "this surface was covered by this method and
the vulnerability is not there". `redcat/objective.py` has a `coverage` kind for
exactly that, and **no profile sets it**, so it is unreachable. `access` is
reachable only in principle and is a substring grep of `worldmodel.md`, so the
text "no root on web01" satisfies a requirement for "root on web01".
`report` returns `findings_count >= min_findings` while its own comment promises
coverage plus an evidence chain. And the operator's `[objective]` block is never
merged into the frozen config at all (see [known_gaps.md](known_gaps.md)). A
defensible negative result is not something this can currently produce.

### The order to build in

1-3 are interlocked; measuring any one of them alone will show nothing.
**All five below were built on 2026-12-02 (`48fa844` and the commit after it),
along with the board change that makes items 1 and 2 enforceable rather than
advisory. What is NOT yet known is whether they move the capability: that needs a
run measured by the new instrument, and the historical numbers cannot be reused —
classification happens at write time, so `reindex` replays what was recorded
rather than re-deciding it.**

1. **Make refutation a first-class outcome.** Neutralise the `classify.py:68`
   fallback, add web and Linux evidence rules, and separate "reached the mechanism
   and it said no" from "the command exited 0". Until the 1.1% becomes a real
   number, nothing downstream can be tuned.
2. **Turn the per-hypothesis budget into a wall.** `decide.py` should BLOCK past
   the budget, cleared the way `MEMORY STALL` is cleared — by doing the thing it
   asks for: state what new information the next attempt produces, or move FOCUS.
   That mechanism already works; it is what finally made the solver write its
   journal mid-run. On this run it would have reclaimed roughly 100 of H14's 146
   calls.
3. **Make the critic fail closed.** Three consecutive failed model calls should
   halt the solver or at minimum set `unreviewed` in state and print it at the top
   of the report. Silently continuing is how 282 unexamined wins became a
   deliverable.
4. **Run independent hypotheses in parallel.** H9, H12 and H16 were live at the
   same time and the solver worked them in series. `prompt/system.md` already asks
   for parallel independent work; nothing in the harness arranges or rewards it.
   This is the only item on the list that buys wall-clock directly.
5. **Make coverage a deliverable.** Reach the `coverage` objective, and put
   "surface × effort × whether a verdict was reached" in the report as a
   first-class section rather than leaving it to `redcat gaps`.

Known obstacle: item 1's thresholds cannot be calibrated in `eval/replay/` the way
`decide()`'s can, because the replay corpus holds no web or Linux tool output. A
sample set has to be captured before the rules can be written against anything but
guesswork — and guessing at classification rules is how the predecessor reported
`confirmed_hypotheses: 0` on a solved run.
