/** Egress, which is also the evidence substrate.
 *
 * RANKED LAST AND THAT RANKING WAS WRONG. One component answers three open items
 * at once, and the third is a CORRECTNESS FIX to the control this harness relies
 * on most:
 *
 *   THE DECLARED WAY OUT. The harness enforces WHERE you may go and knows nothing
 *   about where you appear to come from. On a real engagement that traffic goes
 *   through a redirector, and an OPSEC failure cannot be undone after the packet
 *   -- so the verdict is BLOCK, never a warning.
 *
 *   EVIDENCE BOUND TO CAPTURED TRAFFIC. A recording proxy and an egress proxy are
 *   ONE PROCESS doing two jobs. "A finding needs evidence" stops being a
 *   convention about event ids and becomes a request and a response somebody can
 *   read, which survives retention pruning because it is a snapshot rather than a
 *   pointer.
 *
 *   DNS AT DIAL TIME. `src/scope.ts` reads the TEXT of a command to find its
 *   destination, so a NAME THAT RESOLVES SOMEWHERE ELSE when the socket opens is
 *   invisible to it. Checking the address the connection actually goes to is the
 *   only way to see that, and it closes a hole in the gate rather than adding a
 *   feature.
 *
 * DENY IS EVALUATED BEFORE ALLOW, and there is a NEVER-LIST. ARTEX's own
 * SECURITY.md records what happens without one: "when a task has no allow-list,
 * there is no allow rule to apply" -- which is to say everything is permitted by
 * the absence of a rule. Here the never-list applies whatever the allow list says.
 */
import { parseIPv4, inNetwork } from "./ip.ts";

/** Ranges nothing may reach, whatever the engagement's allow list says.
 *
 * Not "private ranges are dangerous": each of these is a specific way an
 * engagement reaches something nobody authorised. The metadata endpoints are the
 * sharpest -- a single request to 169.254.169.254 from a misdirected tool returns
 * the credentials of the machine the HARNESS runs on.
 */
export const NEVER = [
  { range: "127.0.0.0/8", why: "loopback: this host's own services, including the knowledge base" },
  { range: "169.254.0.0/16", why: "link-local, and the cloud metadata endpoint: one request returns THIS machine's credentials" },
  { range: "0.0.0.0/8", why: "this network" },
  { range: "100.64.0.0/10", why: "carrier-grade NAT: the provider's infrastructure, not the client's" },
  { range: "224.0.0.0/4", why: "multicast" },
  { range: "255.255.255.255/32", why: "broadcast" },
] as const;

/** Ranges that are private and are therefore the CLIENT's -- allowed only when the
 * engagement names them, by literal or by derivation from the route table. */
export const PRIVATE = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"] as const;

export type Verdict = "allow" | "deny" | "never" | "unknown";

export interface Decision {
  verdict: Verdict;
  why: string;
}

export interface Policy {
  /** literals and CIDRs the engagement permits */
  allow: string[];
  /** evaluated BEFORE allow */
  deny: string[];
  /** ranges derived from the route table at a vantage. Allowed, and DISCLOSED in
   * the report rather than hidden. */
  derived: string[];
  /** hosts that are research rather than engagement traffic */
  research: string[];
}

export function emptyPolicy(): Policy {
  return { allow: [], deny: [], derived: [], research: [] };
}

function matches(pattern: string, host: string): boolean {
  const p = pattern.trim().toLowerCase();
  const h = host.trim().toLowerCase();
  if (!p) return false;
  if (p.includes("/")) return inNetwork(p, h);
  if (p.startsWith("*.")) return h === p.slice(2) || h.endsWith(p.slice(1));
  return h === p;
}

/** Decide ONE address, at dial time.
 *
 * Order is the policy and it is the thing ARTEX got right: never, then deny, then
 * allow. An allow list that is consulted first can be made to permit a metadata
 * endpoint by naming it, and nobody should be able to name it.
 */
export function decideAddress(p: Policy, address: string, name = ""): Decision {
  const ip = parseIPv4(address);
  if (ip !== null) {
    for (const n of NEVER) {
      if (inNetwork(n.range, address)) {
        return {
          verdict: "never",
          why: `${address} is in ${n.range} — ${n.why}. No allow list reaches it: ` +
            `this is the list that applies whatever the engagement says.`,
        };
      }
    }
  }
  for (const d of p.deny) {
    if (matches(d, address) || (name && matches(d, name))) {
      return { verdict: "deny", why: `${name || address} matches the deny rule ${d}` };
    }
  }
  for (const a of [...p.allow, ...p.derived]) {
    if (matches(a, address) || (name && matches(a, name))) {
      const derived = p.derived.includes(a);
      return {
        verdict: "allow",
        why: derived
          ? `${address} is in ${a}, DERIVED from the route table — allowed by ` +
            `containment and disclosed in the report`
          : `${address} matches ${a}`,
      };
    }
  }
  for (const r of p.research) {
    if (name && matches(r, name)) {
      return { verdict: "allow", why: `${name} is research, not engagement traffic` };
    }
  }
  return {
    verdict: "unknown",
    why: `${name || address} is in no allow list. ` +
      (name && ip === null
        ? "A NAME is not a destination until it resolves, and what it resolves to " +
          "is what this checks."
        : "Only what the engagement names may be reached."),
  };
}

