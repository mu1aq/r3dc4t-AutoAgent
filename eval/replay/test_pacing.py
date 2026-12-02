#!/usr/bin/env python3
"""The brake that fails OPEN, and whether it actually stops anything.

Split from decide.py: authority fails closed, pacing fails open, and the two must
not share a function. The cases below are the ones a live run proved were missing
-- a per-hypothesis budget that warned on 110 consecutive calls and stopped
nothing, and the deadlock that the one exemption prevents.
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import config, pacing  # noqa: E402
from redcat.verdicts import ALLOW, BLOCK, WARN  # noqa: E402

CFG = config.resolve("htb-insane")
G = CFG["guard"]
PASS = FAIL = 0


def chk(label, got, want):
    global PASS, FAIL
    if got == want:
        PASS += 1
    else:
        FAIL += 1
        print(f"  FAIL {label}: want {want!r}, got {got!r}")


def st(spent=0, band="extreme", live=None, **kw):
    s = {"current_hypothesis": "H14", "complexity": {"band": band},
         "per_hypothesis": {"H14": {"spent": spent}}, "experiments": 10,
         "hypotheses_live": live or ["H14"]}
    s.update(kw)
    return s


def v(tool="Bash", cmd="nmap -p1 10.10.11.42", **kw):
    return pacing.pace(tool, cmd, CFG, st(**kw), G, CFG["safety"])[0]


cap, hard, band, mult = pacing.budget(CFG, st())
chk("hard stop is above the warning", hard > cap, True)
chk("hard stop is never only one over", hard >= cap + 2, True)

# the budget stops being a log line
chk("under budget runs", v(spent=cap - 1), ALLOW)
# At the soft cap the verdict follows the guard FLOOR, which is "block" by
# default now: the strict posture is the default and a lab profile relaxes it.
chk("at budget, the default floor blocks", v(spent=cap), BLOCK)
_warn = dict(CFG)
_warn["guard"] = dict(G, mode="warn")
chk("at budget under a warn floor, it warns",
    pacing.pace("Bash", "nmap -p1 10.10.11.42", _warn, st(spent=cap),
                _warn["guard"], CFG["safety"])[0], WARN)
chk("past the hard stop BLOCKS", v(spent=hard), BLOCK)
chk("far past it still blocks", v(spent=hard * 4), BLOCK)

# ...and cannot trap the agent: the action that clears it is a memory write, and
# moving FOCUS changes the per-hypothesis key, so `spent` restarts at zero.
for tool in ("Edit", "Write", "Read", "Grep"):
    chk(f"{tool} is never blocked by the budget", v(tool=tool, spent=hard * 4) != BLOCK, True)
chk("a different hypothesis starts clean",
    pacing.pace("Bash", "x", CFG,
                {"current_hypothesis": "H9", "complexity": {"band": "extreme"},
                 "per_hypothesis": {"H14": {"spent": 999}}}, G, CFG["safety"])[0], ALLOW)

# guard off disables accounting entirely
off = dict(CFG)
off["guard"] = dict(G)
off["guard"]["mode"] = "off"
chk("guard off runs anyway",
    pacing.pace("Bash", "x", off, st(spent=999), off["guard"], CFG["safety"])[0], ALLOW)

# the memory stall keeps its own exemption
chk("memory stall blocks a target action",
    v(spent=0, journal_stall=99), BLOCK)
chk("memory stall never blocks the write that clears it",
    v(tool="Write", spent=0, journal_stall=99) != BLOCK, True)

# serial work on independent questions: WARN only, never a block
every = int(G["serial_nudge_every"])
chk("one live hypothesis says nothing", v(spent=every, live=["H14"]), ALLOW)
got = v(spent=every, live=["H9", "H12", "H14"])
chk("several live and all effort on one warns", got, WARN)
# asked of the stage itself: past the hard stop the BUDGET blocks first, which is
# correct, so the stage is what has to be proven incapable of blocking
chk("the nudge stage never blocks",
    {pacing._serial("Bash", "x", CFG, st(spent=n, live=["H9", "H12", "H14"]),
                    G, CFG["safety"], "block")[0]
     for n in (every, every * 2, every * 7)} <= {ALLOW, WARN}, True)
chk("a frozen alternative does not count as live",
    v(spent=every, live=["H9", "H14"], frozen={"H9": {"reason": "x"}}), ALLOW)

# accounting failing is not a reason to stop a hunt
chk("a broken state is ALLOW, never BLOCK",
    pacing.pace("Bash", "x", {"budget": None}, {}, G, {})[0], ALLOW)

# The deadlock, seen live the first time the hard stop fired. The board moved from
# a file the model edits to a COMMAND it runs, and the exemption did not follow:
# the stop blocked `redcat hypothesis --refute`, the one action that clears it.
# The solver rewrote hypotheses.md instead and carried on believing the board had
# moved, which it had not -- the file is a projection.
for cmd in ("redcat hypothesis --confirm H14 --evidence 1",
            "redcat hypothesis --park H14 --missing 'a credential'",
            "cd /somewhere && redcat hypothesis --refute H14 --because x",
            "redcat hypothesis"):
    chk(f"never blocked: {cmd[:34]}",
        pacing.pace("Bash", cmd, CFG, st(spent=hard * 9), G, CFG["safety"])[0] != BLOCK,
        True)
chk("ordinary work past the stop is still blocked",
    v(spent=hard * 9), BLOCK)
chk("a command that merely mentions the word is not an exemption",
    pacing.pace("Bash", "echo redcathypothesis", CFG, st(spent=hard * 9), G,
                CFG["safety"])[0], BLOCK)
# The heredoc is the agent's habitual way to write the journal, and MEMORY STALL
# blocked it -- the exact action its own message demands -- on two separate runs,
# because the exemption was on the TOOL and the write came through Bash.
for cmd in ("cat >> journal.md <<'EOF'", "cat > worldmodel.md", "tee -a journal.md",
            "echo x >> /abs/targets/H/journal.md"):
    chk(f"memory stall never blocks: {cmd[:30]}",
        pacing.pace("Bash", cmd, CFG, st(spent=0, journal_stall=99), G,
                    CFG["safety"])[0] != BLOCK, True)
chk("reading the journal is not writing it",
    pacing.pace("Bash", "cat journal.md", CFG, st(spent=0, journal_stall=99), G,
                CFG["safety"])[0], BLOCK)
chk("deleting it is certainly not writing it",
    pacing.pace("Bash", "rm journal.md", CFG, st(spent=0, journal_stall=99), G,
                CFG["safety"])[0], BLOCK)

chk("the memory stall exempts it too",
    pacing.pace("Bash", "redcat hypothesis --focus H9", CFG,
                st(spent=0, journal_stall=99), G, CFG["safety"])[0] != BLOCK, True)

print(f"pacing: {PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
