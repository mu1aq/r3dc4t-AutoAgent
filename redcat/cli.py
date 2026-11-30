"""redcat CLI. One entrypoint; redcat4 had twenty shell scripts with overlapping jobs."""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from . import config, doctor, engagement as E, index, objective, state
from .paths import root

C = {"ok": "\033[32m", "warn": "\033[33m", "bad": "\033[31m",
     "dim": "\033[2m", "n": "\033[0m", "b": "\033[1m"}


def _c(k: str, s: str) -> str:
    return f"{C[k]}{s}{C['n']}" if sys.stdout.isatty() else s


# ── init: the handoff entrypoint ─────────────────────────────────────────────
def cmd_init(a) -> int:
    r = root()
    env = r / ".env"
    print(_c("b", "redcat5 setup"))
    if not env.exists():
        shutil.copy(r / ".env.example", env)
        env.chmod(0o600)
        print(f"  created {env} (0600)")
    else:
        print(f"  {env} exists — leaving it alone")
    have = config.load_dotenv(r).get("CLAUDE_CODE_OAUTH_TOKEN", "")
    if have:
        print("  CLAUDE_CODE_OAUTH_TOKEN: present")
    else:
        print(_c("warn", "\n  Claude auth is missing. This is the one required secret."))
        if not shutil.which("claude"):
            print("  Install Claude Code first: npm i -g @anthropic-ai/claude-code")
            return 1
        print("  Running `claude setup-token` — it prints a token to paste below.")
        print(_c("dim", "  (subscription OAuth; do NOT set ANTHROPIC_API_KEY — it would"
                        " override OAuth and bill per token)\n"))
        if a.yes or input("  run it now? [Y/n] ").strip().lower() in ("", "y"):
            subprocess.run(["claude", "setup-token"])
        tok = input("\n  paste CLAUDE_CODE_OAUTH_TOKEN (blank to skip): ").strip()
        if tok:
            txt = env.read_text()
            if "CLAUDE_CODE_OAUTH_TOKEN=" in txt:
                txt = "\n".join(
                    f"CLAUDE_CODE_OAUTH_TOKEN={tok}" if l.startswith("CLAUDE_CODE_OAUTH_TOKEN=")
                    else l for l in txt.splitlines()) + "\n"
            else:
                txt += f"\nCLAUDE_CODE_OAUTH_TOKEN={tok}\n"
            env.write_text(txt)
            env.chmod(0o600)
            print("  stored in .env (0600)")
    for d in ("var/state", "var/har", "var/engagements"):
        (r / d).mkdir(parents=True, exist_ok=True)
    print(f"\n  HTB token is automatic: drop a logged-in HAR into {r/'var/har'}/")
    print(_c("dim", "  (nothing machine-writes .env; the HTB token caches to var/state/)"))
    print("\nnext: redcat doctor")
    return 0


def cmd_doctor(a) -> int:
    r = root()
    if a.fix:
        for line in doctor.fix(r):
            print(f"  fixed: {line}")
        print()
    rows = doctor.run(config.resolve(a.profile), r)
    pad = max(len(w) for _, w, _ in rows) + 1
    sev_c = {"ok": "ok", "degraded": "warn", "blocker": "bad"}
    for sev, what, det in rows:
        if a.quiet and sev == "ok":
            continue
        lab = _c(sev_c[sev], f"{sev.upper():9}")
        print(f"  {lab} {what:<{pad}} {_c('dim', det)}")
    nb = sum(1 for s, _, _ in rows if s == "blocker")
    nd = sum(1 for s, _, _ in rows if s == "degraded")
    print()
    if nb:
        print(_c("bad", f"NOT READY — {nb} blocker(s), {nd} degraded"))
        return 1
    print(_c("ok", f"READY") + f" — {nd} degraded (optional capability reduced)")
    return 0


def cmd_fetch(a) -> int:
    for line in doctor.fetch(a.names or None):
        print(" ", line)
    return 0


