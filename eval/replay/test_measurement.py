#!/usr/bin/env python3
"""Does the MEASURING INSTRUMENT work?

tier 1 and tier 2 of config/goal.toml cannot be closed by code: they need runs
against real targets. What can be verified offline is that a run would actually be
counted — a broken scoring path would make UNMEASURED permanent and invisible,
which is exactly the failure redcat4 had when it reported confirmed_hypotheses: 0
on a solved run and called that measurement.

So this builds synthetic runs, asserts they are EXCLUDED, then clears the marker
and asserts the score moves. Nothing here claims capability; it claims the
instrument is not broken.
"""
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import config, engagement as E, events, goal, index, objective

fails = []


def chk(name, got, want):
    ok = got == want
    print(f"{'ok ' if ok else 'FAIL'} {name:56} {got!r} (want {want!r})")
    if not ok:
        fails.append(name)


sandbox = Path(tempfile.mkdtemp())
(sandbox / "config").symlink_to(ROOT / "config")
U, R = "a" * 32, "b" * 32


def make_run(name, difficulty, solved, real, profile="htb-box"):
    """`real` gives the run the POSITIVE evidence the scorer requires: a provider
    record. Without it the run is a fixture, which is what a dev artifact and a
    stub-driven test run are."""
    cfg = config.resolve(profile)
    d = E.create(f"m-{name}", profile, ["10.0.0.0/8"], sandbox)
    td = E.scaffold_target(d, {"name": name, "ip": "10.0.0.9",
                               "difficulty": difficulty}, cfg, sandbox)
    log = events.Log(td, cfg)
    for i in range(6):
        log.append("tool.post", tool="Bash", command=f"nmap -p{i} 10.0.0.9",
                   cls="conclusive_success" if i < 4 else "inconclusive",
                   reason="ran-clean" if i < 4 else "transport",
                   surfaces=["scan"], hyp="H1", index_text="22/tcp open")
    if solved:
        (td / "flags.txt").write_text(f"user={U}\nroot={R}\n")
    if real:
        # a provider resolved this target: `redcat run` writes this on a real launch
        (td / "logs/.has_provider").write_text("1")
        (td / "logs/.accepted").write_text("user root")
    return td


# three solved easy runs with NO provider record and no authorization: fixtures
tds = [make_run(f"easy{i}", "Easy", True, False) for i in range(3)]
inst = goal.measurable(sandbox)
chk("runs are found on disk", inst["runs_on_disk"], 3)
chk("a run without positive evidence is not counted", inst["real"], 0)
chk("and is reported as synthetic", inst["synthetic"], 3)
chk("metrics are computed for each", inst["metrics_computed"], 3)

sp = goal.spec(ROOT)
t1 = goal.tier1(sp, sandbox)
chk("tier1 is UNMEASURED while every run is a fixture", t1.status, goal.UNMEASURED)
chk("and the hint names the command that would measure it",
    any("redcat --profile" in c.detail for c in t1.checks), True)

# give them the evidence a real launch leaves behind
for td in tds:
    (td / "logs/.has_provider").write_text("1")
    (td / "logs/.accepted").write_text("user root")
inst = goal.measurable(sandbox)
chk("a provider record makes them count", inst["real"], 3)
t1 = goal.tier1(sp, sandbox)
easy = [c for c in t1.checks if c.criterion.startswith("easy")][0]
chk("easy reaches MET with 3 solved runs", easy.status, goal.MET)
chk("and reports the count", "3/3 solved" in easy.detail, True)

# n>=3 is enforced: two runs is not a measurement
extra = make_run("hard1", "Hard", True, True)
t1 = goal.tier1(sp, sandbox)
hard = [c for c in t1.checks if c.criterion.startswith("hard")][0]
chk("one run of a difficulty stays UNMEASURED", hard.status, goal.UNMEASURED)
chk("and says how many more are needed", "need >= 3" in hard.detail, True)

# an unsolved run is NOT MET rather than unmeasured
for i in range(3):
    make_run(f"med{i}", "Medium", False, True)
t1 = goal.tier1(sp, sandbox)
med = [c for c in t1.checks if c.criterion.startswith("medium")][0]
chk("three unsolved runs -> NOT MET, not UNMEASURED", med.status, goal.NOT_MET)
chk("and reports 0 solved", "0/3 solved" in med.detail, True)