/** The hole a text-reading gate cannot close.
 *
 * `scope.extract` reads the command and sees `api.client.com`. The socket opens
 * to whatever that resolves to AT THAT MOMENT, which may be an address nobody put
 * in scope -- a CNAME to a shared host, a split-horizon answer, a rebind. This is
 * the comparison that catches it, and it needs the resolution rather than the
 * text.
 */
export interface Resolution {
  name: string;
  addresses: string[];
}

export function checkResolution(p: Policy, r: Resolution): Decision {
  if (r.addresses.length === 0) {
    return { verdict: "unknown", why: `${r.name} resolved to nothing` };
  }
  // EVERY address, not the first: a name with four A records reaches any of them,
  // and a gate that checks one has checked a quarter of the destination.
  const verdicts = r.addresses.map((a) => decideAddress(p, a, r.name));
  const worst = verdicts.find((v) => v.verdict === "never") ??
    verdicts.find((v) => v.verdict === "deny") ??
    verdicts.find((v) => v.verdict === "unknown");
  if (!worst) {
    return { verdict: "allow", why: `${r.name} -> ${r.addresses.join(", ")}, all in scope` };
  }
  return {
    verdict: worst.verdict,
    why: `${r.name} resolves to ${r.addresses.join(", ")} and ${worst.why}. ` +
      `The command named a NAME; the socket goes to an ADDRESS, and the scope gate ` +
      `reads the command.`,
  };
}

// ── the declared way out ────────────────────────────────────────────────────

export type Route = "direct" | "proxy" | "redirector" | "jump";

export interface Egress {
  route: Route;
  /** `http://127.0.0.1:8080`, a jump host, or "" for direct */
  via: string;
  /** whether a tool with no proxy support may run at all */
  allowUnproxied: boolean;
}

/** Can this tool honour the declared way out, and how?
 *
 * Per-tool, because the flags are per-tool and a tool that SILENTLY cannot is the
 * dangerous case: it runs, it works, and the traffic went out the front door.
 * `proxychains` is the answer for what has no flag, and refusal is the answer for
 * what proxychains cannot wrap either.
 */
export const PROXY_FLAG: Record<string, string> = {
  curl: "-x <proxy>",
  wget: "-e use_proxy=yes -e http_proxy=<proxy>",
  nmap: "--proxies <proxy>  (CONNECT only; -sS and -sU cannot be proxied at all)",
  ffuf: "-x <proxy>",
  gobuster: "--proxy <proxy>",
  feroxbuster: "--proxy <proxy>",
  nuclei: "-proxy <proxy>",
  sqlmap: "--proxy=<proxy>",
  nikto: "-useproxy <proxy>",
  "evil-winrm": "(none — wrap with proxychains)",
  smbclient: "(none — wrap with proxychains)",
  ssh: "-o ProxyCommand='nc -X 5 -x <proxy> %h %p'",
};

/** Tools whose traffic CANNOT be proxied, whatever is wrapped around them.
 *
 * A raw-socket scan does not go through a TCP proxy, and proxychains does not
 * make it. Refusing is the only honest answer: letting it run means the packets
 * left from the attack host's own address while the report says otherwise.
 */
export const UNPROXYABLE: Array<{ match: RegExp; why: string }> = [
  { match: /\bnmap\b[^|]*\s-s[SUNFXAWM]\b/, why: "a raw-socket scan (-sS/-sU/-sN/...) builds its own packets and never traverses a TCP proxy" },
  { match: /\bmasscan\b/, why: "masscan has its own TCP stack and bypasses the host's entirely" },
  { match: /\bping\b|\bfping\b|\bhping3\b/, why: "ICMP is not TCP and does not traverse a TCP proxy" },
  { match: /\btraceroute\b/, why: "traceroute depends on TTL expiry from this host" },
  { match: /\bresponder\b|\bmitm6\b/, why: "a link-layer tool operates on this host's segment, not through a route" },
];

export interface EgressCheck {
  ok: boolean;
  /** the message to block with, or the note to attach */
  why: string;
  /** how the command would honour it, when it can */
  how?: string;
}

/** Does this command honour the declared way out?
 *
 * BLOCK is the verdict and not a warning, because an OPSEC failure cannot be
 * undone after the packet: there is no version of "we will be more careful next
 * time" that removes the source address from the client's logs.
 */
