#!/usr/bin/env python3
"""The per-hypothesis layer, end to end.

The audit found decide() reading state["current_hypothesis"] and state["frozen"]
while nothing wrote either, and events.hyp never populated. So freezes and
per-hypothesis budgets could never fire, and wasted_effort_ratio was structurally
0.0 — which read as "no waste" rather than "not measurable".
"""
import copy
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import config, critic, events, index, state
from redcat.decide import Ctx, decide
from redcat.scope import Scope

fails = []


def chk(name, got, want):
    ok = got == want
    print(f"{'ok ' if ok else 'FAIL'} {name:54} {got!r} (want {want!r})")
    if not ok:
        fails.append(name)


def rundir(profile="htb-box"):
    cfg = config.resolve(profile)
    d = Path(tempfile.mkdtemp())
    (d / "logs").mkdir(parents=True)
    config.freeze(cfg, d / "config.json")
    (d / "engagement.toml").write_text(
        '[authorization]\nclient="t"\nauthorized_by="t"\n'
        '[authorization.window]\nend="2099-01-01"\n'
        '[scope]\nallow=["10.0.0.0/8"]\n')
    return d, cfg


def hook(d: Path, phase: str, payload: dict) -> int:
    p = subprocess.run(["python3", str(ROOT / "core/hook.py"), phase],
                       input=json.dumps(payload), capture_output=True, text=True)
    return p.returncode


def call(d: Path, cmd: str) -> int:
    return hook(d, "pre", {"cwd": str(d), "tool_name": "Bash",
                           "tool_input": {"command": cmd}})


# ── the FOCUS line is read and attributed ────────────────────────────────────
d, cfg = rundir()
(d / "hypotheses.md").write_text("# board\n\nFOCUS: H3\n")
call(d, "nmap -sV 10.0.0.5")
st = state.read(d)
chk("focus is recorded in state", st["current_hypothesis"], "H3")
chk("per-hypothesis spend accrues", st["per_hypothesis"]["H3"]["spent"], 1)
ev = [e for e in events.Log(d, cfg).read(("tool.pre",))][-1]
chk("the event carries the hypothesis", ev.get("hyp"), "H3")

(d / "hypotheses.md").write_text("# board\n\nFOCUS: -\n")
call(d, "nmap -sV 10.0.0.6")
chk("'-' means no focus", state.read(d)["current_hypothesis"], "")
chk("unattributed action does not bump H3", state.read(d)["per_hypothesis"]["H3"]["spent"], 1)

# ── the per-hypothesis budget can now fire ───────────────────────────────────
cap = int(cfg["budget"]["per_hypothesis"])
st2 = copy.deepcopy(state.FRESH)
st2["current_hypothesis"] = "H1"
st2["per_hypothesis"] = {"H1": {"spent": cap}}
c = Ctx(cfg=copy.deepcopy(cfg), state=st2, scope=Scope(allow=["10.0.0.0/8"]),
        rundir=str(d), root=str(ROOT))
c.cfg["guard"]["mode"] = "warn"          # the floor is "block" by default now
v, msg = decide("Bash", "nmap 10.0.0.5", {}, c)
chk("budget reached -> warn under guard=warn", v, "warn")
c.cfg["guard"]["mode"] = "block"
chk("budget reached -> block under guard=block",
    decide("Bash", "nmap 10.0.0.5", {}, c)[0], "block")
c.cfg["guard"]["mode"] = "off"
chk("guard off -> no budget enforcement",
    decide("Bash", "nmap 10.0.0.5", {}, c)[0], "allow")

# ── the critic's FREEZE lever ────────────────────────────────────────────────
d3, cfg3 = rundir()
log3 = events.Log(d3, cfg3)
acted = critic.apply_levers(d3, cfg3, log3,
                            "You never reached the mechanism.\nFREEZE: H2 — effort with no conclusive result\n",
                            focus="H2")
chk("freeze is applied", "froze H2" in acted, True)
fr = state.read(d3)["frozen"]
chk("freeze records a reason", fr["H2"]["reason"], "effort with no conclusive result")
chk("freeze records who did it", fr["H2"]["by"], "critic")
st3 = copy.deepcopy(state.FRESH)
st3["current_hypothesis"] = "H2"
st3["frozen"] = fr
c3 = Ctx(cfg=copy.deepcopy(cfg3), state=st3, scope=Scope(allow=["10.0.0.0/8"]),
         rundir=str(d3), root=str(ROOT))
