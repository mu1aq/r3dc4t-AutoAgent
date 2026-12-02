"""Text that DESCRIBES a host is not a command that reaches one.

extract()'s safety net reads an IPv4 literal anywhere in a command as a
destination, which is right for `H=10.9.9.9; curl http://$H/` and wrong for the
two places this project writes prose into a command line. Both were found on live
engagements, and both disabled a mechanism rather than merely annoying someone:

  * A heredoc fed to a pure writer. `cat > worldmodel.md <<EOF` recording "we are
    10.10.15.35/23" was blocked OUT OF SCOPE, and the memory signal then warned
    thirty times for not journaling.
  * The prose flags of a local bookkeeping command. A finding whose --detail named
    the addresses the target had leaked was blocked on those addresses, and
    `redcat hypothesis --refute ... --because "..."` -- the action every brake asks
    for -- was blocked on a filename inside its own reason.

Both exemptions are gated on the command WORD, never on the text: a second
command, a substitution, or a flag that names a host puts the whole string back
under the check.
"""
from __future__ import annotations

import re
import shlex
from pathlib import Path


def _net_tools():
    # imported lazily: scope imports this module, so the dependency runs one way
    from .scope import NET_TOOLS
    return NET_TOOLS


def strip(command: str) -> str:
    """Remove the parts of a command that are prose about hosts, not reaches."""
    return _strip_record_prose(_strip_data_heredocs(command))


# Commands that write or print their input and cannot execute it. The command WORD
# is what makes a heredoc body data rather than code: `bash <<EOF` runs its body,
# `cat > file <<EOF` does not.
_WRITERS = {"cat", "tee", "printf", "echo"}
_HEREDOC = re.compile(r"<<-?\s*(['\"]?)([A-Za-z_]\w*)\1\s*\n(.*?)^\s*\2\s*$",
                      re.S | re.M)


def _strip_data_heredocs(command: str) -> str:
    """Drop heredoc BODIES when the command cannot execute them and touches no network.

    Found on the first live engagement. The agent's memory discipline is a local file
    write -- `cat > worldmodel.md <<EOF` -- and extract()'s safety net reads an IPv4
    literal ANYWHERE in the text as a destination. So a world model recording
    "current: external attacker on tun0 (10.10.15.35/23), gateway 10.10.14.1" was
    blocked OUT OF SCOPE, as was a journal entry that quoted a shell pipeline. The
    agent could not record what it had learned, and the memory signal then warned it
    thirty times for not journaling. Disk-as-memory is how a run survives a context
    window, so this was not a nuisance: it disabled the mechanism.

    Three conditions, all required, and the first is the one that keeps this safe:
      * the command word is a pure writer -- `bash`/`sh`/`python <<EOF` execute their
        body and are therefore never stripped;
      * no token anywhere is a network tool;
      * the text actually contains a heredoc.
    Everything else is scanned exactly as before.
    """
    if "<<" not in command or not _HEREDOC.search(command):
        return command
    stripped = _HEREDOC.sub(lambda m: f"<<{m.group(2)}\n{m.group(2)}", command)
    # Judge the COMMAND, never its data. Tokenising the whole text would read a
    # journal entry that quotes `nmap -p- 10.9.9.9` as an invocation of nmap, which is
    # how a record of a past scan got blocked as a new one.
    try:
        toks = shlex.split(stripped, posix=True)
    except ValueError:
        toks = stripped.split()
    if not toks:
        return command
    # The heredoc belongs to the command it is attached to, not to the first word
    # of the line. `ls -la var/har/ | head; cat >> script.py <<'PY' ...` had its
    # body scanned because the line begins with `ls`, and Python identifiers in
    # that body -- re.I, urllib.error.HTTPError, e.code -- were read as hosts. So
    # every segment that OWNS a heredoc must be a pure writer; one that is not
    # disqualifies the whole command, which keeps `bash <<EOF` scanned.
    owners = [seg for seg in re.split(r"(?:\|\||&&|[;|&])", command) if "<<" in seg]
    for seg in owners:
        try:
            w = shlex.split(seg, posix=True)
        except ValueError:
            w = seg.split()
        if not w or Path(w[0]).name.lower() not in _WRITERS:
            return command
    if any(Path(t).name.lower() in _net_tools() for t in toks):
        return command
    return stripped


# These commands write the local index and open no socket, so the PROSE they carry
# is a description, never a destination. Flags that name a host are NOT in this
# list: --target-host still goes through the net.
_PROSE_FLAGS = ("--title", "--detail", "--rationale", "--repro", "--remediation",
                "--verified-by", "--text", "--note",
                # the board's own reasons, which are prose by definition
                "--claim", "--because", "--missing")
# `hypothesis` was missing, so a board transition -- the action every brake asks
# for -- was blocked on a filename inside its own reason.
_RECORD_CMDS = ("findings", "hypothesis", "note", "notes", "learn")


def _strip_record_prose(command: str) -> str:
    """Drop the VALUES of describe-only flags on a local bookkeeping command.

    Same failure as _strip_data_heredocs, different syntax, seen on the same
    engagement: a finding whose --detail read "the DC leaked 10.8.1.1, 10.8.0.1,
    192.168.37.1" was blocked OUT OF SCOPE. Recording that a host was MENTIONED by the
    target is not touching that host, and the agent said so itself -- "the hook can't
    distinguish describing an address from targeting one". Blocking it means the
    evidence of a leak cannot be written down.

    Safe because of the gate, not the parsing: this only applies when the command word
    is redcat and the subcommand opens no socket. Anything else is returned untouched.
    """
    try:
        toks = shlex.split(command, posix=True)
    except ValueError:
        return command
    if len(toks) < 2 or Path(toks[0]).name.lower() != "redcat":
        return command
    if toks[1] not in _RECORD_CMDS:
        return command
    # A second command could be anything -- but the test has to run on what is
    # LEFT after the prose is dropped, not on the whole string. Prose contains
    # parentheses: a finding whose --detail read "DC01 denies NTLM outright (SMB2
    # session setup ...)" failed this check and was blocked OUT OF SCOPE on the
    # addresses it was describing. Substitutions are different: `$(...)`, `${...}`
    # and backticks EXECUTE inside a double-quoted value, so they disqualify the
    # command wherever they appear.
    if any(x in command for x in ("$(", "${", "`")):
        return command
    rest, out, skip = [], [], False
    for tok in toks:
        if skip:
            skip = False
            continue
        if tok in _PROSE_FLAGS:
            skip = True                            # drop the flag's value, keep the flag
        elif tok.split("=", 1)[0] in _PROSE_FLAGS:
            tok = tok.split("=", 1)[0]
        else:
            rest.append(tok)
        out.append(tok)
    if any(c in " ".join(rest) for c in ";&|<>"):
        return command
    return " ".join(shlex.quote(t) for t in out)