def cmd_config(a) -> int:
    cfg = config.resolve(a.profile)
    if a.action == "check":
        rows = config.check(cfg)
        for sev, what, det in rows:
            lab = _c("bad" if sev == "blocker" else "warn", f"{sev.upper():8}")
            print(f"  {lab} {what:28} {det}")
        if not rows:
            print(_c("ok", "  config OK"))
        return 1 if any(s == "blocker" for s, _, _ in rows) else 0
    if a.diff:
        d = config.diff_from_default(cfg)
        if not d:
            print("  (identical to defaults)")
        for sec, keys in d.items():
            for k, v in keys.items():
                print(f"  {sec}.{k:26} {v['default']!r} -> {_c('b', repr(v['effective']))}")
        return 0
    print(json.dumps(cfg, indent=2, sort_keys=True))
    return 0


def cmd_new(a) -> int:
    d = E.create(a.name, a.profile, a.scope or [])
    print(f"engagement: {d}")
    print(f"  edit {d/'engagement.toml'} — scope and authorization are operator-owned")
    ok, why = E.authorized(E.load(d))
    print("  authorization:", _c("ok", "ok") if ok else _c("warn", why))
    return 0


def _resolve_target_dir(arg: str | None) -> Path | None:
    """Most recent match wins, and ambiguity is reported. An earlier version took
    an arbitrary glob hit, so a stale engagement silently shadowed the live one."""
    r = root()
    if arg:
        p = Path(arg)
        if (p / "config.json").is_file():
            return p
        hits = (list((r / "var/engagements").glob(f"*/targets/{E.slug(arg)}"))
                + list((r / "var/engagements").glob(f"{E.slug(arg)}/targets/*")))
        hits = sorted({h for h in hits if h.is_dir()},
                      key=lambda p: p.stat().st_mtime, reverse=True)
        if not hits:
            print(f"no target matching {arg!r} under var/engagements/")
            return None
        if len(hits) > 1:
            print(_c("dim", f"  ({len(hits)} matches for {arg!r}; using the most recent: "
                            f"{hits[0].parent.parent.name})"))
        return hits[0]
    cands = sorted((r / "var/engagements").glob("*/targets/*"),
                   key=lambda p: p.stat().st_mtime, reverse=True)
    return cands[0] if cands else None


def cmd_status(a) -> int:
    td = _resolve_target_dir(a.target)
    if not td:
        print("no target dir yet (redcat new, then redcat run)")
        return 1
    cfg = config.load_frozen(td)
    st = state.read(td)
    obj = objective.status(td, cfg)
    print(_c("b", f"{td.parent.parent.name} / {td.name}"))
    tenv = {}
    if (td / "target.env").is_file():
        for line in (td / "target.env").read_text().splitlines():
            if "=" in line:
                k, v = line.split("=", 1)
                tenv[k] = v.strip('"')
    print(f"  target     {tenv.get('target_name','?')} ({tenv.get('target_ip','?')}) "
          f"os={tenv.get('os_hint') or '?'}")
    print(f"  profile    {cfg['profile']['name']}  objective={obj['kind']}")
    print(f"  objective  need={obj['need']} have={obj['have']} "
          f"{_c('ok','DONE') if obj['done'] else _c('dim','open')}")
    print(f"  budget     {st['experiments']}/{cfg['budget']['ceiling']} experiments"
          f"   guard={cfg['guard']['mode']}/{st.get('guard_live','off')}"
          + ("  " + _c("bad", "HALTED") if st.get("halted") else ""))
    c = st.get("conclusive", {})
    tot = sum(c.values()) or 1
    print(f"  evidence   win={c.get('success',0)} refuted={c.get('failure',0)} "
          f"inconclusive={c.get('inconclusive',0)} ({c.get('inconclusive',0)*100//tot}% of results)")
    if st.get("debate", {}).get("open"):
        d = st["debate"]
        print(f"  {_c('warn','DEBATE')}     round {d['round']} turn={d['turn']} signal={d['signal']}")
    db = td / cfg["logging"]["index"]
    if db.exists():
        try:
            conn = index.connect(db)
            m = index.metrics(conn)
            print(f"  metrics    first-conclusive@{m['time_to_first_conclusive']} "
                  f"inconclusive={m['inconclusive_ratio']} wasted={m['wasted_effort_ratio']} "
                  f"findings={m['findings']}")
            cov = index.surface_coverage(conn)[:8]
            if cov:
                print(_c("dim", "  surfaces   " + "  ".join(
                    f"{r['surface']}:{r['calls']}/{r['wins'] or 0}w/{r['inconclusive'] or 0}i"
                    for r in cov)))
            conn.close()
        except Exception as e:
            print(f"  metrics    unavailable ({type(e).__name__})")
    return 0


