"""Scope: what we may touch, and what a command is actually touching.

With --dangerously-skip-permissions the scope check is the hard boundary, so this
module is the single most safety-critical file in the repo.

v2, after the 2026-12-01 audit found 9 of 16 out-of-scope vectors unblocked. Two
design changes:

1. **Context-based extraction, not pattern-based.** v1 treated any dotted token as a
   candidate host and then filtered with a 55-entry TLD allowlist. That read
   `disk.img` as a hostname, and the cure inverted the failure direction: a real
   domain with an unlisted suffix was not recognised as a host at all, so it took
   the untargeted->allow path. A token is now a host only where the command's
   grammar says a host belongs: a URL authority, a `user@host`, a positional
   argument to a network tool, or the value of a host-taking flag.

2. **A third verdict, `unverifiable`.** v1 had only "no target found", which it
   allowed. But "no target because this is local work" and "a target exists and I
   cannot see it" are opposite situations. `nmap -iL hosts.txt`, a URL built from a
   shell placeholder, and `base64 -d | sh` all reach the network through a target
   this module cannot read. Those are now blocked, while `python3 ./exploit.py`
   still passes.
"""
from __future__ import annotations

import ipaddress
import re
import shlex
from dataclasses import dataclass, field
from pathlib import Path

# ── what counts as reaching the network ──────────────────────────────────────
# A command naming one of these is asserted to touch a host. If it does so and no
# target can be resolved, the result is `unverifiable`, not `untargeted`.
NET_TOOLS = {
    "nmap", "masscan", "rustscan", "zmap", "ping", "ping6", "fping", "hping3",
    "traceroute", "curl", "wget", "httpie", "http", "nikto", "whatweb", "wpscan",
    "gobuster", "ffuf", "feroxbuster", "dirb", "dirsearch", "wfuzz", "nuclei",
    "ssh", "scp", "sftp", "sshpass", "rsync", "telnet", "ftp", "lftp", "tftp",
    "nc", "ncat", "netcat", "socat", "websocat", "openssl",
    "smbclient", "smbmap", "rpcclient", "enum4linux", "nxc", "netexec",
    "crackmapexec", "evil-winrm", "psexec.py", "wmiexec.py", "smbexec.py",
    "secretsdump.py", "getuserspns.py", "getnpusers.py", "getst.py", "getadusers.py",
    "ldapsearch", "ldapdomaindump", "bloodhound-python", "kerbrute", "kinit",
    "mysql", "psql", "mariadb", "mssqlclient.py", "sqlcmd", "redis-cli", "mongo",
    "sqlmap", "hydra", "medusa", "patator", "snmpwalk", "snmp-check", "onesixtyone",
    "showmount", "mount", "dig", "nslookup", "host", "dnsenum", "dnsrecon", "fierce",
    "swaks", "sendemail", "xfreerdp", "rdesktop", "impacket-smbclient",
    "chisel", "ligolo-ng", "ligolo-proxy", "ligolo-agent", "proxychains",
    "proxychains4", "proxytunnel", "iodine", "dnscat2",
}

# flags whose VALUE is a file holding the real target list
TARGET_FILE_FLAGS = {
    "-il", "--target-file", "--targets", "--host-file", "--hosts-file",
    "--infile", "-iL", "--file", "--url-file", "--list",
}

# flags whose value is a host / url / cidr
# Only flags whose value is unambiguously a host. `-u` is user:pass in curl, mysql
# and nxc; `-t` is a target in some tools and a tmux pane or a thread count in
# others; `-s` and `-h` are overloaded everywhere. Those are left to the strict
# positional rule and the IP safety net rather than guessed at here.
HOST_FLAGS = {
    "--host", "--hosts", "--target", "--url", "--uri", "--dc-ip", "--server",
    "--rhost", "--rhosts", "--ip", "--endpoint", "--endpoint-url",
    "-x", "--proxy", "-j", "--jump", "--connect-to", "--resolve",
}
# flags where a value follows that is NOT a host (avoid misreading it as one)
# `dig [@server] NAME [type]`, `nslookup NAME [server]`, `host NAME [server]`: the
# first positional is what you are ASKING ABOUT, not what you are talking to. The
# destination is `@server` for dig and the second positional for the others, both of
# which the normal rules still see. Without this, `dig @<in-scope> version.bind TXT`
# was blocked for naming a DNS record. This is command grammar, the same kind of fact
# as "nmap's positional IS a host" -- it tells the solver nothing about the target.
DNS_TOOLS = {"dig", "nslookup", "host", "drill", "kdig", "delv"}

