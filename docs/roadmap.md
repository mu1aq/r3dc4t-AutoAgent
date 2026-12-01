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