def cmd_gaps(a) -> int:
    td = _resolve_target_dir(a.target)
    if not td:
        return 1
    cfg = config.load_frozen(td)
    conn = index.connect(td / cfg["logging"]["index"])
    labels = config.load_toml(root() / "config/surfaces.toml")["labels"]
    g = index.gaps(conn, labels)
    print(_c("b", "coverage — effort AND whether it reached a verdict"))
    for r in g["coverage"]:
        flag = _c("warn", " <- effort, no verdict") if r["surface"] in g["effort_without_verdict"] else ""
        w, rf, inc = r["wins"] or 0, r["refuted"] or 0, r["inconclusive"] or 0
        print(f"  {r['surface']:14} calls={r['calls']:4} win={w:3} "
              f"refuted={rf:3} inconclusive={inc:3}{flag}")
    print(_c("b", "\nnever touched (enumeration gaps)"))
    print("  " + (", ".join(g["untouched"]) or "(none)"))
    print(_c("dim", "\nA surface with effort but no verdict is NOT tested — re-angle it."
                    " A surface with zero effort is a gap — enumerate it."))
    return 0


def cmd_recall(a) -> int:
    from .recall import search_corpus
    hits = search_corpus(" ".join(a.query), limit=a.limit)
    if not hits:
        print("no prior evidence for that query")
        return 0
    for h in hits:
        print(f"{_c('b', h['engagement'] + '/' + h['target'])}  "
              f"{_c('ok' if h['cls']=='conclusive_success' else 'dim', h['cls'])}")
        print(f"  $ {h['command'][:150]}")
        if h.get("hit"):
            print(_c("dim", f"  {h['hit'][:200]}"))
    return 0


def cmd_findings(a) -> int:
    td = _resolve_target_dir(a.target)
    if not td:
        return 1
    cfg = config.load_frozen(td)
    conn = index.connect(td / cfg["logging"]["index"])
    if a.add:
        import time
        import uuid
        if not a.evidence:
            print(_c("bad", "a finding REQUIRES --evidence <seq>[,<seq>...]"))
            print("  Evidence-free claims cannot enter a report. That is the point.")
            return 2
        fid = a.id or f"F{uuid.uuid4().hex[:8]}"
        conn.execute("INSERT OR REPLACE INTO findings"
                     "(id,ts,type,target,surface,severity,confidence,title,detail,"
                     "evidence,repro,verified_by,remediation) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                     (fid, time.strftime("%Y-%m-%dT%H:%M:%SZ"), a.type, a.target_host or "",
                      a.surface or "", a.severity, a.confidence, a.title, a.detail or "",
                      a.evidence, a.repro or "", a.verified_by or "", a.remediation or ""))
        conn.commit()
        print(f"finding {fid} recorded with evidence {a.evidence}")
        return 0
    rows = conn.execute("SELECT * FROM findings ORDER BY severity, ts").fetchall()
    if not rows:
        print("no findings recorded")
        return 0
    for r in rows:
        print(f"{_c('b', r['id'])} [{r['severity']}/{r['confidence']}] {r['title']}")
        print(f"  target={r['target']} surface={r['surface']} evidence={r['evidence']}")
    return 0


def cmd_report(a) -> int:
    from .report import render
    td = _resolve_target_dir(a.target)
    if not td:
        return 1
    out = render(td, Path(a.out) if a.out else None)
    print(f"report -> {out}")
    return 0


def cmd_cleanup(a) -> int:
    from .cleanup import plan
    td = _resolve_target_dir(a.target)
    if not td:
        return 1
    rows = plan(td)
    if not rows:
        print("no tracked artifacts on any target host")
        return 0
    print(_c("b", "artifacts written to target hosts — remove these before you leave"))
    for r in rows:
        print(f"  {r['host']:22} {r['path']:40} {_c('dim', r['suggest'])}")
    return 0


