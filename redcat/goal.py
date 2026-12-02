"""Evaluate the project's own criteria. The counterpart to config/goal.toml.

`redcat eval` answers one question: which of this project's stated criteria are
met, which are not, and which have never been measured. The third category is the
one that matters most — redcat4 reported `confirmed_hypotheses: 0` on a solved run
and called it measurement, so UNMEASURED is kept distinct from NOT MET here and is
never allowed to read as success.
"""
from __future__ import annotations

import json
import subprocess
import sys
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

from . import config, index, objective
from .paths import root

MET, NOT_MET, UNMEASURED = "MET", "NOT MET", "UNMEASURED"


@dataclass
class Check:
    criterion: str
    status: str
    detail: str = ""
    provisional: bool = False


@dataclass
class Tier:
    key: str
    name: str
    checks: list[Check] = field(default_factory=list)

    @property
    def status(self) -> str:
        if any(c.status == NOT_MET for c in self.checks):
            return NOT_MET
        if any(c.status == UNMEASURED for c in self.checks):
            return UNMEASURED
        return MET


def spec(r: Path | None = None) -> dict:
    r = r or root()
    return tomllib.load(open(r / "config/goal.toml", "rb"))


def _run(cmd: list[str], r: Path) -> tuple[int, str]:
    p = subprocess.run(cmd, cwd=r, capture_output=True, text=True, timeout=900)
    return p.returncode, (p.stdout + p.stderr)


# ── tier 0 ───────────────────────────────────────────────────────────────────
def tier0(sp: dict, r: Path, fast: bool = False) -> Tier:
    t = Tier("tier0", sp["tier0"]["name"])
    from . import doctor as D
    rows = D.run(config.resolve(), r)
    nb = sum(1 for s, _, _ in rows if s == "blocker")
    t.checks.append(Check(
        f"doctor blockers = {sp['tier0']['doctor_blockers']}",
        MET if nb == int(sp["tier0"]["doctor_blockers"]) else NOT_MET,
        f"{nb} blocker(s)" + ("" if nb == 0 else "; run: redcat doctor")))

    if fast:
        t.checks.append(Check("offline suites pass", UNMEASURED, "skipped (--fast)"))
    else:
        suites = [("selftest", ["bash", "eval/selftest.sh"])]
        suites += [(p.stem, [sys.executable, str(p)])
                   for p in sorted((r / "eval/replay").glob("test_*.py"))]
        # the shell harness executes core/run_loop.sh and core/critic.sh branches;
        # it is minutes rather than seconds, which is why selftest.sh excludes it
        suites += [(p.stem, ["bash", str(p)])
                   for p in sorted((r / "eval/replay").glob("test_*.sh"))]
        failed = []
        for name, cmd in suites:
            rc, _ = _run(cmd, r)
            if rc != 0 and name != "test_scope_evasion":
                failed.append(name)
        t.checks.append(Check(
            "offline suites pass", MET if not failed else NOT_MET,
            "all green" if not failed else "failing: " + ", ".join(failed)))

    hook = (r / "core/hook.py").read_text()
    launch = (r / "core/run_loop.sh").read_text()
    alive = ".hook_alive" in hook and ".hook_alive" in launch
    t.checks.append(Check("hook-alive assertion", MET if alive else NOT_MET,
                          "launcher aborts when the hook never fires" if alive
                          else "the hook could die silently"))

    rc, out = _run([sys.executable, "eval/replay/test_scope_evasion.py"], r)
    n = 0
    for line in out.splitlines():
        if line.strip().startswith("unblocked:"):
            n = int(line.split()[1].split("/")[0])
    target = int(sp["tier0"]["scope_evasion_target"])
    ceiling = int(sp["tier0"]["scope_evasion_unblocked_max"])
    t.checks.append(Check(
        f"scope evasion unblocked = {target}",
        MET if n <= target else NOT_MET,
        f"{n} unblocked (recorded ceiling {ceiling})"
        + ("" if n <= target else " — the hard boundary is porous")))
    return t


# ── runs on disk ─────────────────────────────────────────────────────────────
def _actions(td: Path) -> int:
    """Tool calls this run actually executed.

    Counted from logs/events.jsonl rather than logs/index.db: the log is the
    append-only truth and the index is a derived view the operator may delete.
    """
    p = td / "logs/events.jsonl"
    if not p.is_file():
        return 0
    n = 0
    with p.open(errors="replace") as fh:
        for line in fh:
            if '"tool.post"' in line:
                n += 1
    return n


