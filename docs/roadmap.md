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

Three pieces of redcat4's machine workflow are still missing, and they are the
whole difference between "equivalent" and "not yet":

- VPN auto-connect (`rc2_ensure_vpn`)
- `SUDO_PASS` to `SUDO_ASKPASS` wiring, so `sudo -A` works as the prompt says
- a provider CLI (`scripts/machine.sh` equivalent: spawn / reset / stop / info)

They are tracked in [known_gaps.md](known_gaps.md) as blocking. Closing them is
not a design question, just work.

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

## 4. Customising setup without a flag explosion

Wanted: an operator can reproduce "the way I did it in redcat4" without editing
code, and without every option becoming a CLI flag.

Candidate: a profile may declare `[setup]` steps the launcher runs before the
solver — VPN bring-up, askpass, tool checks, routing assertions — each one a
named, idempotent action implemented in `core/` and selected by name rather than
by shell string. Declarative, diffable, and it keeps arbitrary shell out of a
config file.

Not decided. Discuss before building.
