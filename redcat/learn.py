"""Proposals, never auto-applied.

redcat4's learning loop was triage.sh writing prose nobody read, plus auto_pr.sh
as a Stop hook that produced 90 "chore: update lib/run.sh" commits and 70 auto/*
branches — an unreadable history and no transferable knowledge. Here the output is
a reviewable diff in var/proposals/, and the promotion rule is mechanical:

  a command becomes a RECIPE only if its classified failure reason was mechanical
  (tooling / transport / encoding). A refuted hypothesis never becomes a recipe,
  because a recipe would replace the judgement the operator is paid to exercise.
"""
from __future__ import annotations

import json
import time
from pathlib import Path

from . import config, index
from .paths import root

MECHANICAL = {"tooling", "transport", "timeout", "blocked"}


def proposals(rundir: Path | str, r: Path | None = None) -> dict:
    r = r or root()
    rundir = Path(rundir)
    cfg = config.load_frozen(rundir)
    db = rundir / cfg["logging"]["index"]
    out: dict[str, list] = {"recipes": [], "surfaces": [], "notes": []}
    if not db.exists():
        return out
    c = index.connect(db)

    # 1. recipe candidates: a command that FAILED mechanically and later SUCCEEDED
    #    in near-identical form. That pair is the definition of a fiddly mechanic.
    fails = c.execute(
        "SELECT seq,command,reason FROM events WHERE kind='tool.post' "
        "AND cls='inconclusive' AND reason IN (%s)" %
        ",".join("?" * len(MECHANICAL)), tuple(MECHANICAL)).fetchall()
    wins = c.execute(
        "SELECT seq,command FROM events WHERE kind='tool.post' "
        "AND cls='conclusive_success'").fetchall()

    def head(cmd: str) -> str:
        return (cmd or "").strip().split()[0] if (cmd or "").strip() else ""

    win_by_tool: dict[str, list] = {}
    for w in wins:
        win_by_tool.setdefault(head(w["command"]), []).append(w)
    for f in fails:
        t = head(f["command"])
        if not t or t not in win_by_tool:
            continue
        w = win_by_tool[t][-1]
        if w["seq"] <= f["seq"]:
            continue
        out["recipes"].append({
            "tool": t, "reason": f["reason"],
            "failed_seq": f["seq"], "failed": f["command"][:300],
            "worked_seq": w["seq"], "worked": w["command"][:300],
            "why": f"{t} failed mechanically ({f['reason']}) at #{f['seq']} and the "
                   f"same tool succeeded at #{w['seq']} — the delta is a mechanic, "
                   f"not a vector choice",
        })
    # dedupe by tool, keep the clearest pair
    seen: set[str] = set()
    out["recipes"] = [x for x in out["recipes"]
                      if not (x["tool"] in seen or seen.add(x["tool"]))]

    # 2. surface labels seen in the wild: commands that fell through to 'other'
    others = c.execute(
        "SELECT e.command, COUNT(*) n FROM events e JOIN event_surfaces s USING(seq) "
        "WHERE s.surface='other' AND e.kind='tool.post' AND e.command IS NOT NULL "
        "GROUP BY head(e.command)" if False else
        "SELECT command FROM events e JOIN event_surfaces s USING(seq) "
        "WHERE s.surface='other' AND e.kind='tool.post' AND command IS NOT NULL").fetchall()
    tally: dict[str, int] = {}
    for o in others:
        t = head(o["command"])
        if t:
            tally[t] = tally.get(t, 0) + 1
    for t, n in sorted(tally.items(), key=lambda kv: -kv[1])[:10]:
        if n >= 3:
            out["surfaces"].append({
                "tool": t, "count": n,
                "why": f"'{t}' ran {n}x and matched no label, so its effort is invisible "
                       f"to the coverage query. Add a [match] rule or accept 'other'.",
            })

    # 3. what this run actually proved, as recall material for the next one
    for row in c.execute(
            "SELECT id,type,title,target,surface,evidence FROM findings"):
        out["notes"].append({"finding": row["id"], "type": row["type"],
                             "title": row["title"], "surface": row["surface"]})
    c.close()
    return out


def write(rundir: Path | str, r: Path | None = None) -> Path:
    r = r or root()
    rundir = Path(rundir)
    p = proposals(rundir, r)
    d = r / "var/proposals"
    d.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S", time.gmtime())
    name = f"{rundir.parent.parent.name}-{rundir.name}-{stamp}"
    (d / f"{name}.json").write_text(json.dumps(p, indent=2) + "\n")
    L = [f"# learn proposals — {name}", "",
         "Nothing here is applied. Each item is a reviewable suggestion; the promotion",
         "rule for a recipe is mechanical failure only.", ""]
    L.append("## recipe candidates (.claude/skills/redcat/recipes/)")
    if not p["recipes"]:
        L.append("_none: no mechanically-failed command later succeeded in this run._")
    for x in p["recipes"]:
        L += [f"### {x['tool']}  ({x['reason']})", x["why"], "",
              f"```\n# failed  #{x['failed_seq']}\n{x['failed']}\n"
              f"# worked  #{x['worked_seq']}\n{x['worked']}\n```", ""]
    L.append("## surface label gaps (config/surfaces.toml [match])")
    if not p["surfaces"]:
        L.append("_none: every repeated command matched a label._")
    for x in p["surfaces"]:
        L.append(f"- `{x['tool']}` ×{x['count']} — {x['why']}")
    L.append("")
    L.append("## findings carried forward (recall material)")
    for x in p["notes"]:
        L.append(f"- {x['finding']} [{x['type']}] {x['title']} (surface {x['surface']})")
    out = d / f"{name}.md"
    out.write_text("\n".join(L) + "\n")
    return out