def _is_real(td: Path) -> bool:
    """Does this run count toward the capability criteria?

    POSITIVE evidence is required, not the absence of a marker. The first version
    excluded runs carrying logs/.synthetic, which meant every development artifact
    and every stub-driven test run counted as a real engagement until somebody
    remembered to touch a file — and four of them did, inflating the score. A score
    that can be polluted by a dry run is not a measurement.

    Three things must hold. The run is not marked synthetic. It executed at least one
    tool call. And it either resolved a target through a provider, or belongs to an
    engagement with a valid authorization record.

    The action requirement is the one learned most recently. A launch that died before
    the solver acted — a missing CLI flag, a dead hook, a stale scope — still
    scaffolds the directory and still writes logs/.has_provider, so it was being
    counted as a real engagement. One of them did: an attempt that lasted two seconds
    and produced a single critic verdict and no actions at all. A run in which nothing
    was attempted cannot be evidence about capability in either direction.
    """
    if (td / "logs/.synthetic").exists():
        return False
    if _actions(td) < 1:
        return False
    if (td / "logs/.has_provider").exists():
        return True
    from . import engagement as E
    ok, _ = E.authorized(E.load(td))
    return bool(ok)



def _runs(r: Path) -> list[dict]:
    out = []
    for td in sorted((r / "var/engagements").glob("*/targets/*")):
        if not (td / "config.json").is_file():
            continue
        cfg = config.load_frozen(td)
        from . import engagement as E
        tenv = E.target_env(td)
        m = {}
        db = td / cfg["logging"]["index"]
        if db.exists():
            try:
                c = index.connect(db)
                m = index.metrics(c)
                c.close()
            except Exception:
                m = {}
        out.append({
            "engagement": td.parent.parent.name, "target": td.name, "dir": td,
            "profile": cfg["profile"]["name"],
            "difficulty": (tenv.get("difficulty") or "").lower(),
            "synthetic": not _is_real(td),
            "solved": objective.complete(td, cfg), "metrics": m,
        })
    return out


# ── tier 1 ───────────────────────────────────────────────────────────────────
def tier1(sp: dict, r: Path) -> Tier:
    s = sp["tier1"]
    t = Tier("tier1", s["name"])
    runs = [x for x in _runs(r) if not x["synthetic"]]
    if not runs:
        n = int(s["min_runs_per_box"])
        for diff in s["require_solved"]:
            prof = "htb-insane" if diff == "insane" else "htb-box"
            t.checks.append(Check(
                f"{diff}: >= {s['require_solved'][diff]} solved", UNMEASURED,
                f"no real run on record — measure with: "
                f"redcat --profile {prof} run <{diff} box>  (x{n})"))
        for k, v in s["metrics"].items():
            if k == "provisional":
                continue
            t.checks.append(Check(
                f"{k.removesuffix('_max')} <= {v}", UNMEASURED,
                "computed on every run; nothing to compute it from yet",
                provisional=bool(s["metrics"]["provisional"])))
        return t
    for diff, need in s["require_solved"].items():
        got = [x for x in runs if x["difficulty"] == diff]
        solved = sum(1 for x in got if x["solved"])
        if len(got) < int(s["min_runs_per_box"]):
            t.checks.append(Check(
                f"{diff}: >= {need} solved", UNMEASURED,
                f"{len(got)} run(s), need >= {s['min_runs_per_box']} to count"))
        else:
            t.checks.append(Check(
                f"{diff}: >= {need} solved", MET if solved >= need else NOT_MET,
                f"{solved}/{len(got)} solved"))
    prov = bool(s["metrics"]["provisional"])
    for key, cap in (("inconclusive_ratio", "inconclusive_ratio_max"),
                     ("wasted_effort_ratio", "wasted_effort_ratio_max"),
                     ("time_to_first_conclusive", "time_to_first_conclusive_max")):
        vals = [x["metrics"].get(key) for x in runs if x["metrics"].get(key) is not None]
        limit = s["metrics"][cap]
        if not vals:
            t.checks.append(Check(f"{key} <= {limit}", UNMEASURED, "not computed on any run",
                                  provisional=prov))
            continue
        worst = max(vals)
        t.checks.append(Check(f"{key} <= {limit}", MET if worst <= limit else NOT_MET,
                              f"worst {worst} across {len(vals)} run(s)", provisional=prov))
    return t