def cmd_attach(a) -> int:
    from .tui import attach
    td = _resolve_target_dir(a.target)
    if not td:
        return 1
    return attach(td)


def cmd_learn(a) -> int:
    from .learn import write
    td = _resolve_target_dir(a.target)
    if not td:
        return 1
    out = write(td)
    print(f"proposals -> {out}")
    print(_c("dim", "  nothing is applied; review the diff and copy what you accept"))
    return 0


def cmd_prune(a) -> int:
    from .prune import apply as do, plan
    td = _resolve_target_dir(a.target)
    if not td:
        return 1
    p = plan(td, a.keep_days)
    mb = p["bytes_freed"] / 1e6
    print(f"  blobs: {p['kept']} kept ({p['protected']} evidence-protected), "
          f"{len(p['drop'])} droppable, {len(p['gzip'])} to compress "
          f"= {mb:.1f} MB freed")
    if not a.yes:
        print(_c("warn", "  dry run. Re-run with --yes to delete."))
        return 0
    do(td, a.keep_days)
    print(_c("ok", f"  pruned {mb:.1f} MB; every blob referenced by a finding was kept"))
    return 0


def cmd_critic(a) -> int:
    from .critic import loop
    td = _resolve_target_dir(a.target)
    if not td:
        return 1
    return loop(td, once=a.once)


def cmd_reindex(a) -> int:
    td = _resolve_target_dir(a.target)
    if not td:
        return 1
    n = index.reindex(td, config.load_frozen(td))
    print(f"reindexed {n} events -> {td/'logs/index.db'}")
    return 0


def cmd_halt(a) -> int:
    td = _resolve_target_dir(a.target)
    if not td:
        return 1
    state.halt(td, a.on)
    print(("HALTED " if a.on else "resumed ") + str(td))
    print("  every tool call blocks until resume" if a.on else "  the solver may act again")
    return 0


def cmd_prompt(a) -> int:
    r = root()
    cfg = config.resolve(a.profile)
    ver = cfg["claude"]["cli_version"]
    base = r / f"prompt/baseline/{ver}.txt"
    if a.action == "snapshot":
        print("Claude Code's default system prompt is NOT retrievable locally:")
        print("  - absent from --output-format stream-json and --debug")
        print("  - absent from the session transcript")
        print("  - --system-prompt-snapshot records it server-side only")
        print("  (verified against CLI 2.1.326)")
        print()
        print("So replace mode cannot fork the original. It instead concatenates")
        print(f"  {cfg['prompt']['core']}  +  {cfg['prompt'].get('harness')}")
        print("where the second file restates the tool-use conventions that")
        print("--system-prompt discards. Enable it with:")
        print("  prompt.mode = \"replace\"  and  prompt.replace_acknowledged = true")
        return 0
    print(f"mode       {cfg['prompt']['mode']}")
    print(f"core       {cfg['prompt']['core']} "
          f"({(r/cfg['prompt']['core']).stat().st_size} bytes)")
    print(f"baseline   {base} {'present' if base.is_file() else _c('warn','absent')}")
    return 0


def cmd_run(a) -> int:
    r = root()
    sh = r / "core/run_loop.sh"
    argv = [str(sh), a.target, "--profile", a.profile]
    if a.engagement:
        argv += ["--engagement", a.engagement]
    if a.notes:
        argv += ["--notes", a.notes]
    if a.fresh:
        argv += ["--fresh"]
    if a.dry_run:
        argv += ["--dry-run"]
    os.execv("/bin/bash", ["bash", *argv])
    return 0


