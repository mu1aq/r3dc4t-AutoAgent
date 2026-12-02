"""What the solver is told at launch, and the argv that delivers it.

Separated from redcat/launch.py by responsibility: this module decides the CONTENT
handed to the agent -- the kickoff text and how much journal history it re-hydrates --
while the launcher decides process control. The split matters for one of them: the
kickoff names the interface that carries the route and the address to bind a handler
to, so it can only be composed after the route is resolved. While that order was the
other way round, every first run of a target shipped an empty callback address.
"""
from __future__ import annotations

from pathlib import Path

from . import engagement as E

# the one reader lives with the writer, in engagement
target_env = E.target_env


def _say(m: str = "") -> None:
    print(m, flush=True)


def roll_journal(rundir: Path, cfg: dict) -> None:
    """Bound what each resume re-hydrates."""
    keep = int(cfg["run"]["journal_keep_lines"])
    j = rundir / "journal.md"
    if not (j.is_file() and keep > 0):
        return
    lines = j.read_text(errors="replace").splitlines()
    if len(lines) <= keep:
        return
    head = [l for l in lines[:3] if l.startswith("#")]
    with (rundir / "journal.archive.md").open("a") as fh:
        fh.write("\n".join(lines[len(head):-keep]) + "\n")
    j.write_text("\n".join(head + lines[-keep:]) + "\n")
    _say(f"[journal] rolled {len(lines) - keep} lines to journal.archive.md "
         f"(history; never re-read on resume)")


def _prior_block(rundir: Path, fresh: bool = False) -> str:
    """What a previous engagement against this same target concluded.

    recall.md is PULLED by a query the solver has to think to make, so a second run
    starts from zero on everything the first one mapped -- and two runs against one
    machine built incompatible models of the same service without either seeing the
    other. This pushes the prior conclusions into the first prompt instead.

    Framed as unverified on purpose: a prior run is evidence about the target, not
    authority over it, and the critic's consistency review exists because the old
    conclusion is as likely to be the wrong one as the new.
    """
    if fresh:
        # `run --fresh`: the operator wants this target attempted as if unseen.
        # Carrying a prior world model in makes a second run a continuation, which
        # is normally what you want and is exactly wrong when the question is
        # whether the HARNESS has improved -- the second run would inherit the
        # first one's conclusions and the comparison would measure nothing.
        return ""
    try:
        from . import recall
        prior = recall.prior_worldmodel(rundir, limit=2000)
    except Exception:
        return ""
    if not prior:
        return ""
    body = "\n\n".join(f"### from engagement '{p['engagement']}'\n{p['text']}"
                        for p in prior[:2])
    return (
        "\n\nA PREVIOUS engagement ran against this same machine. Its world model is"
        " below. Treat it as EVIDENCE, not as settled fact: it was written by a run"
        " that did not finish, parts of it may be wrong, and where it disagrees with"
        " what you observe yourself, what you observe wins. Do not re-derive what it"
        " already established, and do say so in the journal when you contradict it.\n"
        + body + "\n")


def build_kickoff(rundir: Path, notes: str, fresh: bool = False) -> str:
    eng = E.load(rundir)
    tenv = target_env(rundir)
    s = eng.get("scope", {})
    rules = eng.get("rules", {}).get("notes", "")
    obj = eng.get("objective", {})
    return f"""Engagement: {eng.get('engagement',{}).get('name','?')}  (profile {eng.get('engagement',{}).get('profile','?')})
Target: {tenv.get('target_name','?')} at target_ip={tenv.get('target_ip','?')} os={tenv.get('os_hint') or 'unknown'}
IN SCOPE (nothing else is reachable): {', '.join(s.get('allow',[])) or '(none)'}
EXCLUDED (deny wins): {', '.join(s.get('deny',[])) or '(none)'}
Rules of engagement: {rules or '(none beyond the core)'}
Route to the target: {tenv.get('tun_dev') or '?'} (we are {tenv.get('tun_ip') or '?'} on that link)
  Bind any listener or handler to {tenv.get('tun_dev') or 'that interface'} and use
  {tenv.get('tun_ip') or 'that address'} as the callback address in a payload. Do NOT
  bind 0.0.0.0: more than one tunnel can be up, so the callback would be able to
  arrive on the wrong link, and on a client network it would also expose the
  listener to the LAN. If the route changes mid-run, target.env and target_health.md
  are rewritten.
Objective: {obj}

Your cwd is this target's directory; all paths relative. Your memory is
worldmodel.md, hypotheses.md, journal.md — READ ALL THREE FIRST (they may already
hold progress; continue, do not restart), then recall.md for what prior
engagements proved about this technology.

Then run the loop from your system prompt until the objective is met and verified.
Keep the three files current every loop. Long or interactive commands go in tmux
session '{tenv.get('tmux_base','rc5')}_main'. Record every finding with
`redcat findings --add --evidence <event seq>` — a claim without evidence cannot
enter the report. {notes}""" + _prior_block(rundir, fresh)


def pin_model(cfg: dict) -> str:
    m = cfg["model"]["orchestrator"]
    pin = cfg["model"]["pin_opus_to"]
    if cfg["model"].get("no_pin"):
        return m
    if m == "opus" or (m.startswith("claude-opus-")
                       and not m.startswith("claude-opus-4-")):
        return pin
    return m


def claude_args(r: Path, cfg: dict, kickoff: str, core: Path) -> list[str]:
    """The argv, assembled and then CHECKED. The shell could not check it."""
    c = cfg["claude"]
    args = ["-p", kickoff, "--model", pin_model(cfg),
            "--output-format", c["output_format"],
            "--setting-sources", c["setting_sources"],
            "--system-prompt-snapshot", cfg["prompt"]["snapshot"]]
    if cfg["prompt"]["mode"] == "replace":
        # replace DISCARDS Claude Code's defaults, which cannot be read back, so the
        # harness-convention supplement is appended to the fork. See prompt/harness.md.
        harness = r / cfg["prompt"].get("harness", "prompt/harness.md")
        args += ["--system-prompt",
                 core.read_text() + harness.read_text()]
    else:
        args += ["--append-system-prompt", core.read_text()]
        if cfg["prompt"]["exclude_dynamic_sections"]:
            args.append("--exclude-dynamic-system-prompt-sections")
    mcp = r / c["mcp_config"]
    if c["strict_mcp_config"] and mcp.is_file():
        args += ["--mcp-config", str(mcp), "--strict-mcp-config"]
    # Autonomous operation. There is no interactive confirmation anywhere, which is
    # why core/hook.py enforces scope, destructive actions and the kill switch.
    if c["dangerously_skip_permissions"]:
        args.append("--dangerously-skip-permissions")
    # The CLI refuses --print with stream-json and no --verbose, and the failure is
    # an immediate exit that looks like a dead hook. Assert instead of hoping.
    if c["output_format"] == "stream-json" and "--verbose" not in args:
        args.append("--verbose")
    return args
