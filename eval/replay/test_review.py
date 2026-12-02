#!/usr/bin/env python3
"""What a verdict DOES. The rungs above a question, with no model and no network.

Every result was already classified at write time and every hypothesis already
carried a state, and for a long time nothing read either. `inconclusive` was a count
with no consumer, so a line of work that never once reached its mechanism was
indistinguishable from one being tested and refuted. decide() consulted
state["parked"] that nothing wrote, so its own "park it" warning repeated forever
with no way to be satisfied. And above a freeze there was nothing at all: a board on
which every hypothesis was dead looked exactly like a live one.

These cases pin the three rungs and, more importantly, pin the two properties that
keep them from becoming a supervisor: a lever is HELD when the board still has live
lines, and every block clears by doing the thing it asks for.
"""
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import config, events, index, review, state  # noqa: E402
from redcat.decide import Ctx, decide  # noqa: E402
from redcat.scope import Scope  # noqa: E402

SCOPE = Scope(allow=["10.0.0.0/8"], deny=[])
PASS = FAIL = 0


def chk(label, got, want):
    global PASS, FAIL
    if got == want:
        PASS += 1
    else:
        FAIL += 1
        print(f"  FAIL {label}: want {want!r}, got {got!r}")


def rundir(profile="htb-box"):
    cfg = config.resolve(profile)
    # These cases are about REPLAN, and a frozen focus is only a warning while the
    # guard floor is "warn". The floor is "block" by default now -- the strict
    # posture -- so pin it here rather than let it decide a test of something else.
    cfg["guard"]["mode"] = "warn"
    d = Path(tempfile.mkdtemp())
    (d / "logs").mkdir(parents=True)
    config.freeze(cfg, d / "config.json")
    return d, cfg


def blocked(d, cfg, tool="Bash", cmd="nmap -sV 10.0.0.5") -> bool:
    """A freeze on the focus warns, so the property to assert is NOT-blocked."""
    return verdict(d, cfg, tool, cmd) == "block"


def verdict(d, cfg, tool="Bash", cmd="nmap -sV 10.0.0.5"):
    st = state.read(d)
    c = Ctx(cfg=cfg, state=st, scope=SCOPE, rundir=str(d), root=str(ROOT),
            authorized=True, target_name="t", tun_dev="tun1", tun_ip="10.0.0.9")
    return decide(tool, cmd, {}, c)[0]


# ── a cause signal carries the REASON, not a count ──────────────────────────
d, cfg = rundir()
log = events.Log(d, cfg)
for i in range(9):
    log.append("tool.post", tool="Bash", command=f"nc 10.0.0.5 {9000+i}",
               cls="inconclusive", reason="transport" if i % 2 else "no-pty",
               hyp="H1", surfaces=["other"])
index.reindex(d, cfg)
c = index.connect(d / cfg["logging"]["index"])
sig = index.stuck_signals(c, {"current_hypothesis": "H1", "experiments": 9}, cfg)
names = {s["signal"] for s in sig}
chk("an untestable vector is signalled", "untestable-vector" in names, True)
detail = next(s["detail"] for s in sig if s["signal"] == "untestable-vector")
chk("the signal carries the reason strings", "transport" in detail and "no-pty" in detail, True)
chk("and says it is a capability gap", "capability gap" in detail, True)

# one conclusive result of EITHER kind means the mechanism was reached: not untestable
log.append("tool.post", tool="Bash", command="nc 10.0.0.5 9100",
           cls="conclusive_failure", reason="refused", hyp="H1", surfaces=["other"])
index.reindex(d, cfg)
c = index.connect(d / cfg["logging"]["index"])
sig2 = {s["signal"] for s in index.stuck_signals(
    c, {"current_hypothesis": "H1", "experiments": 10}, cfg)}
chk("a conclusive result clears it", "untestable-vector" in sig2, False)

# ── a negative on a channel that never arrived ──────────────────────────────
d2, cfg2 = rundir()
log2 = events.Log(d2, cfg2)
for i in range(4):
    log2.append("tool.post", tool="Bash", command=f"smbclient -L 10.0.0.5 -{i}",
                cls="inconclusive", reason="transport", hyp="H2", surfaces=["smb"])
log2.append("tool.post", tool="Bash", command="smbclient -L 10.0.0.5 -N",
            cls="conclusive_failure", reason="refused", hyp="H2", surfaces=["smb"])
index.reindex(d2, cfg2)
c2 = index.connect(d2 / cfg2["logging"]["index"])
s2 = index.stuck_signals(c2, {"current_hypothesis": "H2"}, cfg2)
chk("a shallow negative is signalled",
    "shallow-negative" in {x["signal"] for x in s2}, True)