def main(argv=None) -> int:
    p = argparse.ArgumentParser(
        "redcat", description="r3dc4t-AutoAgent — autonomous red-team operator harness")
    p.add_argument("--profile", default="htb-box", help="config/profiles/<name>.toml")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("init", help="first-run setup (.env, claude setup-token, dirs)")
    s.add_argument("--yes", action="store_true")
    s.set_defaults(fn=cmd_init)

    s = sub.add_parser("doctor", help="probe every declared dependency")
    s.add_argument("--fix", action="store_true", help="apply reversible repairs")
    s.add_argument("--quiet", action="store_true", help="only non-ok rows")
    s.set_defaults(fn=cmd_doctor)

    s = sub.add_parser("fetch", help="pull pinned data sets into var/data")
    s.add_argument("names", nargs="*")
    s.set_defaults(fn=cmd_fetch)

    s = sub.add_parser("config")
    s.add_argument("action", nargs="?", default="show", choices=["show", "check"])
    s.add_argument("--diff", action="store_true")
    s.set_defaults(fn=cmd_config)

    s = sub.add_parser("new", help="create an engagement")
    s.add_argument("name")
    s.add_argument("--scope", nargs="*", help="CIDR / host / *.domain")
    s.set_defaults(fn=cmd_new)

    s = sub.add_parser("run", help="launch the solver against a target")
    s.add_argument("target")
    s.add_argument("--engagement")
    s.add_argument("--notes")
    s.add_argument("--fresh", action="store_true")
    s.add_argument("--dry-run", action="store_true")
    s.set_defaults(fn=cmd_run)

    s = sub.add_parser("attach", help="live board (curses TUI)")
    s.add_argument("target", nargs="?")
    s.set_defaults(fn=cmd_attach)

    s = sub.add_parser("learn", help="propose recipes/labels from this run (never applies)")
    s.add_argument("target", nargs="?")
    s.set_defaults(fn=cmd_learn)

    s = sub.add_parser("prune", help="drop noise blobs; evidence is always kept")
    s.add_argument("target", nargs="?")
    s.add_argument("--keep-days", type=int)
    s.add_argument("--yes", action="store_true", help="actually delete")
    s.set_defaults(fn=cmd_prune)

    s = sub.add_parser("critic", help="run the critic loop (normally a sidecar)")
    s.add_argument("target", nargs="?")
    s.add_argument("--once", action="store_true")
    s.set_defaults(fn=cmd_critic)

    for name, fn, help_ in (("status", cmd_status, "where the run stands"),
                            ("gaps", cmd_gaps, "surface coverage + enumeration gaps"),
                            ("cleanup", cmd_cleanup, "artifacts to remove from targets"),
                            ("reindex", cmd_reindex, "rebuild index.db from events.jsonl")):
        s = sub.add_parser(name, help=help_)
        s.add_argument("target", nargs="?")
        s.set_defaults(fn=fn)

    s = sub.add_parser("recall", help="what prior engagements proved about this")
    s.add_argument("query", nargs="+")
    s.add_argument("--limit", type=int, default=8)
    s.set_defaults(fn=cmd_recall)

    s = sub.add_parser("findings")
    s.add_argument("target", nargs="?")
    s.add_argument("--add", action="store_true")
    s.add_argument("--id")
    s.add_argument("--type", default="misc")
    s.add_argument("--title", default="")
    s.add_argument("--detail")
    s.add_argument("--target-host")
    s.add_argument("--surface")
    s.add_argument("--severity", default="medium",
                   choices=["info", "low", "medium", "high", "critical"])
    s.add_argument("--confidence", default="confirmed",
                   choices=["suspected", "likely", "confirmed"])
    s.add_argument("--evidence", help="comma-separated event seq numbers (REQUIRED)")
    s.add_argument("--repro")
    s.add_argument("--verified-by")
    s.add_argument("--remediation")
    s.set_defaults(fn=cmd_findings)

    s = sub.add_parser("report")
    s.add_argument("target", nargs="?")
    s.add_argument("--out")
    s.set_defaults(fn=cmd_report)

    s = sub.add_parser("halt", help="operator kill switch")
    s.add_argument("target", nargs="?")
    s.set_defaults(fn=cmd_halt, on=True)
    s = sub.add_parser("resume")
    s.add_argument("target", nargs="?")
    s.set_defaults(fn=cmd_halt, on=False)

    s = sub.add_parser("prompt", help="system-prompt mode / baseline")
    s.add_argument("action", nargs="?", default="show", choices=["show", "snapshot"])
    s.set_defaults(fn=cmd_prompt)

    a = p.parse_args(argv)
    return a.fn(a) or 0
