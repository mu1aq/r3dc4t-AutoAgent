#!/usr/bin/env python3
"""Debate state machine with the model mocked out. The blocking channel is the
one place a bug wedges the solver permanently, so it is tested without a model:
redcat4 shipped these thresholds as, in its own words, "placeholders
(uncalibrated)" because the logic only ran inside a live hunt."""
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import config, critic, events, state
from redcat.decide import Ctx, decide
from redcat.scope import Scope

CFG = config.resolve("htb-box")
CFG["debate"]["poll_s"] = 1
CFG["debate"]["hang_release_s"] = 4
CFG["debate"]["max_rounds"] = 3


def fresh(tmp: Path) -> Path:
    d = tmp
    (d / "logs").mkdir(parents=True, exist_ok=True)
    config.freeze(CFG, d / "config.json")
    (d / "engagement.toml").write_text(
        '[authorization]\nclient="t"\nauthorized_by="t"\n'
        '[authorization.window]\nend="2099-01-01"\n'
        '[scope]\nallow=["10.0.0.0/8"]\n')
    return d


def gate(d: Path, tool: str, cmd: str) -> str:
    st = state.read(d)
    c = Ctx(cfg=CFG, state=st, scope=Scope(allow=["10.0.0.0/8"]),
            rundir=str(d), root=str(ROOT))
    return decide(tool, cmd, {"file_path": "/x/logs/.debate_reply"}, c)[0]


def main() -> int:
    import tempfile
    fails = []

    def chk(name, got, want):
        ok = got == want
        print(f"{'ok ' if ok else 'FAIL'} {name:46} {got} (want {want})")
        if not ok:
            fails.append(name)

    # 1. opening is an atomic claim; a second claim loses
    d = fresh(Path(tempfile.mkdtemp()))
    chk("first claim wins", critic.claim_debate(d, "S2", "q1"), True)
    chk("second claim loses", critic.claim_debate(d, "S1", "q2"), False)

    # 2. while open, target actions block and thinking is allowed
    chk("target action blocked", gate(d, "Bash", "nmap 10.0.0.5"), "block")
    chk("Read allowed", gate(d, "Read", ""), "allow")
    chk("WebSearch allowed", gate(d, "WebSearch", ""), "allow")
    chk("Write allowed (reply/memory)", gate(d, "Write", ""), "allow")

    # 3. hang release: nobody replies -> the block is lifted, not permanent
    log = events.Log(d, CFG)
    calls = {"n": 0}

    def mock_ask(cfg, sysf, prompt, timeout=600, **kw):
        calls["n"] += 1
        return 0, "RESOLVED — agreed the surface is untested, not exhausted."
    critic.ask = mock_ask
    t0 = time.time()
    res = critic.drive_debate(d, CFG, log, ROOT / "prompt/roles/critic.md")
    chk("hang releases the block", "releasing" in res or "No reply" in res, True)
    chk("hang release is bounded", time.time() - t0 < 12, True)
    chk("state closed after release", state.read(d)["debate"]["open"], False)
    chk("target action allowed again", gate(d, "Bash", "nmap 10.0.0.5"), "allow")

    # 4. a solver reply hands the turn back and RESOLVED closes it
    d2 = fresh(Path(tempfile.mkdtemp()))
    critic.claim_debate(d2, "S2", "what falsifies H1?")
    log2 = events.Log(d2, CFG)

    def replier():
        time.sleep(1.5)
        (d2 / "logs/.debate_reply").write_text(
            "Event #412 timed out, so H1 is untested, not refuted. Re-angling via LDAP.")
    threading.Thread(target=replier, daemon=True).start()
    calls["n"] = 0
    res2 = critic.drive_debate(d2, CFG, log2, ROOT / "prompt/roles/critic.md")
    chk("reply flips turn and resolves", "RESOLVED" in res2, True)
    chk("critic was consulted once", calls["n"], 1)
    chk("closed after resolve", state.read(d2)["debate"]["open"], False)
    chk("transcript written", (d2 / "logs/debate.md").is_file(), True)
    chk("reply file consumed", (d2 / "logs/.debate_reply").exists(), False)

    # 5. round limit forces a decision instead of looping forever
    d3 = fresh(Path(tempfile.mkdtemp()))
    critic.claim_debate(d3, "S1", "q")
    log3 = events.Log(d3, CFG)

    def mock_never_resolve(cfg, sysf, prompt, timeout=600, **kw):
        return 0, "And what evidence supports that?"
    critic.ask = mock_never_resolve

    def replier3():
        for _ in range(8):
            time.sleep(0.6)
            (d3 / "logs/.debate_reply").write_text("here is more evidence")
    threading.Thread(target=replier3, daemon=True).start()
    res3 = critic.drive_debate(d3, CFG, log3, ROOT / "prompt/roles/critic.md")
    chk("round limit forces a close", "limit" in res3.lower(), True)
    chk("closed at round limit", state.read(d3)["debate"]["open"], False)

    # 6. cooldown anchor is recorded so debates cannot chain back-to-back
    chk("cooldown anchor set", state.read(d3)["debate"]["last_close_experiment"] >= 0, True)

    print()
    if fails:
        print(f"{len(fails)} FAILED: {', '.join(fails)}")
        return 1
    print("all debate cases pass")
    return 0


if __name__ == "__main__":
    sys.exit(main())