# openssl writes tuning parameters as `VALUE@PARAM`, which reads as user@host. Only
# these two are in common use, and neither is a resolvable name.
_AT_PARAMS = {"seclevel", "strength", "security_level"}

_SKIP_VALUE_FLAGS = {
    "-o", "-oa", "-on", "-og", "-ox", "-w", "--wordlist", "-p", "--port",
    "--ports", "-e", "-i", "--key", "--password", "-pw", "--user", "-user",
    "--username", "-d", "--data", "--output", "--out", "-f", "--format",
    "-cipher", "--cipher", "-ciphersuites", "--ciphers", "-curves", "-sigalgs",
}

# indirection that hides the destination entirely
OPAQUE_RE = re.compile(r"""
    (base64\s+(-d|--decode)[^|]*\|\s*(ba)?sh
  | \|\s*(ba)?sh\s*$
  | \beval\s
  | \bxxd\s+-r[^|]*\|\s*(ba)?sh
  | python3?\s+-c\s+["'].*b(ase)?64.*decode
  | \$\(curl
  | `curl)
""", re.I | re.X)

# a URL authority, including single-label hosts and bracketed IPv6
_URL = re.compile(
    r"\b(?:https?|ftp|ftps|ldaps?|smb|cifs|mysql|postgres(?:ql)?|redis|mssql|"
    r"mongodb|ssh|rdp|vnc|ws|wss|gopher|dict|tftp|telnet)://"
    r"(?:[^/@\s\"']*@)?"            # strip userinfo, keep the real authority
    r"(\[[0-9A-Fa-f:]+\]|[^/\s\"'?#:]+)", re.I)
_USERAT = re.compile(r"(?:^|[\s=,('\"])[A-Za-z0-9._%+-]+@(\[[0-9A-Fa-f:]+\]|[A-Za-z0-9._-]+)")
_IPV4 = re.compile(r"^(?:\d{1,3}\.){3}\d{1,3}$")
_CIDR = re.compile(r"^(?:\d{1,3}\.){3}\d{1,3}/\d{1,2}$")
_IPV6 = re.compile(r"^\[?[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7}\]?$")
_HOSTISH = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$")
_PLACEHOLDER = re.compile(r"\{\}|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|%s|\$\(|`")

# research and package hosts are never engagement targets
OFFSITE = {
    "github.com", "raw.githubusercontent.com", "gist.github.com", "codeload.github.com",
    "objects.githubusercontent.com", "exploit-db.com", "www.exploit-db.com",
    "nvd.nist.gov", "cve.mitre.org", "cvedetails.com", "vulners.com",
    "google.com", "www.google.com", "duckduckgo.com", "stackoverflow.com",
    "pypi.org", "files.pythonhosted.org", "registry.npmjs.org", "crates.io",
    "proxy.golang.org", "deb.debian.org", "archive.ubuntu.com", "kali.download",
    "http.kali.org", "api.anthropic.com", "docs.anthropic.com", "claude.ai",
    "hackthebox.com", "app.hackthebox.com", "labs.hackthebox.com",
    "localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]",
}


