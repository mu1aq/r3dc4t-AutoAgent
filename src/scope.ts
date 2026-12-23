/** Scope: what we may touch, and what a command is actually touching.
 *
 * The solver runs without interactive confirmation, so the scope check is the
 * hard boundary and this module is the most safety-critical file here.
 *
 * Two design facts carried over from the 2026-12-01 audit, which found 9 of 16
 * out-of-scope vectors unblocked:
 *
 * 1. **Context-based extraction, not pattern-based.** An earlier version treated
 *    any dotted token as a candidate host and filtered with a TLD allowlist. That
 *    read `disk.img` as a hostname, and the cure inverted the failure direction:
 *    a real domain with an unlisted suffix was not recognised as a host at all,
 *    so it took the untargeted->allow path. A token is a host only where the
 *    command's grammar says a host belongs.
 *
 * 2. **A third verdict, `unverifiable`.** "No target because this is local work"
 *    and "a target exists and I cannot see it" are opposite situations.
 *    `nmap -iL hosts.txt`, a URL built from a shell placeholder, and
 *    `base64 -d | sh` all reach the network through a target this module cannot
 *    read. Those are blocked, while `python3 ./exploit.py` still passes.
 */
import * as describing from "./describing.ts";
import { inNetwork, normalizeNumericHost, parseIPv4 } from "./ip.ts";
import { NET_TOOLS } from "./nettools.ts";
import { basename, split } from "./shlex.ts";

// Flags whose VALUE is a file holding the real target list. Unambiguous
// everywhere, so they apply whatever the tool is.
const TARGET_FILE_FLAGS = new Set([
  "-il", "--target-file", "--targets", "--host-file", "--hosts-file",
  "--infile", "--file", "--url-file", "--list",
]);

// ...and the ones that mean a target file to ONE tool and something else to
// another. This is the whole of the per-tool knowledge the gate needs: not a
// compiled archive of every tool's help, six lines for the flags that are
// genuinely overloaded. `-l` is a target list to the ProjectDiscovery tools, a
// LISTEN flag to nc and ncat, and a login name to hydra, so it cannot be global
// in either direction.
const TARGET_FILE_FLAGS_BY_TOOL: Record<string, string[]> = {
  httpx: ["-l", "-list"],
  nuclei: ["-l", "-list"],
  katana: ["-list"],
  dnsx: ["-l", "-list"],
  naabu: ["-l", "-list"],
  subfinder: ["-dL", "-list"],
  hydra: ["-M"],
  medusa: ["-H"],
  masscan: ["-iL"],
};

// flags whose value is a host / url / cidr.
// Only flags whose value is unambiguously a host. `-u` is user:pass in curl,
// mysql and nxc; `-t` is a target in some tools and a tmux pane or a thread count
// in others; `-s` and `-h` are overloaded everywhere. Those are left to the
// strict positional rule and the IP safety net rather than guessed at here.
const HOST_FLAGS = new Set([
  "--host", "--hosts", "--target", "--url", "--uri", "--dc-ip", "--server",
  "--rhost", "--rhosts", "--ip", "--endpoint", "--endpoint-url",
  "-x", "--proxy", "-j", "--jump", "--connect-to", "--resolve",
]);

// `dig [@server] NAME [type]`, `nslookup NAME [server]`, `host NAME [server]`:
// the first positional is what you are ASKING ABOUT, not what you are talking to.
// Without this, `dig @<in-scope> version.bind TXT` was blocked for naming a DNS
// record. This is command grammar, the same kind of fact as "nmap's positional IS
// a host" -- it tells the solver nothing about the target.
const DNS_TOOLS = new Set(["dig", "nslookup", "host", "drill", "kdig", "delv"]);
const DNS_AT_ONLY = new Set(["dig", "kdig", "delv"]);

// openssl writes tuning parameters as `VALUE@PARAM`, which reads as user@host.
// Only these two are in common use, and neither is a resolvable name.
const AT_PARAMS = new Set(["seclevel", "strength", "security_level"]);

