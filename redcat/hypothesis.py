"""Hypotheses as records in the log, not prose in a file the model rewrites.

Why this exists. The board lived in `hypotheses.md`: the solver wrote it, the hook
parsed a `FOCUS:` line out of it, and the budget counted calls under whatever name
that line happened to carry. Three consequences, all measured on one run:

  * Two counters that disagreed. The file said `H14 | spend: 6/14` while the
    harness had counted 146 calls on H14 -- a factor of 24. The file IS the agent's
    memory, so the agent judged "is this still worth it" against a number that was
    wrong by an order of magnitude, and H14 took a third of the run.
  * A budget that renames away. `spent` is keyed by the id in FOCUS:, and the model
    owns that string, so a one-character edit restarts the count. That same run
    already contains an `H14-old`.
  * Parsers multiplying. FOCUS and then "which are live" were both regexes over
    prose; each new question about the board meant another regex that fails silent.

So: the model PROPOSES transitions through `redcat hypothesis`, every transition is
an event, and the state is derived from the events. `hypotheses.md` is still
written -- it is how the solver reads the board back after a relaunch -- but it is
now a PROJECTION of the log, not the source of truth.
"""
from __future__ import annotations

import re
from pathlib import Path

# A transition the solver may ask for, and what it means. `open` is the only one
# that creates; every other one needs an id that already exists.
TRANSITIONS = ("open", "focus", "refute", "confirm", "park", "reopen")
# Terminal in the sense that budget and the serial nudge stop counting them.
CLOSED = ("refuted", "confirmed", "parked")
ID_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_.-]{0,31}$")

KIND = "hypothesis"           # event kind prefix: hypothesis.open, .refute, ...


def valid_id(hid: str) -> bool:
    return bool(ID_RE.match(hid or ""))


def read(state: dict) -> dict:
    """The board: {id: {state, claim, why, since, spent}}. Owned by the harness."""
    return dict(state.get("hypotheses") or {})


def focus(state: dict) -> str:
    h = str(state.get("current_hypothesis") or "")
    return h if h in read(state) else ""


def live(state: dict) -> list[str]:
    return sorted(k for k, v in read(state).items()
                  if v.get("state") not in CLOSED)


def apply(state: dict, action: str, hid: str, ts: str, **fields) -> tuple[bool, str]:
    """Apply one transition to `state` in place. -> (ok, message).

    Refuses rather than inventing: a transition on an id that was never opened is
    the shape of the rename-to-reset loophole, and silently creating the id is what
    made the old budget meaningless.
    """
    if action not in TRANSITIONS:
        return False, f"unknown transition {action!r}; one of {', '.join(TRANSITIONS)}"
    if not valid_id(hid):
        return False, (f"{hid!r} is not a hypothesis id: letters, digits, . _ - and "
                       f"at most 32 characters, starting with a letter")
    board = state.setdefault("hypotheses", {})
    if action == "open":
        if hid in board:
            return False, f"{hid} already exists ({board[hid].get('state')})"
        if not fields.get("claim"):
            return False, "a hypothesis needs --claim: what you believe, falsifiably"
        board[hid] = {"state": "live", "claim": fields["claim"], "why": "",
                      "since": ts, "opened": ts}
        return True, f"{hid} opened"
    if hid not in board:
        return False, (f"{hid} was never opened. `redcat hypothesis --open {hid} "
                       f"--claim \"...\"` first — a budget keyed to an id you can "
                       f"invent is not a budget")
    rec = board[hid]
    if action == "focus":
        if rec.get("state") in CLOSED:
            return False, (f"{hid} is {rec['state']}; reopen it with NEW evidence "
                           f"(--reopen) before working it again")
        state["current_hypothesis"] = hid
        rec["since"] = ts
        return True, f"FOCUS -> {hid}"
    if action in ("refute", "confirm", "park"):
        need = {"refute": "because", "confirm": "evidence", "park": "missing"}[action]
        if not fields.get(need):
            return False, f"--{need} is required to {action} a hypothesis"
        rec["state"] = {"refute": "refuted", "confirm": "confirmed",
                        "park": "parked"}[action]
        rec["why"] = str(fields[need])
        rec["since"] = ts
        if action == "park":
            state.setdefault("parked", {})[hid] = {"missing": rec["why"], "ts": ts}
        if state.get("current_hypothesis") == hid:
            state["current_hypothesis"] = ""
        return True, f"{hid} -> {rec['state']}"
    # reopen
    if rec.get("state") not in CLOSED:
        return False, f"{hid} is already {rec.get('state')}"
    if not fields.get("because"):
        return False, ("--because is required: what NEW evidence changes the "
                       "verdict. Reopening on the same evidence is the grind this "
                       "exists to stop")
    rec["state"] = "live"
    rec["why"] = str(fields["because"])
    rec["since"] = ts
    state.get("parked", {}).pop(hid, None)
    # A reopened hypothesis does NOT get a fresh budget: it is the same question.
    return True, f"{hid} reopened"


def spent(state: dict, hid: str) -> int:
    return int(state.get("per_hypothesis", {}).get(hid, {}).get("spent", 0))


def render(state: dict, cap_of=None) -> str:
    """hypotheses.md, regenerated from the board. A projection, never an input.

    The solver reads this after a relaunch, so it carries the real spend -- the
    number the agent used to write itself, and got wrong by up to 30x.
    """
    board = read(state)
    cur = focus(state)
    L = ["# hypotheses — generated from the event log by `redcat hypothesis`.",
         "# Edits here are overwritten. Change the board with:",
         "#   redcat hypothesis --open H9 --claim \"...\"",
         "#   redcat hypothesis --focus H9",
         "#   redcat hypothesis --refute H9 --because \"...\"",
         "#   redcat hypothesis --park H9 --missing \"a credential for ...\"",
         "#   redcat hypothesis --confirm H9 --evidence 412,418",
         ""]
    L.append(f"FOCUS: {cur or '-'}")
    L.append("")
    if not board:
        L.append("_none opened yet_")
        return "\n".join(L) + "\n"
    order = {"live": 0, "parked": 1, "confirmed": 2, "refuted": 3}
    for hid in sorted(board, key=lambda k: (order.get(board[k].get("state"), 9), k)):
        r = board[hid]
        n = spent(state, hid)
        cap = cap_of(hid) if cap_of else None
        budget = f"{n}/{cap}" if cap else str(n)
        mark = "  <-- FOCUS" if hid == cur else ""
        L.append(f"## {hid} | state: {r.get('state','?')} | spend: {budget}{mark}")
        L.append(f"- claim: {r.get('claim','')}")
        if r.get("why"):
            L.append(f"- why: {r['why']}")
        L.append(f"- since: {r.get('since','')}")
        L.append("")
    return "\n".join(L) + "\n"


def write(rundir: Path | str, state: dict, cap_of=None) -> Path:
    p = Path(rundir) / "hypotheses.md"
    p.write_text(render(state, cap_of))
    return p
