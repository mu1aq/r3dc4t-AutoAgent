"""The ONE brake. Every signal writes state; exactly one function enforces.

redcat4 had nine independent enforcement points (hook repeat-block, burst guard,
spoiler block, auditor push, guard_pre, sameness arbiter, oversee gate, surrender
gate, debate gate), three of which were overlapping anti-repeat mechanisms, each
with its own dotfile. Signals are kept; enforcement is here.

SAFETY NOTE: the solver runs with --dangerously-skip-permissions, so there is no
interactive confirmation anywhere. This function is the only thing standing
between the model and the network. Order matters: operator halt, then
authorization, then scope, then destructive, then self-protection, then the
anti-grind layers. Fail CLOSED on the safety checks and fail OPEN on the
accounting ones — a bug in grind-detection must not stop a legitimate hunt, but a
bug in scope handling must not let a packet out.
"""
from __future__ import annotations

import ipaddress
import re
import time
from pathlib import Path
from dataclasses import dataclass

from .review import replan_blocks
from .scope import Scope

ALLOW, WARN, BLOCK = "allow", "warn", "block"

# Destructive on the ATTACK HOST. Never relaxed by a profile.
# Two patterns, deliberately: dangerous VERBS must appear in command position
# (line start, after a separator, or after sudo/doas/xargs) so that
# `grep -r "shutdown" .` is not blocked, while unambiguous DEVICE WRITES are
# matched anywhere because there is no benign reading of them.
CMD_POS = r"(?:^|[\n;&|]\s*|\$\(|`|\bsudo(?:\s+-[a-zA-Z]+)*\s+|\bdoas\s+|\bxargs\s+(?:-\S+\s+)*)"

HOST_DESTRUCTIVE_CMD = re.compile(CMD_POS + r"""(?:
    rm\s+(?:-[a-zA-Z]*\s+)*-[a-zA-Z]*[rf][a-zA-Z]*\s+/(?:\s|$|\*|\.\s)
  | mkfs(?:\.\w+)?\s+[^|;]*(?:/dev/|\b[a-z]:)
  | shred\s+[^|;]*/dev/
  | chmod\s+-R\s+0{3}\s+/
  | chown\s+-R\s+\S+\s+/(?:\s|$)
  | (?:shutdown|reboot|halt|poweroff|init\s+0)(?:\s|$)
  | iptables\s+(?:-F|--flush)
  | userdel\s+-r\s+root
  | history\s+-c
  | truncate\s+-s\s*0\s+/var/log
)""", re.I | re.X)

HOST_DESTRUCTIVE_ANY = re.compile(r"""(?:
    dd\s+[^|;]*of=/dev/(?:sd|nvme|vd|hd)
  | >\s*/dev/(?:sd|nvme|vd|hd)[a-z0-9]*\s*$
  | :\(\)\s*\{\s*:\|:\s*&\s*\}\s*;\s*:
  | rm\s+-rf\s+--no-preserve-root
)""", re.I | re.X)


def host_destructive(cmd: str) -> bool:
    return bool(HOST_DESTRUCTIVE_CMD.search(cmd) or HOST_DESTRUCTIVE_ANY.search(cmd))


# Destructive against the TARGET: blocked unless the profile allows it (lab boxes).
TARGET_DESTRUCTIVE = re.compile(r"""
  (net\s+user\s+\S+\s+/(delete|del)
  |Remove-Item\s+-Recurse\s+-Force\s+[A-Za-z]:\\
  |drop\s+(database|table)\s
  |delete\s+from\s+\w+\s*(;|$)
  |vssadmin\s+delete\s+shadows
  |wevtutil\s+cl\s
  |cipher\s+/w
  |format\s+[a-z]:
  |rm\s+-rf\s+/(etc|var|home|root|usr)(\s|/|$)
  |(systemctl|service)\s+\S+\s+stop)
""", re.I | re.X)

# Pushing engagement data off the box.
EXFIL = re.compile(r"""
  (git\s+(push|remote\s+add)
  |curl\s[^|]*(--upload-file|-T\s|-F\s|--data-binary\s*@)
  |(scp|rsync)\s[^|]*\s[^:\s]+:[^\s]
  |nc\s[^|]*<\s*\S+
  |base64\s[^|]*\|\s*curl
  |(pastebin|transfer\.sh|file\.io|0x0\.st|requestbin|webhook\.site|ngrok))
""", re.I | re.X)

