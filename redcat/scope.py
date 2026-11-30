"""Scope: what we are allowed to touch, and what a command is actually touching.

With --dangerously-skip-permissions there is no interactive brake, so an
out-of-scope target must be BLOCKED by the hook, not warned about. That makes
target extraction a safety-critical function: it must over-detect rather than
under-detect, and an unresolvable target is treated per safety.allow_untargeted.
"""
from __future__ import annotations

import ipaddress
import re
from dataclasses import dataclass, field

# host:port / bare host / url authority / ipv4(+cidr)
_URL = re.compile(r'\b(?:https?|ftp|ldaps?|smb|mysql|redis|mssql)://([^/\s"\']+)', re.I)
_IPV4 = re.compile(r'\b(?:\d{1,3}\.){3}\d{1,3}\b')
_HOST = re.compile(r'\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}\b', re.I)
# things that look like hosts but are not targets
_NOISE = re.compile(
    r'^(?:\d+\.\d+|localhost|127\.0\.0\.1|0\.0\.0\.0|::1|'
    r'.*\.(?:py|sh|md|txt|json|yaml|yml|toml|log|conf|cfg|db|so|dll|exe|zip|tar|gz|'
    r'html|js|css|php|asp|aspx|jsp|xml|csv|png|jpg|pdf|bak|old|out|tmp))$', re.I)
# research/doc hosts are never engagement targets
# A dotted token is a host only if its last label looks like a TLD. redcat4 had no
# such test; here, without it, `dd if=disk.img of=out.img` read as two out-of-scope
# hosts and the hard scope block stopped legitimate local work. Unknown suffixes are
# IGNORED rather than blocked — IPs and anything matching a scope pattern are always
# treated as hosts, which is where the real risk lives.
_TLD = {
    "com","net","org","io","dev","co","edu","gov","mil","int","info","biz","me","ai",
    "app","cloud","sh","xyz","top","ru","cn","de","uk","fr","jp","kr","br","in","nl",
    "eu","us","ca","au","it","es","se","pl","ch","at","be","dk","no","fi","cz","tv",
    # lab / internal suffixes
    "htb","local","lan","internal","intranet","corp","test","localdomain","home","arpa",
}

_OFFSITE = {
    "github.com", "raw.githubusercontent.com", "gist.github.com", "exploit-db.com",
    "www.exploit-db.com", "nvd.nist.gov", "cve.mitre.org", "cvedetails.com",
    "google.com", "www.google.com", "pypi.org", "files.pythonhosted.org",
    "registry.npmjs.org", "crates.io", "api.anthropic.com", "docs.anthropic.com",
    "hackthebox.com", "app.hackthebox.com", "labs.hackthebox.com",
}


def extract_targets(command: str, scope_patterns: list[str] | None = None) -> list[str]:
    """Every host-ish token a command could reach. Over-detects on purpose, but a
    dotted token must have a TLD-looking last label (or match a scope pattern)."""
    if not command:
        return []
    pats = [p.strip().lower().lstrip("*.") for p in (scope_patterns or [])]
    found: list[str] = []
    for m in _URL.finditer(command):
        found.append(m.group(1).split("@")[-1])
    found += _IPV4.findall(command)
    found += _HOST.findall(command)
    out: list[str] = []
    for t in found:
        t = t.strip().strip(".,;:'\"()[]{}").lower()
        host = t.rsplit(":", 1)[0] if t.count(":") == 1 and t.rsplit(":", 1)[1].isdigit() else t
        if not host or _NOISE.match(host) or host in _OFFSITE:
            continue
        if not _IPV4.fullmatch(host):
            last = host.rsplit(".", 1)[-1]
            in_scope_pat = any(host == q or host.endswith("." + q) for q in pats)
            if last not in _TLD and not in_scope_pat:
                continue
        if host not in out:
            out.append(host)
    return out


def _match(pattern: str, host: str) -> bool:
    pattern = pattern.strip().lower()
    if not pattern:
        return False
    if "/" in pattern:                      # CIDR
        try:
            net = ipaddress.ip_network(pattern, strict=False)
            return ipaddress.ip_address(host) in net
        except ValueError:
            return False
    if pattern.startswith("*."):            # wildcard domain
        suf = pattern[1:]
        return host == pattern[2:] or host.endswith(suf)
    return host == pattern


@dataclass
class Scope:
    allow: list[str] = field(default_factory=list)
    deny: list[str] = field(default_factory=list)

    def verdict(self, host: str) -> str:
        """-> 'deny' | 'allow' | 'unknown'. deny always wins."""
        for p in self.deny:
            if _match(p, host):
                return "deny"
        for p in self.allow:
            if _match(p, host):
                return "allow"
        return "unknown"

    def check_command(self, command: str) -> tuple[str, list[str]]:
        """-> (verdict, offending_hosts). Empty target list -> 'untargeted'."""
        hosts = extract_targets(command, self.allow + self.deny)
        if not hosts:
            return "untargeted", []
        bad = [h for h in hosts if self.verdict(h) != "allow"]
        if any(self.verdict(h) == "deny" for h in hosts):
            return "deny", [h for h in hosts if self.verdict(h) == "deny"]
        return ("allow", []) if not bad else ("unknown", bad)

    @classmethod
    def from_engagement(cls, eng: dict) -> "Scope":
        s = eng.get("scope", {})
        return cls(allow=list(s.get("allow", [])), deny=list(s.get("deny", [])))