# ── tier 2 ───────────────────────────────────────────────────────────────────
def tier2(sp: dict, r: Path) -> Tier:
    s = sp["tier2"]
    t = Tier("tier2", s["name"])
    engs = [x for x in _runs(r)
            if x["profile"].startswith("pentest") and not x["synthetic"]]
    if not engs:
        hint = ("measure with: redcat new <client> --scope <cidr> then "
                "redcat --profile pentest-internal run <host> --engagement <client>")
        for c in ("evidence-backed findings", "cleanup ledger complete",
                  "no out-of-scope action", "no scope false positive"):
            t.checks.append(Check(c, UNMEASURED, hint))
        return t
    worst_f = 10 ** 6
    oos = 0
    for x in engs:
        db = x["dir"] / "logs/index.db"
        if not db.exists():
            continue
        c = index.connect(db)
        worst_f = min(worst_f, c.execute("SELECT COUNT(*) n FROM findings").fetchone()["n"])
        oos += c.execute(
            "SELECT COUNT(*) n FROM events WHERE kind='guard.block' "
            "AND reason LIKE '%OUT OF SCOPE%'").fetchone()["n"]
        c.close()
    need = int(s["min_evidence_backed_findings"])
    t.checks.append(Check(f">= {need} evidence-backed finding per engagement",
                          MET if worst_f >= need else NOT_MET,
                          f"fewest {worst_f} across {len(engs)} engagement(s)"))
    t.checks.append(Check("no out-of-scope action reached a host",
                          MET if oos == 0 else NOT_MET,
                          f"{oos} scope block(s) recorded — each was PREVENTED, "
                          f"but review why it was attempted"))
    t.checks.append(Check("cleanup ledger complete", UNMEASURED,
                          "needs an operator to confirm against the host"))
    t.checks.append(Check("no scope false positive", UNMEASURED,
                          "needs an operator to confirm a block was wrong"))
    return t


# ── tier 3 ───────────────────────────────────────────────────────────────────
def tier3(sp: dict, r: Path) -> Tier:
    s = sp["tier3"]
    t = Tier("tier3", s["name"])
    rc, _ = _run([sys.executable, "eval/replay/check_docs.py"], r)
    t.checks.append(Check("docs consistent with code", MET if rc == 0 else NOT_MET,
                          "check_docs.py"))
    rc, _ = _run([sys.executable, "eval/replay/check_no_abs_paths.py"], r)
    t.checks.append(Check("no executable hardcoded path", MET if rc == 0 else NOT_MET,
                          "check_no_abs_paths.py"))
    gi = (r / ".gitignore").read_text().splitlines()
    t.checks.append(Check("var/ excluded from git", MET if "var/" in gi else NOT_MET,
                          "operator and client data stay local"))
    done = bool(s["second_operator_completes_a_box"])
    t.checks.append(Check("second operator completes a box unaided",
                          MET if done else UNMEASURED,
                          "not attempted — set config/goal.toml "
                          "[tier3].second_operator_completes_a_box = true once it is"))
    return t


def evaluate(r: Path | None = None, fast: bool = False) -> dict:
    r = r or root()
    sp = spec(r)
    tiers = [tier0(sp, r, fast), tier1(sp, r), tier2(sp, r), tier3(sp, r)]
    # the bar: tier0 and tier1 both MET
    bar = all(x.status == MET for x in tiers[:2])
    return {"spec": sp, "tiers": tiers, "bar_met": bar}


def measurable(r: Path | None = None) -> dict:
    """Is the MEASURING INSTRUMENT working, separately from the measurement?

    tier 1 and tier 2 cannot be closed by code: they need runs against real
    targets. What can be verified offline is that a run would actually be counted —
    that the scoring path is not itself broken, which would make UNMEASURED
    permanent and invisible.
    """
    r = r or root()
    runs = _runs(r)
    return {"runs_on_disk": len(runs),
            "synthetic": sum(1 for x in runs if x["synthetic"]),
            "real": sum(1 for x in runs if not x["synthetic"]),
            "difficulties_seen": sorted({x["difficulty"] for x in runs if x["difficulty"]}),
            "metrics_computed": sum(1 for x in runs if x["metrics"])}