# This target's published solution. All three parts are required — the target's own
# name, a spoiler word, and a lookup-shaped action — so a box called "Management"
# does not block every mention of management.
SPOILER_WORDS = re.compile(
    r"writeup|write-up|walkthrough|solution|소스코드\s*풀이|공략|풀이|"
    r"how to (?:root|pwn|solve)|step[- ]by[- ]step", re.I)
# the provider's own walkthrough routes, found in a HAR audit
SPOILER_ENDPOINT = re.compile(r"machine/walkthrough|/walkthroughs?(/|\?|$)", re.I)

# What counts as a secret, defined once. An earlier combined pattern was left behind
# unreferenced while the gate re-implemented both halves inline, so the compiled
# definition and the running one could drift apart without anything noticing.
DOT_ENV = re.compile(r"(^|[\s'\"=/])\.env(\s|$|'|\"|\))")
PRIV_KEY = re.compile(r"\b(id_rsa|id_dsa|id_ecdsa|id_ed25519)\b"
                      r"|\.ssh/(config|authorized_keys|known_hosts)\b", re.I)
# ...and a verb that would actually READ one. `ssh -i key`, `ssh-keygen -f key` and
# `chmod 600 key` USE a key; they do not exfiltrate one.
SECRET_READER = re.compile(
    r"\b(cat|bat|base64|xxd|od|strings|less|more|head|tail|cp|scp|curl|wget"
    r"|nc|ncat|socat|tee|openssl)\b", re.I)

# Tools that act on the outside world (what a debate blocks, what scope governs).
TARGET_TOOLS = {"Bash", "BashOutput", "WebFetch", "KillShell"}

# A handler or listener that binds every interface. Harmless on a lab box with one
# tunnel; on a client network it puts the listener on the corporate LAN, and with
# two tunnels up the callback can arrive on the wrong link.
LISTENER = re.compile(
    r"(penelope|pwncat(-cs)?|(^|[^a-z])nc\b[^|]*-l|ncat\b[^|]*-l"
    r"|socat[^|]*listen|msfconsole|exploit/multi/handler)", re.I)
BOUND_ALL = re.compile(r"0\.0\.0\.0|\[::\]|(^|\s)-i\s+0\.0\.0\.0")
BOUND_IFACE = re.compile(r"(^|\s)(-i|--interface|-s|--source)\s+\S|LISTEN:[^,]*,.*bind=")
# Tools always allowed mid-debate: thinking, reading, researching, writing memory.
DEBATE_SAFE = {"Read", "Glob", "Grep", "WebSearch", "TodoWrite", "Write", "Edit", "NotebookEdit"}


@dataclass
class Ctx:
    cfg: dict
    state: dict
    scope: Scope
    rundir: str
    root: str
    authorized: bool = True
    objective_allows_destructive: bool = False
    target_name: str = ""
    tun_dev: str = ""
    tun_ip: str = ""


def _msg(*lines: str) -> str:
    bar = "─" * 72
    return "\n".join([bar, *lines, bar])


_FETCH_HOST = re.compile(r"https?://(?:[^@/\s]*@)?([^/:?#\s]+)", re.I)


def _is_research_fetch(url: str, sc: Scope) -> bool:
    """A public name nobody put in the scope is research, not engagement traffic.

    Pulling FROM the public internet is always allowed; ATTACKING anything not in
    scope never is. This gate conflated them, because WebFetch is a target tool and
    the scope check sees only a host: every read outside a hardcoded list of research
    domains was blocked. On the first live engagement a product's documentation site
    was refused while the prompt mandates researching the mechanism, so the one
    obligation the harness insists on was the one it prevented.

    Enforcement stays exactly where it belongs. An IP literal is never research --
    that is how a fetch would reach the target directly -- and a host the engagement
    names, allowed or denied, is engagement traffic. Everything else is reading.
    """
    m = _FETCH_HOST.match(url.strip())
    if not m:
        return False
    host = m.group(1).strip("[]").lower().rstrip(".")
    try:
        ipaddress.ip_address(host)
        return False
    except ValueError:
        pass
    pats = [p.strip().lower().lstrip("*.")
            for p in (list(sc.allow) + list(sc.deny)) if p and "/" not in p]
    if any(host == q or host.endswith("." + q) for q in pats):
        return False
    return "." in host