# a surface that HAS a conclusive success is not shallow
log2.append("tool.post", tool="Bash", command="smbclient -L 10.0.0.5 -U a%b",
            cls="conclusive_success", reason="listed shares", hyp="H2", surfaces=["smb"])
index.reindex(d2, cfg2)
c2 = index.connect(d2 / cfg2["logging"]["index"])
chk("a surface with a win is not shallow",
    "shallow-negative" in {x["signal"] for x in index.stuck_signals(c2, {}, cfg2)}, False)

# ── PARK answers the warning that could not be answered ─────────────────────
d3, cfg3 = rundir()
log3 = events.Log(d3, cfg3)
cap = int(cfg3["budget"]["untestable_max"])
with state.locked(d3) as st:
    st["current_hypothesis"] = "H1"
    st["per_hypothesis"] = {"H1": {"inconclusive": cap + 1}}
chk("an untestable vector is warned about", verdict(d3, cfg3), "warn")
chk("PARK is recorded", review.apply(d3, cfg3, log3, "PARK: H1 — need a credential"),
    ["parked H1"])
chk("with the missing capability named",
    state.read(d3)["parked"]["H1"]["reason"], "need a credential")
chk("and the warning is answered", verdict(d3, cfg3), "allow")

# ── REPLAN is HELD while the board still has live lines ─────────────────────
d4, cfg4 = rundir()
log4 = events.Log(d4, cfg4)
need = int(cfg4["guard"]["replan_dead"])
with state.locked(d4) as st:
    st["frozen"] = {"H1": {"reason": "x"}}
    st["current_hypothesis"] = "H1"
acted = review.apply(d4, cfg4, log4, "REPLAN — nothing is working")
chk("REPLAN is held below the threshold", acted[0].startswith("REPLAN held"), True)
chk("and opens nothing", state.read(d4).get("replan", {}).get("open", False), False)
chk("so target actions continue", blocked(d4, cfg4), False)

# ...and honoured once it genuinely is dead
with state.locked(d4) as st:
    st["frozen"] = {f"H{i}": {"reason": "x"} for i in range(1, need)}
    st["parked"] = {f"H{need}": {"reason": "no route"}}
    st["current_hypothesis"] = "H1"
acted = review.apply(d4, cfg4, log4, "REPLAN — every line is dead")
chk("REPLAN is honoured at the threshold", "replan opened" in acted[0], True)
chk("target actions are blocked", blocked(d4, cfg4), True)
chk("the block names the dead board",
    "stale" in decide("Bash", "nmap 10.0.0.5", {},
                      Ctx(cfg=cfg4, state=state.read(d4), scope=SCOPE, rundir=str(d4),
                          root=str(ROOT), authorized=True))[1].lower(), True)

# the block cannot deadlock: the tools that rebuild the board stay allowed
for t in ("Write", "Edit", "Read", "Grep", "WebSearch"):
    chk(f"{t} is never blocked by a replan", blocked(d4, cfg4, tool=t, cmd=""), False)

# ...and it clears by doing what it asks
with state.locked(d4) as st:
    st["current_hypothesis"] = "H9"
chk("moving FOCUS off the dead list clears it", blocked(d4, cfg4), False)
chk("settling closes the record", review.settle(d4, log4), True)
chk("and it stays closed", state.read(d4)["replan"]["open"], False)

# a freeze stays resumable: returning to H1 after settling does not re-block
with state.locked(d4) as st:
    st["current_hypothesis"] = "H1"
chk("a settled replan does not re-block an old focus", blocked(d4, cfg4), False)

# ── the claim handed to the critic is the newest conclusive success ─────────
d5, cfg5 = rundir()
log5 = events.Log(d5, cfg5)
log5.append("tool.post", tool="Bash", command="first", cls="conclusive_success",
            reason="ran-clean", hyp="H1", surfaces=["scan"])
log5.append("tool.post", tool="Bash", command="noise", cls="inconclusive",
            reason="transport", hyp="H1", surfaces=["scan"])
log5.append("tool.post", tool="Bash", command="newest", cls="conclusive_success",
            reason="banner", hyp="H1", surfaces=["web"])
index.reindex(d5, cfg5)
c5 = index.connect(d5 / cfg5["logging"]["index"])
claim = index.claim_to_review(c5, 0)
chk("the newest success is offered", claim["command"], "newest")
chk("already-reviewed claims are skipped",
    index.claim_to_review(c5, claim["seq"]), None)
chk("nothing to review is not an error",
    index.claim_to_review(index.connect(rundir()[0] / "logs/index.db"), 0), None)
p = review.claim_prompt(claim, "DIGEST")
chk("the prompt asks for refutation", "REFUTE" in p, True)
chk("and cites the event id", f"#{claim['seq']}" in p, True)

