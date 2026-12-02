#!/usr/bin/env python3
"""`run --fresh` means attempted as if unseen, and that has two doors.

The kickoff pushes a prior engagement's world model into the first prompt, and
recall pulls from a corpus whose richest match for any target is that target's own
previous run. Closing one and leaving the other open measures nothing: the second
attempt inherits the first one's conclusions and the comparison is worthless.
"""
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import kickoff, recall  # noqa: E402

PASS = FAIL = 0


def chk(label, got, want):
    global PASS, FAIL
    if got == want:
        PASS += 1
    else:
        FAIL += 1
        print(f"  FAIL {label}: want {want!r}, got {got!r}")


with tempfile.TemporaryDirectory() as d:
    rundir = Path(d) / "targets" / "T"
    (rundir / "logs").mkdir(parents=True)
    chk("no marker means not fresh", recall.fresh_run(rundir), False)
    chk("an ordinary run excludes nothing", recall._exclude(rundir), None)
    (rundir / "logs/.fresh").write_text("1\n")
    chk("the marker makes it fresh", recall.fresh_run(rundir), True)
    chk("a fresh run excludes its own target", recall._exclude(rundir), rundir)
    # the kickoff's door
    chk("fresh carries no prior world model", kickoff._prior_block(rundir, True), "")

# the corpus door: a target's own prior engagements drop out, others stay
with tempfile.TemporaryDirectory() as d:
    r = Path(d)
    for eng, tgt in (("e1", "Handler"), ("e2", "Handler"), ("e3", "Other")):
        p = r / "var/engagements" / eng / "targets" / tgt / "logs"
        p.mkdir(parents=True)
        (p / "index.db").write_text("")
        (p.parent / "target.env").write_text(f'target_name="{tgt}"\n')
    mine = r / "var/engagements/e1/targets/Handler"
    chk("the whole corpus by default", len(recall.corpus_dbs(r)), 3)
    kept = [p.parent.parent.parent.parent.name
            for p in recall.corpus_dbs(r, exclude_target=mine)]
    chk("every run against the same machine drops out, not just mine", kept, ["e3"])

# The third door, and the one that was found by watching a run walk through it:
# the previous engagement is still on disk, and reading it is a plain local read
# that scope has no opinion about. One minute into the first fresh run the solver
# had cat'd 36 KB of the prior world model.
import dataclasses  # noqa: E402

from redcat.decide import decide  # noqa: E402

sys.path.insert(0, str(ROOT / "eval/replay"))
import test_decide as TD  # noqa: E402

MINE = "/x/var/engagements/htb-Handler-f2/targets/Handler"
OTHER = "/x/var/engagements/htb-Handler/targets/Handler"


def verdict(fresh, tool, cmd, inp=None):
    c = dataclasses.replace(TD.ctx(), rundir=MINE, fresh=fresh)
    return decide(tool, cmd, inp or {}, c)[0]


chk("an ordinary run may read a prior engagement",
    verdict(False, "Bash", f"cat {OTHER}/worldmodel.md"), "allow")
chk("a fresh run may not", verdict(True, "Bash", f"cat {OTHER}/worldmodel.md"), "block")
chk("...nor through a sub-agent",
    verdict(True, "Agent", "", {"prompt": f"summarise {OTHER}/journal.md"}), "block")
chk("...nor by grepping across them",
    verdict(True, "Bash", "grep -r flag /x/var/engagements/htb-Handler/targets/Handler/"),
    "block")
chk("its OWN memory stays readable",
    verdict(True, "Bash", f"cat {MINE}/worldmodel.md"), "allow")
chk("and ordinary work is untouched",
    verdict(True, "Bash", "nmap -p- 10.10.11.42"), "allow")

print(f"fresh: {PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