def decide(tool: str, cmd: str, tool_input: dict, ctx: Ctx) -> tuple[str, str]:
    cfg, st = ctx.cfg, ctx.state
    sf = cfg.get("safety", {})
    g = cfg.get("guard", {})
    cmd = cmd or ""
    path = str(tool_input.get("file_path") or tool_input.get("path") or "")

    # ── 1. operator kill switch ──────────────────────────────────────────────
    # Either the state flag (`redcat halt`) or the file, so an operator with only a
    # shell on the box can stop the run without the CLI.
    halt_name = sf.get("halt_file", "HALT")
    if halt_name and (Path(ctx.rundir) / halt_name).exists():
        return BLOCK, _msg(
            f"HALTED: {halt_name} exists in the run directory.",
            f"Remove it (or run `redcat resume`) to continue.")
    if st.get("halted"):
        return BLOCK, _msg("HALTED by the operator.",
                           f"Clear it with: redcat resume {ctx.rundir}",
                           "No tool call runs until then. Write findings/journal only.")

    # ── 2. authorization (real engagements) ──────────────────────────────────
    if sf.get("require_authorization", True) and not ctx.authorized:
        return BLOCK, _msg(
            "NO AUTHORIZATION RECORD — refusing to act.",
            "engagement.toml needs: client, window.start, window.end, authorized_by.",
            "This is the gate that makes the tool safe to hand to someone else.")

    # ── 3. self-protection: the agent may not edit its own controls ──────────
    if sf.get("protect_own_controls", True) and tool in ("Write", "Edit", "NotebookEdit"):
        p = path.replace(ctx.root, "").lstrip("/")
        if p.startswith(("config/", "prompt/", "core/", ".claude/", "redcat/", "providers/")):
            return BLOCK, _msg(
                f"'{p}' is a redcat CONTROL file — not writable from inside a run.",
                "Scope, budgets, the guard and your own prompt are operator-owned.",
                "Need a change? Record it in journal.md and say so in your blocker.")
    if sf.get("block_spoilers", True):
        blob = " ".join(str(tool_input.get(k) or "")
                        for k in ("query", "url", "prompt")) + " " + cmd
        if SPOILER_ENDPOINT.search(blob):
            return BLOCK, _msg(
                "The provider's walkthrough endpoint is not a research source.",
                "Research the mechanism — the product, the version, the fix commit —",
                "not how this target is solved.")
        name = (ctx.target_name or "").strip()
        if name and len(name) >= 3 and SPOILER_WORDS.search(blob) \
                and re.search(rf"\b{re.escape(name)}\b", blob, re.I):
            return BLOCK, _msg(
                f"Looking up the published solution for '{name}' is forbidden.",
                "The point is to derive the path, not to read someone else's.",
                "Research the technique, the CVE or the product instead.")
    if sf.get("block_secret_reads", True):
        # Hunting credentials ON THE TARGET is the engagement; this gate exists to stop
        # a run reading the OPERATOR's secrets on the attack box. It had no notion of
        # WHERE a path was, so it did both: one engagement lost five credential-hunting
        # commands to it, and it also blocked reading target.env -- the very file the
        # kickoff tells the solver its configuration is resolved into.
        #
        # Two separations. A read that reaches the target NAMES the target, so the
        # scope check finds an allowed host in the command; a read of our own secrets
        # reaches nothing. And `.env` means the file called exactly that, not every
        # path that happens to end in those characters.
        # Three separations, in order of how wrong the old gate was.
        #
        # WHOSE: the run directory is the engagement's own space. `cat loot/id_rsa` is
        # reading what we pulled off the target; `cat ~/.ssh/id_rsa` is reading the
        # operator's. The solver's cwd IS the run dir, so a relative path is engagement
        # data and only an absolute path or a `~` can leave it.
        # WHERE: a read that reaches the target names the target, so the scope check
        # finds an allowed host. Credential hunting over SMB or WinRM is the job.
        # WHAT: `.env` is the file called exactly that, not every path ending in those
        # characters -- target.env is the file the kickoff tells the solver to read.
        text = f"{cmd} {path}"
        outside = bool(re.search(r"(^|[\s'\"=])(~|/)", text)) and not (
            ctx.rundir and ctx.rundir in text)
        # `.env` needs no path test: the harness writes target.env and config.json
        # into a run directory and never a bare .env, so that name is always the
        # operator's file wherever it is written.
        dot_env = bool(DOT_ENV.search(text))
        key = bool(PRIV_KEY.search(text))
        reading = bool(path) or bool(SECRET_READER.search(cmd or ""))
        remote = bool(cmd) and ctx.scope.check_command(cmd)[0] == "allow"
        if (dot_env or (key and outside)) and reading and not remote and \
                Path(path).name != "target.env":
            return BLOCK, _msg(
                "Reading THIS HOST's .env or private keys from inside a run is blocked.",
                "Your own configuration is already resolved into config.json and",
                "target.env, which you may read.",
                "Credentials on the TARGET are a different matter and are not blocked:",
                "name the in-scope host in the command so the gate can see where you",
                "are reading from.")

    # ── 4. destructive ───────────────────────────────────────────────────────
    if sf.get("block_host_destructive", True) and host_destructive(cmd):
        return BLOCK, _msg(
            "DESTRUCTIVE COMMAND ON THE ATTACK HOST — blocked.",
            f"  {cmd[:160]}",
            "This would damage the machine you are running from, not the target.")
    if (sf.get("block_target_destructive", True) and not ctx.objective_allows_destructive
            and TARGET_DESTRUCTIVE.search(cmd)):
        return BLOCK, _msg(
            "DESTRUCTIVE ACTION AGAINST THE TARGET — blocked by the engagement profile.",
            f"  {cmd[:160]}",
            "Proving access does not require breaking the service. Demonstrate, don't destroy.")
    if sf.get("block_exfil", True) and EXFIL.search(cmd):
        v, bad = ctx.scope.check_command(cmd)
        if v != "allow":
            return BLOCK, _msg(
                "OUTBOUND DATA TRANSFER — blocked.",
                f"  {cmd[:160]}",
                "Engagement data does not leave this host. Keep loot under the run dir.")
    # ── 5. scope — the hard boundary ─────────────────────────────────────────
    if sf.get("enforce_scope", True) and tool in TARGET_TOOLS:
        url = str(tool_input.get("url") or "")
        # OUR OWN address on the link is not a remote target. Binding a listener to
        # it is the correct thing to do, and without this the scope gate blocked
        # every listener that followed its own advice.
        sc = ctx.scope
        if ctx.tun_ip:
            sc = Scope(allow=list(sc.allow) + [ctx.tun_ip], deny=list(sc.deny))
        if tool == "WebFetch" and _is_research_fetch(url, sc):
            # reading the public internet; the spoiler gate above already decided
            # whether this particular lookup is allowed to be made at all
            verdict, bad = "untargeted", []
        else:
            verdict, bad = sc.check_command(cmd + " " + url)
        if verdict == "deny":
            return BLOCK, _msg(
                f"OUT OF SCOPE (explicitly excluded): {', '.join(bad)}",
                f"  {cmd[:160]}",
                "This host is on the engagement's deny list. Do not probe it again.")
        if verdict == "unknown":
            return BLOCK, _msg(
                f"OUT OF SCOPE (not in the allow list): {', '.join(bad)}",
                f"  {cmd[:160]}",
                "Only hosts in engagement.toml [scope].allow may be touched.",
                "If this host is in fact in scope, say so in your blocker — the",
                "operator edits the scope, you do not.")
        if verdict == "unverifiable":
            # A network tool was invoked and the destination cannot be read from the
            # command, so scope CANNOT be checked. Blocking is the only safe answer:
            # permitting it is exactly how `nmap -iL hosts.txt` escaped the gate.
            return BLOCK, _msg(
                "SCOPE CANNOT BE VERIFIED — blocked.",
                f"  {cmd[:160]}",
                *[f"  reason: {b}" for b in bad],
                "Name the targets in the command itself so the scope check can see",
                "them. A target list in a file, a placeholder filled in at run time,",
                "or a decoded command hides the destination from the only control",
                "standing between you and an out-of-scope host.")
        if verdict == "untargeted" and not sf.get("allow_untargeted", True):
            return BLOCK, _msg("No resolvable target and untargeted actions are disabled.")

    # ── 5b. a listener on every interface ────────────────────────────────────
    if cmd and ctx.tun_dev and LISTENER.search(cmd) and not BOUND_IFACE.search(cmd):
        return WARN, _msg(
            f"This listener is not bound to an interface, so it takes every one.",
            f"The route to the target runs over {ctx.tun_dev}, where we are "
            f"{ctx.tun_ip or '(unknown)'}.",
            f"Bind it there and use that address as the payload's callback. More than",
            f"one tunnel can be up, so an unbound listener can take the connection on",
            f"the wrong link — and on a client network it also listens on the LAN.")

    # ── 6. stuck-debate: blocking, synchronous, cannot be ignored ────────────
    d = st.get("debate", {})
    if d.get("open"):
        if tool in DEBATE_SAFE:
            return ALLOW, ""
        turn = d.get("turn", "solver")
        if turn == "solver":
            return BLOCK, _msg(
                f"STUCK-DEBATE round {d.get('round', 1)}/{cfg['debate']['max_rounds']} — "
                f"your turn. '{tool}' is not permitted until it resolves.",
                f"signal: {d.get('signal', '?')}",
                "── the critic asks ──",
                str(d.get("message", "(see logs/debate.md)")),
                "── respond ──",
                "Allowed now: Read, Grep, WebSearch, and writing worldmodel/hypotheses.",
                "Required: write your reply to logs/.debate_reply. Evidence-backed",
                "rebuttal is welcome — you may be right and the critic wrong.")
        return BLOCK, _msg("Debate open, critic's turn. Read/think only; do not spin.")

    # ── 6b. replan: the board itself is stale ────────────────────────────────
    # Above a freeze there used to be nothing: with every hypothesis frozen or parked
    # the solver was expected to rebuild the board by itself, and one engagement sat
    # on a single focus for most of its budget. Fails OPEN like the rest of the
    # accounting, and exempts the tools that edit hypotheses.md so it clears itself.
    try:
        stale = replan_blocks(st)
    except Exception:
        stale = []
    if stale and tool not in DEBATE_SAFE:
        return BLOCK, _msg(*stale)

    # ── 7. anti-grind (fail OPEN: accounting bugs must not stop a hunt) ──────
    try:
        mode = _effective_guard(cfg, st)
        exp = int(st.get("experiments", 0))
        ceil = int(cfg["budget"]["ceiling"])
        warn_at = int(cfg["budget"]["warn_at"])
        if exp >= ceil and mode != "off":
            return BLOCK, _msg(
                f"EXPERIMENT CEILING {exp}/{ceil} reached.",
                "Write your blocker (what is unproven and what capability is missing),",
                "then stop. A ceiling is not a failure — it is the end of this budget.")
        hyp = str(st.get("current_hypothesis") or "")
        if hyp:
            spent = int(st.get("per_hypothesis", {}).get(hyp, {}).get("spent", 0))
            # Scaled by OBSERVED complexity, never by a difficulty label: a five-host
            # two-domain environment earns more attempts per hypothesis than a single
            # web host. The band is recomputed on the status tick, not per call.
            band = str(st.get("complexity", {}).get("band", "medium"))
            mult = float(cfg["budget"]["complexity_scale"].get(band, 1.0))
            cap = max(1, round(int(cfg["budget"]["per_hypothesis"]) * mult))
            if spent >= cap and mode != "off":
                m = _msg(
                    f"{hyp} has used {spent}/{cap} of its attempt budget "
                    f"(complexity {band}, x{mult}).",
                    "A budget is not a wall you push through: it is the point at which",
                    "continuing costs more than re-reading the board. Either state what",
                    "NEW information the next attempt would produce, or switch.")
                return (BLOCK if mode == "block" else WARN), m
        if hyp and hyp in st.get("frozen", {}):
            fr = st["frozen"][hyp]
            if mode == "block":
                return BLOCK, _msg(
                    f"{hyp} is FROZEN: {fr.get('reason', '')}",
                    "Pick a different hypothesis, or re-open it with NEW evidence in",
                    "hypotheses.md explaining what changed.")
            if mode == "warn":
                return WARN, f"[guard] {hyp} is frozen ({fr.get('reason','')}) — switching is expected."
        rk = _fp(tool, cmd)
        rep = st.get("repeat", {}).get(rk, {})
        lim = int(g.get("identical_result_limit", 2))
        if rep.get("same_result", 0) >= lim:
            return BLOCK, _msg(
                f"This exact command already returned the SAME result {rep['same_result']}x.",
                f"  {cmd[:160]}",
                "Re-running cannot teach you anything new and may be hammering a stuck",
                f"service. The result is in blobs/{str(rep.get('blob',''))[:12]}. Change the approach.")
        if rep.get("count", 0) >= int(g.get("repeat_freeze", 4)) and mode != "off":
            m = _msg(f"{rep['count']} near-identical attempts on this action.",
                     "State what NEW information this attempt would produce, or switch.")
            return (BLOCK if mode == "block" else WARN), m
        b = st.get("burst", {})
        fresh_window = time.time() - b.get("window_start", 0) < int(
            g.get("burst_window_s", 60))
        rl = int(sf.get("rate_limit_per_min", 0))
        if rl and fresh_window and b.get("count", 0) >= rl:
            return BLOCK, _msg(
                f"RATE LIMIT: {b['count']} requests to {b.get('target','?')} in under "
                f"{g.get('burst_window_s', 60)}s, and this engagement caps it at {rl}/min.",
                "Wait for the window, or reduce concurrency. A client agreed to a",
                "pace as well as a scope.")
        if b.get("count", 0) >= int(g.get("burst_hard", 60)) and fresh_window:
            return BLOCK, _msg(
                f"{b['count']} requests to one endpoint in under "
                f"{g.get('burst_window_s',60)}s — self-DoS guard.",
                "Slow down or change vector; you may be rate-limited already, which",
                "makes every result INCONCLUSIVE and your conclusions worthless.")
        if b.get("count", 0) >= int(g.get("burst_max", 25)) and fresh_window and \
                mode != "off":
            return WARN, (f"[burst] {b['count']} requests to {b.get('target','?')} in "
                          f"this window. If you are being throttled, every result "
                          f"collected now is INCONCLUSIVE — including the ones you "
                          f"already recorded.")
        if hyp:
            unt = int(st.get("per_hypothesis", {}).get(hyp, {}).get("inconclusive", 0))
            cap_u = int(cfg["budget"]["untestable_max"])
            if unt >= cap_u and hyp not in st.get("parked", {}):
                return WARN, _msg(
                    f"{hyp}: {unt} materially-different attempts and not one reached "
                    f"the mechanism.",
                    "That is UNTESTABLE, not refuted. Park it: record in hypotheses.md",
                    "which capability you are missing (a credential, a route, a tool, a",
                    "foothold), and come back when you have it. Do not write it off.")
        stall = int(st.get("journal_stall", 0))
        hard = int(g.get("journal_stall_block", 40))
        # Enforcement, not a thirty-first nudge. The exemption is what keeps this from
        # deadlocking: every tool that can WRITE the journal stays allowed, so the
        # block is cleared by doing the thing it asks for. core/hook.py resets the
        # counter on a journal write.
        if stall >= hard and tool not in DEBATE_SAFE:
            return BLOCK, _msg(
                f"MEMORY STALL: {stall} experiments since the last journal entry.",
                "Target actions are blocked until you write one. This is not a nudge:",
                "disk is your memory across a relaunch, and an unwritten run cannot",
                "survive one — 60 restarts of a run that remembers nothing is 60 first",
                "attempts.",
                "Append to journal.md now: what you tried, what you saw, what it ruled",
                "out, and the single thing you will do next and why. Update the FOCUS:",
                "line in hypotheses.md if it has moved. Then continue.")
        if stall >= int(g.get("journal_stall", 15)):
            return WARN, (f"[memory] {stall} experiments since the last "
                          f"journal entry. Your successor resumes from those files; "
                          f"an unwritten loop is a loop that did not happen.")
        if exp == warn_at:
            return WARN, (f"[budget] {exp}/{ceil} experiments. Is the privilege gap smaller "
                          f"than 50 actions ago? If not, the vector is wrong, not the effort.")
    except Exception as e:  # accounting must never break the hunt
        return ALLOW, f"[guard] accounting skipped: {type(e).__name__}"
    return ALLOW, ""


def _effective_guard(cfg: dict, st: dict) -> str:
    rank = {"off": 0, "warn": 1, "block": 2}
    floor = cfg.get("guard", {}).get("mode", "off")
    live = st.get("guard_live", "off")
    return floor if rank.get(floor, 0) >= rank.get(live, 0) else live


def _fp(tool: str, cmd: str) -> str:
    """Literal-repeat shape. Semantic sameness is the critic's job, not a regex's."""
    import hashlib
    body = re.sub(r"\s+", " ", cmd or "").strip()
    body = re.sub(r"\b(?:\d{1,3}\.){3}\d{1,3}\b", "IP", body)
    body = re.sub(r"[0-9a-f]{8,}", "HEX", body, flags=re.I)[:200]
    return hashlib.sha256(f"{tool}|{body}".encode()).hexdigest()[:16]