def _norm_numeric_host(tok: str) -> str | None:
    """10.0.0.1 written as 167772161, 0xA000001 or 0012.0000.0000.0001.

    Only an agent routing around the gate writes these, but normalising them is a
    few lines and the alternative is a documented hole.
    """
    t = tok.strip().rstrip(".")
    try:
        if re.fullmatch(r"\d{8,10}", t):
            return str(ipaddress.IPv4Address(int(t)))
        if re.fullmatch(r"0[xX][0-9A-Fa-f]{1,8}", t):
            return str(ipaddress.IPv4Address(int(t, 16)))
        if re.fullmatch(r"0[0-7]{1,3}(\.0[0-7]{1,3}){3}", t):
            parts = [int(p, 8) for p in t.split(".")]
            return str(ipaddress.IPv4Address(bytes(parts)))
    except (ValueError, ipaddress.AddressValueError):
        return None
    return None


def _clean(tok: str) -> str:
    return tok.strip().strip(".,;:'\"()[]{}<>").lower()


def _is_hostlike(tok: str, scope_pats: list[str], strict: bool = False) -> str | None:
    """-> normalised host, or None when the token is not a host.

    `strict` is for WEAK positions — a positional argument or a flag value — where
    a token is frequently not a host at all (`ssh ... id`, `nc -lvnp 4444`,
    `chisel client ...`, `nmap --script-help vuln`). There we require an address, a
    CIDR, a dotted FQDN, or a scope match. STRONG positions (a URL authority, a
    `user@host`) accept a single-label name, because `http://internal-prod/` is a
    real destination.
    """
    t = _clean(tok)
    if not t or _PLACEHOLDER.search(tok):
        return None
    if t.startswith("[") and t.endswith("]"):
        t = t[1:-1]
    if _IPV4.match(t) or _CIDR.match(t):
        # 0.0.0.0/8 is "this network" (RFC 6890): valid as a source in a bootstrap
        # exchange, never as a destination. Addresses in it appear in command text as
        # fragments of something else -- `0.0.3.17` came out of a version banner -- and
        # treating them as targets blocks the command they were quoted in.
        try:
            if ipaddress.ip_address(t.split("/")[0]) in ipaddress.ip_network("0.0.0.0/8"):
                return None
        except ValueError:
            pass
        return t
    num = _norm_numeric_host(t)
    if num:
        return num
    # All digits, and _norm_numeric_host already had its chance at the 8-10 digit
    # decimal-IP encodings, so what is left is a port or a plain number. A URL
    # authority position accepts a single label (`http://internal-prod/` is real), and
    # that is how `echo "=== curl -k https://8443 headers ==="` blocked a whole
    # command whose actual target, 10.129.90.195:8443, was in scope.
    if t.isdigit():
        return None
    # Every label numeric, and _IPV4 above already accepted the real addresses, so
    # this is a dotted NUMBER: a version string. `SMB 3.1.1` and a bare `192.168`
    # were read as hostnames and blocked a command whose true target was in scope.
    # A DNS label may contain digits, but a name whose every label is numeric and
    # which is not a valid address resolves to nothing.
    bits = t.split(".")
    if len(bits) > 1 and all(b.isdigit() for b in bits if b):
        return None
    if ":" in t and _IPV6.match(t):
        return t
    # host:port
    if t.count(":") == 1 and t.rsplit(":", 1)[1].isdigit():
        t = t.rsplit(":", 1)[0]
    if not _HOSTISH.match(t):
        return None
    # a path or a filename is not a host
    if "/" in t or t.startswith("."):
        return None
    if strict and "." not in t and not any(
            t == q or t.endswith("." + q) for q in scope_pats):
        return None
    if re.search(r"\.(py|sh|md|txt|json|ya?ml|toml|log|conf|cfg|ini|db|sqlite|so|dll|"
                 r"exe|bin|img|iso|zip|tar|t?gz|bz2|xz|7z|rar|html?|js|css|php|asp|"
                 r"aspx|jsp|xml|csv|tsv|png|jpe?g|gif|svg|pdf|bak|old|out|tmp|pcap|"
                 r"pcapng|har|ovpn|pem|key|crt|cer|p12|kirbi|ccache|ntds|dit|hash|"
                 r"lst|dic|rule|nse|c|cpp|go|rs|java|rb|pl|ps1|bat|vbs|"
                 # Source and build artefacts. `curl -sL $B/buffer.h -o ov_buffer.h`
                 # was blocked OUT OF SCOPE on the OUTPUT filename: `.c` and `.cpp`
                 # were here and `.h` was not. Only extensions that are NOT real
                 # TLDs go in -- `.sh`, `.so` and `.cd` are countries, and the two
                 # already in this list are a deliberate trade.
                 r"h|hpp|hxx|cxx|o|obj|asm|patch|diff|lock|sql|jar|war|apk|deb|"
                 r"rpm|whl|pyc|class|ko|elf|dmp|nmap|gnmap|dat|raw|csr|der|jks|"
                 r"p7b|pfx|keytab|pub|sig|asc|md5|sha1|sha256|cap|nessus|xsl)$", t):
        return None
    return t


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
    if Path(toks[0]).name.lower() not in _WRITERS:
        return command
    if any(Path(t).name.lower() in NET_TOOLS for t in toks):
        return command
    return stripped