// Flags whose value is NEVER a destination, whatever tool is running.
//
// This list used to carry `-d`, and `-d` means data to curl and DOMAIN to
// subfinder -- so `subfinder -d evil.com` had its only destination skipped and
// resolved to `untargeted`, which is allowed. The rule now is the other way
// round: a flag not named here has its value tested as a host like any other
// token, and `isHostlike` in strict mode throws out everything that is not an
// address, a CIDR, a dotted FQDN or a scope match. A wordlist path, a port list,
// a password and a JSON body all fail that test on their own, so the list only
// needs the flags whose value could PASS it and still not be a destination.
//
// Fail closed by default, relax on evidence: an entry belongs here once a real
// command was wrongly blocked, and not before.
const SKIP_VALUE_FLAGS = new Set([
  // output paths, which can look like names
  "-o", "-oa", "-on", "-og", "-ox", "--output", "--out",
  // credentials and identities, which can contain dots
  "--user", "-user", "--username", "--password", "-pw", "--key",
  // openssl tuning, whose values are dotted words
  "-cipher", "--cipher", "-ciphersuites", "--ciphers", "-curves", "-sigalgs",
  // formats and certificate names
  "-f", "--format",
]);

// Indirection that hides the destination entirely.
//
// Every form here was POSIX once, and the six Windows equivalents below all
// returned `untargeted` -- which is ALLOWED -- while their shell counterparts
// returned `unverifiable`, which is blocked. A gate that only recognises one
// dialect fails OPEN on every other, and this is the layer that may not.
const OPAQUE_RE = new RegExp(
  [
    // POSIX shells
    String.raw`base64\s+(-d|--decode)[^|]*\|\s*(ba)?sh`,
    String.raw`\|\s*(ba)?sh\s*$`,
    String.raw`\beval\s`,
    String.raw`\bxxd\s+-r[^|]*\|\s*(ba)?sh`,
    String.raw`python3?\s+-c\s+["'].*b(ase)?64.*decode`,
    String.raw`\$\(curl`,
    "`curl",
    // PowerShell: an encoded command, and the download-and-run idioms. `iex` and
    // `Invoke-Expression` are the `eval` of this dialect; FromBase64String is the
    // decode half of `base64 -d`.
    String.raw`-e(nc|ncodedcommand)?\s+[A-Za-z0-9+/]{40,}={0,2}`,
    String.raw`\b(iex|invoke-expression)\b`,
    String.raw`\|\s*(iex|invoke-expression)\b`,
    String.raw`frombase64string`,
    String.raw`downloadstring|downloadfile|\bwebclient\b`,
    String.raw`\bstart-bitstransfer\b`,
    // cmd.exe and the living-off-the-land downloaders, whose destination is a
    // variable or a file the command line does not show
    String.raw`certutil\s[^|]*-urlcache`,
    String.raw`\bbitsadmin\s`,
    String.raw`\bmshta\s`,
    String.raw`\bregsvr32\s[^|]*scrobj`,
    String.raw`for\s+/f\b`,
    // a variable standing in for the destination, in either Windows dialect
    String.raw`%[A-Za-z_][A-Za-z0-9_]*%`,
  ].join("|"),
  "i",
);