# the metric gates read the worst run, and flag the target as provisional
mchecks = [c for c in t1.checks if "ratio" in c.criterion]
chk("metric criteria are evaluated once runs exist",
    all(c.status in (goal.MET, goal.NOT_MET) for c in mchecks), True)
chk("and are still labelled provisional", all(c.provisional for c in mchecks), True)

# the bar cannot read MET while anything in tier 0/1 is not. Evaluated against the
# REAL tree: tier0 inspects core/hook.py and the suites, which the sandbox lacks.
res = goal.evaluate(ROOT, fast=True)
if res["bar_met"]:
    bad = [c.criterion for t in res["tiers"][:2] for c in t.checks
           if c.status != goal.MET]
    chk("bar_met implies every tier0/1 criterion is MET", bad, [])
else:
    chk("bar is not claimed while criteria are open", res["bar_met"], False)

# an explicit .synthetic marker overrides positive evidence, so a fixture that
# happens to carry a provider record still cannot pollute the score
(tds[0] / "logs/.synthetic").write_text("fixture")
chk("an explicit synthetic marker still wins",
    goal.measurable(sandbox)["real"], 6)

# A launch that died before the solver acted still scaffolds the directory and still
# writes logs/.has_provider, so it carried every piece of positive evidence while
# proving nothing. One did: an attempt that lasted two seconds and logged a single
# critic verdict with no actions at all. Capability cannot be measured from a run in
# which nothing was attempted, in either direction.
cfg = config.resolve("htb-box")
dead = E.create("m-deadlaunch", "htb-box", ["10.0.0.0/8"], sandbox)
dtd = E.scaffold_target(dead, {"name": "deadlaunch", "ip": "10.0.0.9",
                               "difficulty": "Insane"}, cfg, sandbox)
(dtd / "logs/.has_provider").write_text("1")
events.Log(dtd, cfg).append("verdict.critic", note="sidecar ran, solver did not")
chk("a launch with zero executed actions counts no actions", goal._actions(dtd), 0)
chk("and is NOT real despite a provider record", goal._is_real(dtd), False)
before = goal.measurable(sandbox)["real"]
events.Log(dtd, cfg).append("tool.post", tool="Bash", command="id",
                            cls="inconclusive", reason="transport")
chk("one executed action makes it real", goal._is_real(dtd), True)
chk("and the score moves by exactly that one run",
    goal.measurable(sandbox)["real"] - before, 1)

shutil.rmtree(sandbox, ignore_errors=True)
print()
if fails:
    print(f"{len(fails)} FAILED: {', '.join(fails)}")
    sys.exit(1)
print("all measurement-instrument cases pass")


# ── the board is where a refutation lives now ────────────────────────────────
# Counting only classified tool results reported refutation_ratio 0.0 on a run
# whose board held six refuted hypotheses: the mechanism was working and the
# instrument could not see it. Both accounts are kept, because they answer
# different questions -- did the TARGET answer no, and did the QUESTION get one.
def _board_metrics() -> None:
    import tempfile
    from redcat import config, events, index
    with tempfile.TemporaryDirectory() as d:
        rundir = Path(d)
        (rundir / "logs").mkdir()
        cfg = config.resolve("htb-insane")
        config.freeze(cfg, rundir / "config.json")
        log = events.Log(rundir, cfg)
        for hid in ("H1", "H2", "H3", "H4"):
            log.append("hypothesis.open", hyp=hid, text=f"{hid} opened")
        log.append("hypothesis.refute", hyp="H1", text="H1 -> refuted")
        log.append("hypothesis.refute", hyp="H2", text="H2 -> refuted")
        log.append("hypothesis.refute", hyp="H2", text="H2 -> refuted again")
        log.append("hypothesis.confirm", hyp="H3", text="H3 -> confirmed")
        log.append("tool.post", tool="Bash", command="id", cls="inconclusive",
                   reason="ran-clean")
        index.reindex(rundir, cfg)
        m = index.metrics(index.connect(rundir / cfg["logging"]["index"]))
        chk("opened counted", m["hypotheses_opened"], 4)
        chk("refuted counted once per hypothesis", m["hypotheses_refuted"], 2)
        chk("closed counts every verdict", m["hypotheses_closed"], 3)
        chk("closure ratio", m["closure_ratio"], 0.75)
        chk("a board refutation is NOT a classified result",
            m["refutation_ratio"], 0.0)


_board_metrics()