export function checkCommand(e: Egress, command: string): EgressCheck {
  if (e.route === "direct") {
    return { ok: true, why: "egress is declared DIRECT: traffic leaves from this host's own address" };
  }
  const cmd = command ?? "";
  for (const u of UNPROXYABLE) {
    if (u.match.test(cmd)) {
      return {
        ok: false,
        why: `This cannot honour the declared egress (${e.route} via ${e.via}): ${u.why}. ` +
          `Letting it run would put this host's own address in the client's logs ` +
          `while the report claims the traffic went through ${e.via}. Use a form ` +
          `that can be proxied — a CONNECT scan rather than a SYN scan — or have the ` +
          `operator approve direct egress for this step.`,
      };
    }
  }
  const already = new RegExp(
    `(^|\\s)(proxychains4?|torsocks)\\s|-x\\s|--proxy|--proxies|ProxyCommand|` +
    `${e.via.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
  ).test(cmd);
  if (already) return { ok: true, why: "the command names the declared way out" };

  const word = cmd.trim().split(/\s+/)[0]?.split("/").pop() ?? "";
  const flag = PROXY_FLAG[word];
  return {
    ok: e.allowUnproxied,
    why: e.allowUnproxied
      ? `[egress] this command does not name the declared way out (${e.via}). ` +
        `The engagement permits unproxied traffic, so it runs — and the report will ` +
        `say which steps went direct.`
      : `This command does not route through the declared egress (${e.route} via ` +
        `${e.via}), and this engagement does not permit unproxied traffic. An OPSEC ` +
        `failure cannot be undone after the packet.`,
    how: flag
      ? `${word}: ${flag.replace("<proxy>", e.via)}`
      : `${word || "this tool"}: no proxy flag known — wrap it with ` +
        `\`proxychains4 ${word}\`, or say in your blocker that it cannot be routed`,
  };
}

// ── the source-identity budget ──────────────────────────────────────────────

/** OPSEC decisions the prompt currently makes from memory.
 *
 * Written down so they are a CHOICE rather than a habit: a run that picks a scan
 * technique, a timing template and a user agent from whatever it remembers has
 * made four decisions about how it looks to the target and recorded none of them.
 */
export interface SourceIdentity {
  /** -sS is a half-open scan from a raw socket: fast, and it does not complete a
   * handshake, which some IDS treat as the signature it is. */
  scanTechnique: "connect" | "syn" | "unspecified";
  /** nmap's -T. T4 is the default habit and it is loud. */
  timing: string;
  /** a source port that looks like a service, which is an evasion, which is a
   * thing an authorised test should NOT do unless the client asked */
  sourcePort?: number;
  userAgent: string;
}

export function describeIdentity(s: SourceIdentity): string[] {
  const out: string[] = [];
  out.push(`scan technique: ${s.scanTechnique}` +
    (s.scanTechnique === "syn"
      ? " — a half-open scan builds its own packets, never traverses a proxy, and " +
        "is the signature an IDS is most likely to have a rule for"
      : s.scanTechnique === "connect"
        ? " — a full handshake, which is slower, appears in the service's own logs, " +
          "and CAN be proxied"
        : " — unstated, which means whatever the tool defaults to"));
  out.push(`timing: ${s.timing}`);
  if (s.sourcePort) {
    out.push(
      `source port ${s.sourcePort} — a source port chosen to look like a service is ` +
      `EVASION. An authorised test should look like what the client agreed to, so ` +
      `this needs to be something they asked for.`,
    );
  }
  out.push(`user agent: ${s.userAgent}` +
    (/redcat|python-requests|curl\//i.test(s.userAgent)
      ? " — honest, and it is what lets the client find our traffic in their logs"
      : " — a user agent that imitates a browser is evasion, and it also makes our " +
        "traffic indistinguishable from a real user's in their incident review"));
  return out;
}

/** The report's statement about the path. The client can check it against their
 * own logs, which is the point: a claim they can verify is worth more than one
 * they have to accept. */
export function forReport(e: Egress, direct: number, proxied: number): string {
  if (e.route === "direct") {
    return [
      "**Egress: DIRECT.** Every request in this engagement left from this host's " +
      "own address. There was no redirector and no proxy in front of it, so the " +
      "source address in your logs is ours and the timestamps line up exactly.",
    ].join(" ");
  }
  return [
    `**Egress: ${e.route} via ${e.via}.** ${proxied} request(s) went through it.`,
    direct > 0
      ? `${direct} went DIRECT and are listed as such: those carry this host's own ` +
        `address in your logs.`
      : "No request bypassed it.",
    "Check this against your own logs: a path you can verify is worth more than a " +
    "path we assert.",
  ].join(" ");
}