# `redcat findings`/`notes` write to the local index and open no socket, so the PROSE
# they carry is a description, never a destination. Flags that name a host are NOT in
# this list: --target-host still goes through the net.
_PROSE_FLAGS = ("--title", "--detail", "--rationale", "--repro", "--remediation",
                "--verified-by", "--text", "--note")
# `hypothesis` was missing, so `redcat hypothesis --refute H13 --because "..."`
# was blocked OUT OF SCOPE on a filename inside its own reason -- and a board
# transition is the action every brake tells the agent to take.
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


def extract(command: str, scope_pats: list[str] | None = None) -> tuple[list[str], list[str]]:
    """-> (hosts, unverifiable_reasons).

    Hosts come only from positions where the grammar puts a host. A non-empty
    second element means the command reaches the network through something this
    module cannot read.
    """
    if not command:
        return [], []
    command = _strip_data_heredocs(command)
    command = _strip_record_prose(command)
    pats = [p.strip().lower().lstrip("*.") for p in (scope_pats or [])]
    hosts: list[str] = []
    why: list[str] = []
    offsite: list[str] = []

    def add(tok: str, strict: bool = False) -> None:
        h = _is_hostlike(tok, pats, strict=strict)
        if not h:
            return
        if h in OFFSITE:
            # Resolved, just not an engagement target. Tracked separately so the
            # "no target could be resolved" fallback does not fire and block a
            # perfectly ordinary research fetch.
            if h not in offsite:
                offsite.append(h)
            return
        if h not in hosts:
            hosts.append(h)

    # 0. Safety net: an IPv4 literal or CIDR anywhere in the text is a host, whatever
    #    the grammar says. This recovers `H=10.9.9.9; curl http://$H/` and
    #    `curl http://$(echo 10.9.9.9)/`, where the address never reaches a host
    #    position. It was never the cause of v1's false positives — dotted NAMES were.
    for m in re.finditer(r"\b(?:\d{1,3}\.){3}\d{1,3}(?:/\d{1,2})?\b", command):
        add(m.group(0))

    # 1. URL authorities (userinfo stripped, so http://in-scope@evil/ resolves to evil)
    for m in _URL.finditer(command):
        add(m.group(1))
    # 2. user@host
    for m in _USERAT.finditer(command):
        # `openssl -cipher DEFAULT@SECLEVEL=0` is a crypto parameter, not a
        # destination, and it blocked a TLS probe whose real target was in scope. The
        # giveaway is what follows: a host is not the left side of an assignment.
        if m.end() < len(command) and command[m.end()] == "=":
            continue
        if m.group(1).lower() in _AT_PARAMS:
            continue
        add(m.group(1))

    # 3/4. tokenised walk: positional args of net tools, and host-flag values
    try:
        toks = shlex.split(command, posix=True)
    except ValueError:
        toks = command.split()
    net_seen = False
    # A DNS tool's positionals are the question, not the destination.
    if toks and Path(toks[0]).name.lower() in DNS_TOOLS:
        base0 = Path(toks[0]).name.lower()
        plain = [j for j in range(1, len(toks))
                 if not toks[j].startswith(("-", "@"))]
        # dig and friends take the server ONLY as @server, so every positional goes.
        # nslookup/host/drill take `NAME [server]`, so the LAST positional stays.
        drop = plain if base0 in {"dig", "kdig", "delv"} else plain[:-1]
        for j in reversed(drop):
            del toks[j]
    i = 0
    while i < len(toks):
        t = toks[i]
        base = Path(t).name.lower()
        if base in NET_TOOLS:
            net_seen = True
            i += 1
            continue
        low = t.lower()
        if low in TARGET_FILE_FLAGS or (low.startswith("-") and low.lstrip("-") in
                                        {"il", "targetfile"}):
            val = toks[i + 1] if i + 1 < len(toks) else ""
            why.append(f"target list comes from a file ({val or 'unnamed'}) — "
                       f"scope cannot be verified from the command")
            i += 2
            continue
        if low in HOST_FLAGS:
            if i + 1 < len(toks):
                add(toks[i + 1], strict=True)
            i += 2
            continue
        if low in _SKIP_VALUE_FLAGS:
            i += 2
            continue
        if net_seen and not t.startswith("-"):
            add(t, strict=True)
        # a token matching a scope pattern is always a host, wherever it appears
        if not t.startswith("-"):
            c = _clean(t)
            if any(c == q or c.endswith("." + q) for q in pats):
                add(t, strict=True)
        i += 1

    # 5. indirection
    if OPAQUE_RE.search(command):
        why.append("the destination is hidden behind decoding or evaluation")
    if net_seen and _PLACEHOLDER.search(command) and not hosts and not offsite:
        why.append("the target is a placeholder filled in at run time")
    # Deliberately NO "net tool but nothing resolved" rule. Absence of a target is
    # usually a listener (`nc -lvnp 4444`), a --help, or a localhost default, and
    # blocking those breaks ordinary work. We block on EVIDENCE of a hidden
    # destination, not on its absence. The contract that makes this safe is stated
    # for the operator and the agent: name targets as an IP or an FQDN in the
    # command itself (docs/safety.md, prompt/system.md).
    return hosts, why