# ── the consistency check: two runs, one machine, a new address ────────────
# The measured failure. Two engagements against one machine built mutually
# incompatible models of the same service, each written under "VERIFIED facts only",
# and neither ever saw the other -- because recall is PULLED by a query the solver
# has to think to make.
from redcat import recall  # noqa: E402

croot = Path(tempfile.mkdtemp())
(croot / "config").symlink_to(ROOT / "config")


def engagement_at(name: str, tid: str, ip: str, surface: str, cls: str, wm: str):
    """A finished engagement on disk, under a shared fake root."""
    cfg = config.resolve("htb-box")
    td = croot / "var/engagements" / name / "targets" / "Handler"
    (td / "logs").mkdir(parents=True)
    config.freeze(cfg, td / "config.json")
    (td / "target.env").write_text(
        f'target_name="Handler"\ntarget_ip="{ip}"\ntarget_id="{tid}"\n')
    (td / "worldmodel.md").write_text(wm)
    log = events.Log(td, cfg)
    log.append("tool.post", tool="Bash", command=f"probe {ip}:8443",
               cls=cls, reason="framing mapped", surfaces=[surface])
    index.reindex(td, cfg)
    return td, cfg


# the machine was respawned between the two runs, so ONLY the id still matches
old_td, _ = engagement_at("eng-1", "1017", "10.129.90.148", "other",
                          "conclusive_success",
                          "## 8443\n- framing: [op][1B len][256B field][len bytes]\n")
new_td, ncfg = engagement_at("eng-2", "1017", "10.129.90.195", "other",
                             "conclusive_success",
                             "## 8443\n- framing: 2-byte big-endian length, max 1790\n")
# a different machine entirely
engagement_at("eng-other", "2044", "10.129.90.195", "other", "conclusive_success",
              "## unrelated\n")

prior = recall.prior_on_target(new_td, ncfg, r=croot)
chk("a respawn with a new address is the same target", bool(prior), True)
chk("matched on the provider id, not the address",
    {p["engagement"] for p in prior}, {"eng-1"})
chk("a different machine is not pulled in",
    any(p["engagement"] == "eng-other" for p in prior), False)

wms = recall.prior_worldmodel(new_td, r=croot)
chk("the prior world model travels", len(wms), 1)
chk("and it is the right one", "256B field" in wms[0]["text"], True)

cand = review.contradiction(new_td, ncfg, r=croot)
chk("a shared surface raises the candidate", bool(cand), True)
chk("and names the surface", cand["surfaces"], ["other"])
# critic.digest() carries THIS run's worldmodel, so the prompt only has to add the
# prior one -- the point is that both end up in one context
from redcat import critic as _critic  # noqa: E402
dg = _critic.digest(new_td, ncfg)
chk("the digest carries THIS run's model", "big-endian" in dg, True)
pr = review.contradiction_prompt(cand, dg)
chk("the prompt adds the PRIOR model", "256B field" in pr, True)
chk("so both are in one context",
    "256B field" in pr and "big-endian" in pr, True)
chk("and asks which cannot both be true", "cannot both be true" in pr, True)

# no prior run against this target -> nothing to compare
lone, lcfg = engagement_at("eng-lonely", "9999", "10.0.0.1", "web",
                           "conclusive_success", "## x\n")
chk("a first run has no candidate",
    review.contradiction(lone, lcfg, r=croot), None)

# the verdict is recorded
log_c = events.Log(new_td, ncfg)
chk("CLAIMS: CONFLICT is recorded",
    review.apply(new_td, ncfg, log_c,
                 "CLAIMS: CONFLICT — two framings of 8443")[0].startswith("claims conflict"),
    True)
chk("CLAIMS: AGREE is recorded too",
    review.apply(new_td, ncfg, log_c, "CLAIMS: AGREE")[0], "claims agree")

# the kickoff carries it, framed as evidence rather than authority
from redcat import kickoff as _kick  # noqa: E402
_real = recall.prior_worldmodel
recall.prior_worldmodel = lambda rd, limit=2000, r=None: [
    {"engagement": "eng-1", "target": "Handler",
     "text": "## 8443\n- framing: [op][1B len][256B field][len bytes]\n"}]
blk = _kick._prior_block(new_td)
recall.prior_worldmodel = _real
chk("the kickoff carries the prior model", "256B field" in blk, True)
chk("named as a previous engagement", "PREVIOUS engagement" in blk, True)
chk("framed as evidence, not authority", "EVIDENCE, not as settled fact" in blk, True)
chk("and what you observe wins", "what you observe wins" in blk, True)
chk("no prior run -> nothing added",
    _kick._prior_block(Path(tempfile.mkdtemp())), "")

print(f"review: {PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