// A UNC path names a host in a position no URL or user@host rule looks at, and
// `copy \\dc01\sysvol\x.ps1 .` resolved to no host at all. An address there is
// already caught by the IPv4 safety net; a NAME was invisible.
const UNC_RE = /(?:^|[\s'"=,(])\\\\([A-Za-z0-9._-]+)\\/g;

// a URL authority, including single-label hosts and bracketed IPv6
const URL_RE = new RegExp(
  String.raw`\b(?:https?|ftp|ftps|ldaps?|smb|cifs|mysql|postgres(?:ql)?|redis|mssql|` +
    String.raw`mongodb|ssh|rdp|vnc|ws|wss|gopher|dict|tftp|telnet)://` +
    String.raw`(?:[^/@\s"']*@)?` + // strip userinfo, keep the real authority
    String.raw`(\[[0-9A-Fa-f:]+\]|[^/\s"'?#:]+)`,
  "gi",
);
const USERAT_RE = /(?:^|[\s=,('"])[A-Za-z0-9._%+-]+@(\[[0-9A-Fa-f:]+\]|[A-Za-z0-9._-]+)/g;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const CIDR_RE = /^(?:\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/;
const IPV6_RE = /^\[?[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7}\]?$/;
const HOSTISH_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const PLACEHOLDER_RE = /\{\}|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|%s|\$\(|`/;
const IPV4_ANYWHERE = /\b(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?\b/g;

// Headers that name WHERE THE REQUEST IS FOR, as opposed to where it claims to
// come from. `curl -H "Host: prod.client.com" https://app.client.com/` reaches
// prod.client.com by virtual-host routing while the gate reads only the URL
// authority -- so an explicitly DENIED host was allowed, which is the one thing
// the deny list exists to prevent. X-Forwarded-For and friends are a CLAIM about
// origin and are deliberately not here; they are not a destination.
const HOST_HEADER_FLAGS = new Set(["-h", "--header"]);
const HOST_HEADER_RE =
  /^\s*(?:host|x-forwarded-host|x-host|:authority)\s*:\s*([^\s,;]+)/i;

// Extensions that are NOT real TLDs. `.sh`, `.so` and `.cd` are countries; the
// two already here are a deliberate trade. `.h` was missing once and
// `curl -sL $B/buffer.h -o ov_buffer.h` was blocked OUT OF SCOPE on its own
// OUTPUT filename.
const FILE_EXT_RE = new RegExp(
  String.raw`\.(py|sh|md|txt|json|ya?ml|toml|log|conf|cfg|ini|db|sqlite|so|dll|` +
    String.raw`exe|bin|img|iso|zip|tar|t?gz|bz2|xz|7z|rar|html?|js|css|php|asp|` +
    String.raw`aspx|jsp|xml|csv|tsv|png|jpe?g|gif|svg|pdf|bak|old|out|tmp|pcap|` +
    String.raw`pcapng|har|ovpn|pem|key|crt|cer|p12|kirbi|ccache|ntds|dit|hash|` +
    String.raw`lst|dic|rule|nse|c|cpp|go|rs|java|rb|pl|ps1|bat|vbs|` +
    String.raw`h|hpp|hxx|cxx|o|obj|asm|patch|diff|lock|sql|jar|war|apk|deb|` +
    String.raw`rpm|whl|pyc|class|ko|elf|dmp|nmap|gnmap|dat|raw|csr|der|jks|` +
    String.raw`p7b|pfx|keytab|pub|sig|asc|md5|sha1|sha256|cap|nessus|xsl|` +
    // Encoded and dumped artefacts this work produces. `payload.b64` was read as
    // a host, so `base64 -d payload.b64 | bash` was blocked as OUT OF SCOPE on a
    // filename instead of as a hidden destination -- still blocked, wrong reason,
    // and the reason is what the model is told.
    String.raw`b64|enc|reg|eml|mbox|jsonl|ndjson|sqlite3|dump|bak2|part)$`,
);

/** Research and package hosts are never engagement targets. A fixed list means
 * every new vendor or docs domain blocks a command the prompt asked for -- a run
 * was refused `community.openvpn.net` while reading the protocol it had just
 * fingerprinted -- so config extends it, and these are the floor rather than the
 * whole policy.
 *
 * NO PROVIDER IS NAMED HERE. A lab's own domains are that lab's to declare, in
 * its profile's `research_hosts` -- `hackthebox.com` was in this list and that is
 * precisely the platform leak the contract exists to prevent: the generic layer
 * knowing one provider by name is how a NEW provider's behaviour came to be
 * decided by HTB's settings. */
export const OFFSITE = new Set([
  "github.com", "raw.githubusercontent.com", "gist.github.com", "codeload.github.com",
  "gist.githubusercontent.com", "objects.githubusercontent.com",
  "exploit-db.com", "www.exploit-db.com",
  "nvd.nist.gov", "cve.mitre.org", "cvedetails.com", "vulners.com",
  "google.com", "www.google.com", "duckduckgo.com", "stackoverflow.com",
  "pypi.org", "files.pythonhosted.org", "registry.npmjs.org", "crates.io",
  "proxy.golang.org", "deb.debian.org", "archive.ubuntu.com", "kali.download",
  "http.kali.org", "api.anthropic.com", "docs.anthropic.com", "claude.ai",
  // vendor advisories and protocol documentation, which "research the mechanism"
  // means in practice
  "community.openvpn.net", "openvpn.net", "docs.microsoft.com",
  "learn.microsoft.com", "msrc.microsoft.com", "support.microsoft.com",
  "datatracker.ietf.org", "www.rfc-editor.org", "rfc-editor.org",
  "web.mit.edu", "www.kerberos.org", "wiki.wireshark.org", "www.wireshark.org",
  "man7.org", "linux.die.net", "www.openssl.org", "openssl-library.org",
  "samba.org", "www.samba.org", "wiki.samba.org", "git.samba.org",
  "sourceware.org", "www.gnu.org", "cwe.mitre.org", "attack.mitre.org",
  "www.cisa.gov", "osv.dev", "security.snyk.io",
  "packetstormsecurity.com", "www.rapid7.com", "github.io", "readthedocs.io",
  "localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]",
]);

let extraOffsite: Set<string> = new Set();

/** `safety.research_hosts` from the frozen config. */
export function setResearchHosts(hosts: Iterable<string>): void {
  extraOffsite = new Set([...hosts].map((h) => String(h).trim().toLowerCase()).filter(Boolean));
}

function clean(tok: string): string {
  return tok.trim().replace(/^[.,;:'"()[\]{}<>]+|[.,;:'"()[\]{}<>]+$/g, "").toLowerCase();
}

/** -> normalised host, or null when the token is not a host.
 *
 * `strict` is for WEAK positions -- a positional argument or a flag value --
 * where a token is frequently not a host at all (`ssh ... id`, `nc -lvnp 4444`,
 * `chisel client ...`, `nmap --script-help vuln`). There we require an address, a
 * CIDR, a dotted FQDN, or a scope match. STRONG positions (a URL authority, a
 * `user@host`) accept a single-label name, because `http://internal-prod/` is a
 * real destination.
 */
function isHostlike(tok: string, scopePats: string[], strict = false): string | null {
  let t = clean(tok);
  if (!t || PLACEHOLDER_RE.test(tok)) return null;
  if (t.startsWith("[") && t.endsWith("]")) t = t.slice(1, -1);
  if (IPV4_RE.test(t) || CIDR_RE.test(t)) {
    // 0.0.0.0/8 is "this network" (RFC 6890): valid as a source in a bootstrap
    // exchange, never as a destination. Addresses in it appear in command text as
    // fragments of something else -- `0.0.3.17` came out of a version banner --
    // and treating them as targets blocks the command they were quoted in.
    if (inNetwork("0.0.0.0/8", t.split("/")[0])) return null;
    return t;
  }
  const num = normalizeNumericHost(t);
  if (num) return num;
  // All digits, and normalizeNumericHost already had its chance at the decimal-IP
  // encodings, so what is left is a port or a plain number. A URL authority
  // position accepts a single label, and that is how
  // `echo "=== curl -k https://8443 headers ==="` blocked a whole command whose
  // actual target, 10.129.90.195:8443, was in scope.
  if (/^\d+$/.test(t)) return null;
  // Every label numeric, and the address forms above already matched the real
  // addresses, so this is a dotted NUMBER: a version string. `SMB 3.1.1` and a
  // bare `192.168` were read as hostnames and blocked a command whose true target
  // was in scope.
  const bits = t.split(".");
  if (bits.length > 1 && bits.filter(Boolean).every((b) => /^\d+$/.test(b))) return null;
  if (t.includes(":") && IPV6_RE.test(t)) return t;
  // host:port
  if ((t.match(/:/g) ?? []).length === 1 && /^\d+$/.test(t.slice(t.lastIndexOf(":") + 1))) {
    t = t.slice(0, t.lastIndexOf(":"));
  }
  if (!HOSTISH_RE.test(t)) return null;
  // a path or a filename is not a host
  if (t.includes("/") || t.startsWith(".")) return null;
  if (strict && !t.includes(".") && !scopePats.some((q) => t === q || t.endsWith("." + q))) {
    return null;
  }
  if (FILE_EXT_RE.test(t)) return null;
  return t;
}

export interface Extracted {
  hosts: string[];
  why: string[];
}

/** Hosts come only from positions where the grammar puts a host. A non-empty
 * `why` means the command reaches the network through something this module
 * cannot read. */
export function extract(command: string, scopePats: string[] = []): Extracted {
  if (!command) return { hosts: [], why: [] };
  command = describing.strip(command);
  const pats = scopePats.map((p) => p.trim().toLowerCase().replace(/^\*\./, ""));
  const hosts: string[] = [];
  const why: string[] = [];
  const offsite: string[] = [];

  const add = (tok: string, strict = false): void => {
    const h = isHostlike(tok, pats, strict);
    if (!h) return;
    if (OFFSITE.has(h) || extraOffsite.has(h)) {
      // Resolved, just not an engagement target. Tracked separately so the "no
      // target could be resolved" fallback does not fire and block a perfectly
      // ordinary research fetch.
      if (!offsite.includes(h)) offsite.push(h);
      return;
    }
    if (!hosts.includes(h)) hosts.push(h);
  };

  // 0. Safety net: an IPv4 literal or CIDR anywhere in the text is a host,
  //    whatever the grammar says. This recovers `H=10.9.9.9; curl http://$H/` and
  //    `curl http://$(echo 10.9.9.9)/`, where the address never reaches a host
  //    position. It was never the cause of the false positives -- dotted NAMES were.
  for (const m of command.matchAll(IPV4_ANYWHERE)) add(m[0]);

  // 1. URL authorities (userinfo stripped, so http://in-scope@evil/ resolves to evil)
  for (const m of command.matchAll(URL_RE)) add(m[1]);

  // 1b. UNC paths: \\host\share is a destination, and a NAME there was invisible
  for (const m of command.matchAll(UNC_RE)) add(m[1]);

  // 2. user@host
  for (const m of command.matchAll(USERAT_RE)) {
    const end = (m.index ?? 0) + m[0].length;
    // `openssl -cipher DEFAULT@SECLEVEL=0` is a crypto parameter, not a
    // destination, and it blocked a TLS probe whose real target was in scope. The
    // giveaway is what follows: a host is not the left side of an assignment.
    if (end < command.length && command[end] === "=") continue;
    if (AT_PARAMS.has(m[1].toLowerCase())) continue;
    add(m[1]);
  }

  // 3/4. tokenised walk: positional args of net tools, and host-flag values
  let toks: string[];
  try {
    toks = split(command);
  } catch {
    toks = command.split(/\s+/).filter(Boolean);
  }
  // A DNS tool's positionals are the question, not the destination.
  if (toks.length > 0 && DNS_TOOLS.has(basename(toks[0]))) {
    const base0 = basename(toks[0]);
    const plain: number[] = [];
    for (let j = 1; j < toks.length; j++) {
      if (!toks[j].startsWith("-") && !toks[j].startsWith("@")) plain.push(j);
    }
    // dig and friends take the server ONLY as @server, so every positional goes.
    // nslookup/host/drill take `NAME [server]`, so the LAST positional stays.
    const drop = DNS_AT_ONLY.has(base0) ? plain : plain.slice(0, -1);
    for (const j of [...drop].reverse()) toks.splice(j, 1);
  }

  let netSeen = false;
  // The command WORD, for the per-tool flag table. The first token of the
  // segment, or the most recent net tool seen -- `proxychains4 httpx -l x` runs
  // httpx, and the flag belongs to it.
  let toolWord = toks.length > 0 ? basename(toks[0]) : "";
  let i = 0;
  while (i < toks.length) {
    const t = toks[i];
    const base = basename(t);
    if (NET_TOOLS.has(base)) {
      netSeen = true;
      toolWord = base;
      i += 1;
      continue;
    }
    if (base in TARGET_FILE_FLAGS_BY_TOOL) {
      toolWord = base;
      i += 1;
      continue;
    }
    const low = t.toLowerCase();
    const perTool = (TARGET_FILE_FLAGS_BY_TOOL[toolWord] ?? []).map((f) => f.toLowerCase());
    if (TARGET_FILE_FLAGS.has(low) || perTool.includes(low) ||
        (low.startsWith("-") && ["il", "targetfile"].includes(low.replace(/^-+/, "")))) {
      const val = i + 1 < toks.length ? toks[i + 1] : "";
      why.push(
        `target list comes from a file (${val || "unnamed"}) — ` +
          `scope cannot be verified from the command`,
      );
      i += 2;
      continue;
    }
    if (HOST_FLAGS.has(low)) {
      if (i + 1 < toks.length) add(toks[i + 1], true);
      i += 2;
      continue;
    }
    // A header value, which curl takes as one token because it is quoted. Strict,
    // so `-H "Host: internal"` against an in-scope address stays allowed: a
    // single-label vhost nobody put in the scope is not an engagement target.
    if (HOST_HEADER_FLAGS.has(low) || low.startsWith("--header=")) {
      const val = low.startsWith("--header=") ? t.slice("--header=".length)
                                              : (toks[i + 1] ?? "");
      const m = HOST_HEADER_RE.exec(val);
      if (m) add(m[1], true);
      i += low.startsWith("--header=") ? 1 : 2;
      continue;
    }
    if (SKIP_VALUE_FLAGS.has(low)) {
      i += 2;
      continue;
    }
    if (netSeen && !t.startsWith("-")) add(t, true);
    // A tool this list has never heard of is the normal case -- 30 of the net
    // tools installed on the box that found this were absent from NET_TOOLS,
    // including every Kali impacket wrapper, because the list names psexec.py
    // and the package installs impacket-psexec. So a POSITIONAL that is already
    // an address, a CIDR or a dotted FQDN counts wherever it appears:
    // `sslscan dc01.evil.com:443` had no destination at all.
    if (!t.startsWith("-") && !NET_TOOLS.has(base)) add(t, true);
    // a token matching a scope pattern is always a host, wherever it appears
    if (!t.startsWith("-")) {
      const c = clean(t);
      if (pats.some((q) => c === q || c.endsWith("." + q))) add(t, true);
    }
    i += 1;
  }

  // 5. indirection
  if (OPAQUE_RE.test(command)) {
    why.push("the destination is hidden behind decoding or evaluation");
  }
  if (netSeen && PLACEHOLDER_RE.test(command) && hosts.length === 0 && offsite.length === 0) {
    why.push("the target is a placeholder filled in at run time");
  }
  // Deliberately NO "net tool but nothing resolved" rule. Absence of a target is
  // usually a listener (`nc -lvnp 4444`), a --help, or a localhost default, and
  // blocking those breaks ordinary work. We block on EVIDENCE of a hidden
  // destination, not on its absence.
  return { hosts, why };
}

/** kept for callers that only want hosts */
export function extractTargets(command: string, scopePatterns: string[] = []): string[] {
  return extract(command, scopePatterns).hosts;
}

function matchPattern(pattern: string, host: string): boolean {
  let p = pattern.trim().toLowerCase();
  if (!p) return false;
  if (p.includes("://")) p = p.split("://", 2)[1].split("/", 1)[0];
  if (p.includes("/")) return inNetwork(p, host.split("/")[0]);
  if (p.startsWith("*.")) return host === p.slice(2) || host.endsWith(p.slice(1));
  return host === p;
}

export type ScopeVerdict = "deny" | "unknown" | "unverifiable" | "allow" | "untargeted";

export class Scope {
  allow: string[];
  deny: string[];
  /** Ranges DERIVED from the route table: private networks routed through an
   * interface this run created. The check is containment rather than text. */
  pivot: string[];

  constructor(allow: string[] = [], deny: string[] = [], pivot: string[] = []) {
    this.allow = allow;
    this.deny = deny;
    this.pivot = pivot;
  }

  verdict(host: string): "deny" | "allow" | "unknown" {
    for (const p of this.deny) if (matchPattern(p, host)) return "deny"; // deny wins
    for (const p of this.allow) if (matchPattern(p, host)) return "allow";
    if (this.pivot.some((net) => inNetwork(net, host))) return "allow";
    return "unknown";
  }

  /** verdict: deny | unknown | unverifiable | allow | untargeted
   *   deny/unknown  a resolved host is excluded or not allowed
   *   unverifiable  it reaches the network through something unreadable
   *   untargeted    no network target at all (local work) -- safe to permit
   */
  checkCommand(command: string): { verdict: ScopeVerdict; offenders: string[] } {
    const { hosts, why } = extract(command, [...this.allow, ...this.deny]);
    const denied = hosts.filter((h) => this.verdict(h) === "deny");
    if (denied.length > 0) return { verdict: "deny", offenders: denied };
    const bad = hosts.filter((h) => this.verdict(h) !== "allow");
    if (bad.length > 0) return { verdict: "unknown", offenders: bad };
    if (why.length > 0) return { verdict: "unverifiable", offenders: why };
    return hosts.length > 0
      ? { verdict: "allow", offenders: [] }
      : { verdict: "untargeted", offenders: [] };
  }

  static fromEngagement(eng: any): Scope {
    const s = eng?.scope ?? {};
    return new Scope([...(s.allow ?? [])], [...(s.deny ?? [])]);
  }
}

export { parseIPv4 };