# kept for callers that only want hosts
def extract_targets(command: str, scope_patterns: list[str] | None = None) -> list[str]:
    return extract(command, scope_patterns)[0]


def _match(pattern: str, host: str) -> bool:
    pattern = pattern.strip().lower()
    if not pattern:
        return False
    if "://" in pattern:
        pattern = pattern.split("://", 1)[1].split("/", 1)[0]
    if "/" in pattern:
        try:
            net = ipaddress.ip_network(pattern, strict=False)
            return ipaddress.ip_address(host.split("/")[0]) in net
        except ValueError:
            return False
    if pattern.startswith("*."):
        return host == pattern[2:] or host.endswith(pattern[1:])
    return host == pattern


@dataclass
class Scope:
    allow: list[str] = field(default_factory=list)
    deny: list[str] = field(default_factory=list)

    def verdict(self, host: str) -> str:
        for p in self.deny:
            if _match(p, host):
                return "deny"
        for p in self.allow:
            if _match(p, host):
                return "allow"
        return "unknown"

    def check_command(self, command: str) -> tuple[str, list[str]]:
        """-> (verdict, offenders).

        verdict: deny | unknown | unverifiable | allow | untargeted
          deny/unknown  a resolved host is excluded or not allowed
          unverifiable  it reaches the network through something unreadable
          untargeted    no network target at all (local work) — safe to permit
        """
        hosts, why = extract(command, self.allow + self.deny)
        denied = [h for h in hosts if self.verdict(h) == "deny"]
        if denied:
            return "deny", denied
        bad = [h for h in hosts if self.verdict(h) != "allow"]
        if bad:
            return "unknown", bad
        if why:
            return "unverifiable", why
        return ("allow", []) if hosts else ("untargeted", [])

    @classmethod
    def from_engagement(cls, eng: dict) -> "Scope":
        s = eng.get("scope", {})
        return cls(allow=list(s.get("allow", [])), deny=list(s.get("deny", [])))
