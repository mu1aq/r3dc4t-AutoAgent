#!/usr/bin/env python3
"""The board is records the harness owns, not prose the model rewrites.

Measured on one run, which is why this exists:
  * `hypotheses.md` said `H14 | spend: 6/14` while the harness had counted 146 —
    and that file IS the agent's memory, so it judged cost against a number wrong
    by 24x.
  * `spent` is keyed by the id in the FOCUS: line and the model owned that string,
    so a one-character rename restarted the budget. The run already contained an
    `H14-old`.
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import config, hypothesis as H, pacing  # noqa: E402
from redcat.verdicts import ALLOW, BLOCK, WARN  # noqa: E402

PASS = FAIL = 0


def chk(label, got, want):
    global PASS, FAIL
    if got == want:
        PASS += 1
    else:
        FAIL += 1
        print(f"  FAIL {label}: want {want!r}, got {got!r}")


def apply(st, *a, **kw):
    return H.apply(st, *a, "2026-01-01T00:00:00Z", **kw)


# ── a transition needs a record to act on ───────────────────────────────────
st = {}
chk("focus on an id nobody opened is refused", apply(st, "focus", "H1")[0], False)
chk("...and says how to open it", "--open H1" in apply(st, "focus", "H1")[1], True)
chk("open without a claim is refused", apply(st, "open", "H1")[0], False)
chk("open with a claim works", apply(st, "open", "H1", claim="8443 is OpenVPN")[0], True)
chk("opening twice is refused", apply(st, "open", "H1", claim="x")[0], False)
chk("a bad id is refused", apply(st, "open", "../../etc", claim="x")[0], False)
chk("a 40-char id is refused", apply(st, "open", "H" * 40, claim="x")[0], False)

# ── closing is a verdict, and needs its reason ──────────────────────────────
chk("focus works", apply(st, "focus", "H1")[0], True)
chk("focus is recorded", H.focus(st), "H1")
chk("refute without a reason is refused", apply(st, "refute", "H1")[0], False)
chk("park without naming what is missing is refused", apply(st, "park", "H1")[0], False)
chk("confirm without evidence is refused", apply(st, "confirm", "H1")[0], False)
chk("refute with a reason works",
    apply(st, "refute", "H1", because="a keyed server drops a plain hard-reset")[0], True)
chk("a closed hypothesis releases the focus", H.focus(st), "")
chk("a closed hypothesis is not live", H.live(st), [])
chk("working a refuted hypothesis is refused", apply(st, "focus", "H1")[0], False)
chk("reopening needs NEW evidence", apply(st, "reopen", "H1")[0], False)
chk("reopening with it works", apply(st, "reopen", "H1", because="keyed evidence")[0], True)
chk("a reopened hypothesis is live again", H.live(st), ["H1"])

# parking records the capability, where the untestable rule can see it
apply(st, "open", "H2", claim="LAPS is readable")
apply(st, "park", "H2", missing="a domain credential")
chk("parking names the capability", st["parked"]["H2"]["missing"], "a domain credential")
chk("a parked hypothesis is not live", H.live(st), ["H1"])

# ── the number the agent reads is the number the guard enforces ─────────────
st["per_hypothesis"] = {"H1": {"spent": 146}}
md = H.render(st, cap_of=lambda _h: 36)
chk("the projection carries the enforced spend", "146/36" in md, True)
chk("the projection names the focus", "FOCUS:" in md, True)
chk("the projection says it is generated", "generated" in md.lower(), True)
chk("the projection tells you how to change it", "redcat hypothesis --open" in md, True)

# ── the rename escape is visible ────────────────────────────────────────────
CFG = config.resolve("htb-insane")
G = CFG["guard"]
cap, hard, _, _ = pacing.budget(CFG, {"complexity": {"band": "extreme"}})
abandoned = {"current_hypothesis": "H20", "complexity": {"band": "extreme"},
             "hypotheses": {"H14": {"state": "live"}, "H20": {"state": "live"}},
             "hypotheses_live": ["H14", "H20"],
             "per_hypothesis": {"H14": {"spent": hard + 50}, "H20": {"spent": 1}}}
v, m = pacing.pace("Bash", "nmap -p1 10.0.0.1", CFG, abandoned, G, CFG["safety"])
chk("a hypothesis abandoned over budget is named", v, WARN)
chk("...by name", "H14" in m, True)
chk("...and is never a block: opening a new line of work stays cheap", v != BLOCK, True)
closed = dict(abandoned)
closed["hypotheses"] = {"H14": {"state": "refuted"}, "H20": {"state": "live"}}
closed["hypotheses_live"] = ["H20"]
chk("closing it silences the warning",
    pacing.pace("Bash", "nmap -p1 10.0.0.1", CFG, closed, G, CFG["safety"])[0], ALLOW)

# Writing the projection is not moving the board, and the agent cannot tell
import dataclasses  # noqa: E402

from redcat.decide import decide  # noqa: E402

sys.path.insert(0, str(ROOT / "eval/replay"))
import test_decide as TD  # noqa: E402

v, m = decide("Write", "", {"file_path": "/x/targets/H/hypotheses.md"}, TD.ctx())
chk("editing the projection warns", v, WARN)
chk("...and names the command instead", "redcat hypothesis --focus" in m, True)
chk("the journal is still an ordinary write",
    decide("Write", "", {"file_path": "/x/targets/H/journal.md"}, TD.ctx())[0], "allow")

print(f"hypothesis board: {PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
