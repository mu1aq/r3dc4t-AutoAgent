"""`redcat hypothesis` — the board, as transitions the harness records.

Lives outside cli.py because cli.py is a dispatch table, not logic, and because
the board is the one place where a wrong answer is invisible: the solver used to
own hypotheses.md outright and the harness parsed a FOCUS: line out of it, so the
per-hypothesis budget was keyed to a string the model could rewrite and the
model's own spend figure drifted by up to 30x from the count being enforced.
"""
from __future__ import annotations

import time

from . import config, events as EV, hypothesis as H, pacing, state
from .paths import root  # noqa: F401  (kept for parity with cli helpers)


def run(a) -> int:
    """The board, as transitions on records the harness owns.

    The solver used to own hypotheses.md outright and the harness parsed a FOCUS:
    line out of it. That made the per-hypothesis budget keyed to a string the model
    could rewrite, and made the model's own spend figure -- the one it reasons about
    cost with -- drift by up to 30x from the count the guard enforced.
    """
    from .cli import _resolve_target_dir, _c
    td = _resolve_target_dir(a.target)
    if not td:
        return 1
    cfg = config.load_frozen(td)
    asked = [t for t in H.TRANSITIONS if getattr(a, t, None)]
    if len(asked) > 1:
        print(_c("bad", "one transition at a time: " + ", ".join("--" + t for t in asked)))
        return 2
    st = state.read(td)
    if not asked:
        board = H.read(st)
        if not board:
            print("no hypotheses opened yet")
            return 0
        cur = H.focus(st)
        for hid in sorted(board):
            r = board[hid]
            mark = " <-- FOCUS" if hid == cur else ""
            print(f"  {hid:10} {r.get('state','?'):10} spend {H.spent(st, hid):4}"
                  f"  {str(r.get('claim',''))[:60]}{mark}")
        return 0
    action = asked[0]
    hid = str(getattr(a, action))
    fields = {k: getattr(a, k, None) for k in ("claim", "because", "missing", "evidence")}
    ts = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    with state.locked(td) as st:
        ok, msg = H.apply(st, action, hid, ts, **{k: v for k, v in fields.items() if v})
        if ok:
            snapshot = {k: dict(v) for k, v in H.read(st).items()}
            cur = st.get("current_hypothesis", "")
            H.write(td, st, cap_of=lambda _h: _cap(cfg, st))
    if not ok:
        print(_c("bad", msg))
        return 2
    EV.Log(td, cfg).append(f"{H.KIND}.{action}", hyp=hid, text=msg,
                           claim=fields.get("claim") or None,
                           why=(fields.get("because") or fields.get("missing")
                                or fields.get("evidence") or None))
    print(msg)
    return 0


def _cap(cfg: dict, st: dict) -> int:
    return pacing.budget(cfg, st)[0]