c3.cfg["guard"]["mode"] = "block"
chk("a frozen hypothesis is blocked",
    decide("Bash", "nmap 10.0.0.5", {}, c3)[0], "block")

# ── the GUARD lever needs consecutive agreement ──────────────────────────────
d4, cfg4 = rundir()
log4 = events.Log(d4, cfg4)
need = int(cfg4["guard"]["gate_n"])
a1 = critic.apply_levers(d4, cfg4, log4, "GUARD: block\n", focus="H1")
chk("first escalation is held", state.read(d4)["guard_live"], "off")
chk("and says why", any("held" in x for x in a1), True)
critic.apply_levers(d4, cfg4, log4, "GUARD: block\n", focus="H1")
chk(f"honoured after {need} on the same focus", state.read(d4)["guard_live"], "block")
critic.apply_levers(d4, cfg4, log4, "GUARD: off\n", focus="H1")
chk("relaxing is immediate", state.read(d4)["guard_live"], "off")

d5, cfg5 = rundir()
log5 = events.Log(d5, cfg5)
critic.apply_levers(d5, cfg5, log5, "GUARD: block\n", focus="H1")
critic.apply_levers(d5, cfg5, log5, "GUARD: block\n", focus="H9")
chk("a different focus restarts the count", state.read(d5)["guard_live"], "off")

# ── wasted_effort_ratio: effort spent AFTER being told to stop ──────────────
# Not "every action a blocked hypothesis ever had". That definition let one block
# condemn a whole history: a live engagement with a single block on its only
# hypothesis reported 0.894, which reads as 89% waste on a run that had wasted
# nothing. Exploring a hypothesis until the guard stops you is the work; continuing
# past that is the waste.
d6, cfg6 = rundir()
log6 = events.Log(d6, cfg6)
for i in range(4):                      # legitimate exploration of H1
    log6.append("tool.post", tool="Bash", command=f"nxc smb 10.0.0.{i}",
                cls="inconclusive", reason="transport", hyp="H1", surfaces=["smb"])
log6.append("guard.block", tool="Bash", hyp="H1", reason="frozen")
for i in range(2):                      # grinding THROUGH the freeze: the waste
    log6.append("tool.post", tool="Bash", command=f"nxc smb 10.0.0.{i} --again",
                cls="inconclusive", reason="transport", hyp="H1", surfaces=["smb"])
log6.append("tool.post", tool="Bash", command="ssh u@10.0.0.9 id",
            cls="conclusive_success", hyp="H2", surfaces=["ssh"])
c6 = index.connect(d6 / cfg6["logging"]["index"])
m = index.metrics(c6)
c6.close()
chk("wasted effort is no longer structurally zero", m["wasted_effort_ratio"] > 0, True)
chk("only the actions AFTER the block count", m["wasted_effort_ratio"], round(2 / 7, 3))

# switching the moment the guard fires wastes nothing
d7, cfg7 = rundir()
log7 = events.Log(d7, cfg7)
for i in range(4):
    log7.append("tool.post", tool="Bash", command=f"nxc smb 10.0.0.{i}",
                cls="inconclusive", reason="transport", hyp="H1", surfaces=["smb"])
log7.append("guard.block", tool="Bash", hyp="H1", reason="frozen")
log7.append("tool.post", tool="Bash", command="ssh u@10.0.0.9 id",
            cls="conclusive_success", hyp="H2", surfaces=["ssh"])
c7 = index.connect(d7 / cfg7["logging"]["index"])
m7 = index.metrics(c7)
c7.close()
chk("obeying the guard immediately is NOT waste", m7["wasted_effort_ratio"], 0.0)
chk("and attributes it to the frozen hypothesis", m["frozen_hypotheses"], ["H1"])

print()
if fails:
    print(f"{len(fails)} FAILED: {', '.join(fails)}")
    sys.exit(1)
print("all hypothesis-layer cases pass")
