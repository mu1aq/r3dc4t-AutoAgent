/** The process names an INTENT, and the channel resolves it.
 *
 * A dialect table is not enough, because the spread is not only in syntax.
 * busybox has no python and usually no `ss`; AIX has `oslevel` and BSD `ps`
 * flags; macOS has `sw_vers` and no `/proc`; a distroless container may have no
 * shell at all beyond what the exploit brought; PowerShell in Constrained
 * Language Mode runs cmdlets and refuses .NET type access. A process that names
 * COMMANDS cannot generalise across those, however many dialects its table has.
 *
 *   WRONG                          RIGHT
 *   "run ss -tlnup"                "list the listening sockets"
 *   one target type works          the channel resolves it to whatever works
 *                                  here, or says that nothing can
 *
 * Same rule the knowledge base already follows -- route by the QUESTION, never by
 * the service in front of you -- one layer down, applied to commands instead of
 * references.
 *
 * And a resolution emits a NORMALISED FACT rather than text to be pattern
 * matched. `/proc/net/tcp` is hexadecimal and will never match a regex written
 * for `LISTEN`; the harness can normalise it because it knows which resolution it
 * ran. That is the part the classify rules cannot do: `listening-socket` and
 * `host-identified` match the output of particular commands, which is the same
 * overfitting one layer down. They stay as a FLOOR for a command typed without a
 * declared intent.
 */
import type { Dialect, Userland } from "./dialect.ts";

export const INTENTS = [
  "listening-sockets",
  "processes",
  "our-identity",
  "host-identity",
  "interfaces",
  "routes",
  "neighbours",
  "setuid-binaries",
] as const;
export type Intent = (typeof INTENTS)[number];

export function isIntent(x: string): x is Intent {
  return (INTENTS as readonly string[]).includes(x);
}

/** What a channel can actually do. Probed once when it opens, cached on the
 * channel, and RE-RUN after a shell upgrade, because a PTY changes what works. */
export interface Capability {
  dialect: Dialect;
  userland: Userland;
  /** python3, python, perl, awk -- or nothing, which is the interesting case */
  interpreters: string[];
  /** present or absent, and it decides half the fallbacks */
  proc: boolean;
  /** who we are, as the channel reported it */
  privilege?: string;
  /** commands confirmed present, and confirmed absent. A resolution is skipped
   * when its command is KNOWN absent; an unknown command is still tried,
   * because absence is what the attempt establishes. */
  present: string[];
  absent: string[];
}

export function unknownCapability(dialect: Dialect = "unknown"): Capability {
  return {
    dialect,
    userland: "unknown",
    interpreters: [],
    proc: dialect === "posix",
    present: [],
    absent: [],
  };
}

/** One probe, run when a channel opens. Cheap, and every answer is used. */
export const CAPABILITY_PROBE: Record<Dialect, string> = {
  posix:
    "echo $0; id; uname -sr; ls /proc/net/tcp >/dev/null 2>&1 && echo HAS_PROC; " +
    "for b in python3 python perl awk ss netstat lsof; do " +
    "command -v $b >/dev/null 2>&1 && echo HAVE:$b; done",
  powershell:
    "$PSVersionTable.PSVersion.ToString(); $env:USERNAME; " +
    "[System.Environment]::OSVersion.VersionString; " +
    "$ExecutionContext.SessionState.LanguageMode",
  cmd: "ver & whoami & systeminfo | findstr /B /C:\"OS Name\"",
  unknown: "echo $0",
};

/** What the probe answered, as a capability record. */
export function readProbe(dialect: Dialect, output: string): Capability {
  const cap = unknownCapability(dialect);
  const t = output ?? "";
  cap.proc = /HAS_PROC/.test(t) || (dialect === "posix" && /\/proc\//.test(t));
  for (const m of t.matchAll(/^HAVE:(\S+)/gm)) cap.present.push(m[1]);
  for (const b of ["python3", "python", "perl", "awk"]) {
    if (cap.present.includes(b)) cap.interpreters.push(b);
  }
  if (/busybox/i.test(t)) cap.userland = "busybox";
  else if (/darwin|freebsd|openbsd|netbsd|aix|sunos/i.test(t)) cap.userland = "bsd";
  else if (/linux/i.test(t)) cap.userland = "gnu";
  else if (dialect === "cmd" || dialect === "powershell") cap.userland = "windows";
  const id = /uid=\d+\([^)]*\)(\s+gid=\d+\([^)]*\))?/.exec(t) ??
    /^\s*([\w.-]+\\[\w.$-]+)\s*$/m.exec(t);
  if (id) cap.privilege = id[0].trim();
  // Constrained Language Mode runs cmdlets and refuses .NET type access, so a
  // resolution that reaches for a type is not available even though PowerShell is.
  if (/ConstrainedLanguage/i.test(t)) cap.absent.push("dotnet-types");
  return cap;
}

export interface Fact {
  intent: Intent;
  /** which resolution produced it, so the normalisation is traceable */
  via: string;
  [key: string]: unknown;
}

export interface Resolution {
  /** stable id: `<intent>/<form>` */
  id: string;
  command: string;
  dialect: Dialect;
  /** 5 = the mechanism states the fact directly; 1 = it has to be inferred */
  quality: number;
  /** what the resolution requires of the channel */
  needs?: (cap: Capability) => boolean;
  /** output -> normalised facts. Never a regex over the command's name. */
  parse: (output: string) => Fact[];
}

const lines = (t: string) => (t ?? "").split("\n").map((l) => l.trim()).filter(Boolean);

function sock(intent: Intent, via: string, proto: string, addr: string, port: number, extra: Record<string, unknown> = {}): Fact {
  return { intent, via, proto, address: addr, port, ...extra };
}

/** `/proc/net/tcp` is hexadecimal: `0100007F:1F90` is 127.0.0.1:8080, and
 * little-endian per octet. No regex written for `LISTEN` will ever match it, and
 * this is the case that proves why a resolution normalises rather than emits
 * text. */
function procNet(output: string, proto: string, via: string): Fact[] {
  const out: Fact[] = [];
  for (const l of lines(output)) {
    const m = /^\d+:\s+([0-9A-Fa-f]{8}):([0-9A-Fa-f]{4})\s+([0-9A-Fa-f]{8}):([0-9A-Fa-f]{4})\s+([0-9A-Fa-f]{2})/.exec(l);
    if (!m) continue;
    // 0A is TCP_LISTEN; UDP has no state, so 07 (CLOSE) is its idle entry.
    if (proto === "tcp" && m[5].toUpperCase() !== "0A") continue;
    const hex = m[1];
    const addr = [6, 4, 2, 0].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(".");
    out.push(sock("listening-sockets", via, proto, addr, parseInt(m[2], 16)));
  }
  return out;
}

/** `ss` and `netstat` by COLUMN POSITION, not by a loose pattern.
 *
 * The first version matched `(tcp|udp)` then four whitespace-separated fields
 * and read the fifth as the local address. ss puts the local address fifth
 * (Netid State Recv-Q Send-Q Local) and netstat puts it fourth (Proto Recv-Q
 * Send-Q Local Foreign State), so the loose pattern ran off the end of a netstat
 * line and read the PEER port -- `0.0.0.0:*` -- as the listening port. Every
 * socket came back on port 0. Two formats, two patterns, and the state keyword is
 * what tells them apart.
 */
const SS_ROW = /^(tcp|udp)\d?\s+(LISTEN|UNCONN|ESTAB|SYN-SENT|TIME-WAIT)\s+\d+\s+\d+\s+(\S+):(\d+|\*)/i;
const NETSTAT_ROW = /^(tcp|udp)\d?\s+\d+\s+\d+\s+(\S+?)[:.](\d+|\*)\s+\S+\s*(LISTEN\w*)?/i;

function ssLike(output: string, via: string): Fact[] {
  const out: Fact[] = [];
  for (const l of lines(output)) {
    const ss = SS_ROW.exec(l);
    const ns = ss ? null : NETSTAT_ROW.exec(l);
    const m = ss ?? ns;
    if (!m) continue;
    const proto = m[1].toLowerCase();
    // UDP has no state, so a udp row IS the listening row; a tcp row has to say
    // so. Without this a connected socket counts as a service.
    const listening = proto.startsWith("udp") || /\bLISTEN/i.test(ss ? m[2] : (m[4] ?? ""));
    if (!listening) continue;
    const addr = ss ? m[3] : m[2];
    const portText = ss ? m[4] : m[3];
    const proc = /users:\(\("([^"]+)"/.exec(l)?.[1] ?? /\d+\/(\S+)\s*$/.exec(l)?.[1];
    out.push(sock("listening-sockets", via, proto, addr, portText === "*" ? 0 : Number(portText),
      proc ? { process: proc } : {}));
  }
  return out;
}

/** The vocabulary. Short because it is keyed by QUESTION, and ordered by the
 * quality of the evidence each resolution produces -- never by preference. */
export const VOCABULARY: Record<Intent, Resolution[]> = {
  "listening-sockets": [
    {
      id: "listening-sockets/ss", command: "ss -tlnup", dialect: "posix", quality: 5,
      needs: (c) => c.userland !== "busybox" && !c.absent.includes("ss"),
      parse: (o) => ssLike(o, "listening-sockets/ss"),
    },
    {
      id: "listening-sockets/netstat", command: "netstat -tulpn", dialect: "posix", quality: 4,
      parse: (o) => ssLike(o, "listening-sockets/netstat"),
    },
    {
      id: "listening-sockets/netstat-an", command: "netstat -an", dialect: "posix", quality: 3,
      parse: (o) => ssLike(o, "listening-sockets/netstat-an"),
    },
    {
      id: "listening-sockets/lsof", command: "lsof -nP -iTCP -sTCP:LISTEN", dialect: "posix",
      quality: 4,
      needs: (c) => c.present.includes("lsof"),
      parse: (o) => {
        const out: Fact[] = [];
        for (const l of lines(o)) {
          const m = /^(\S+)\s+\d+\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+TCP\s+(\S+):(\d+)/.exec(l);
          if (m) {
            out.push(sock("listening-sockets", "listening-sockets/lsof", "tcp", m[2],
              Number(m[3]), { process: m[1] }));
          }
        }
        return out;
      },
    },
    {
      id: "listening-sockets/proc", command: "cat /proc/net/tcp /proc/net/tcp6",
      dialect: "posix", quality: 2,
      needs: (c) => c.proc,
      parse: (o) => procNet(o, "tcp", "listening-sockets/proc"),
    },
    {
      id: "listening-sockets/get-nettcp", command: "Get-NetTCPConnection -State Listen",
      dialect: "powershell", quality: 5,
      parse: (o) => {
        const out: Fact[] = [];
        for (const l of lines(o)) {
          const m = /^(\S+)\s+(\d+)\s+\S+\s+\d+\s+Listen/.exec(l);
          if (m) {
            out.push(sock("listening-sockets", "listening-sockets/get-nettcp", "tcp", m[1],
              Number(m[2])));
          }
        }
        return out;
      },
    },
    {
      id: "listening-sockets/netstat-win", command: "netstat -ano", dialect: "cmd", quality: 4,
      parse: (o) => {
        const out: Fact[] = [];
        for (const l of lines(o)) {
          const m = /^(TCP|UDP)\s+(\S+):(\d+)\s+\S+\s+(LISTENING|\*:\*)?\s*(\d+)?/i.exec(l);
          if (m && (m[1].toUpperCase() === "UDP" || /LISTENING/i.test(l))) {
            out.push(sock("listening-sockets", "listening-sockets/netstat-win",
              m[1].toLowerCase(), m[2], Number(m[3]), m[5] ? { pid: Number(m[5]) } : {}));
          }
        }
        return out;
      },
    },
  ],

  processes: [
    {
      id: "processes/ps-eo", command: "ps -eo pid,user,args", dialect: "posix", quality: 5,
      needs: (c) => c.userland === "gnu",
      parse: (o) => psParse(o, "processes/ps-eo"),
    },
    {
      id: "processes/ps-aux", command: "ps aux", dialect: "posix", quality: 4,
      parse: (o) => psParse(o, "processes/ps-aux"),
    },
    {
      // BSD and busybox both answer this; `ps aux` is the usual first casualty
      id: "processes/ps-ef", command: "ps -ef", dialect: "posix", quality: 4,
      parse: (o) => psParse(o, "processes/ps-ef"),
    },
    {
      id: "processes/proc", command: "head -c 400 /proc/[0-9]*/cmdline", dialect: "posix",
      quality: 2,
      needs: (c) => c.proc,
      parse: (o) => lines(o).map((l) => ({
        intent: "processes" as Intent, via: "processes/proc", args: l.replace(/\0/g, " "),
      })),
    },
    {
      id: "processes/get-process", command: "Get-Process | Select-Object Id,ProcessName,Path",
      dialect: "powershell", quality: 5,
      parse: (o) => lines(o).flatMap((l) => {
        const m = /^(\d+)\s+(\S+)\s*(.*)$/.exec(l);
        return m
          ? [{ intent: "processes" as Intent, via: "processes/get-process", pid: Number(m[1]), name: m[2], path: m[3] }]
          : [];
      }),
    },
    {
      id: "processes/tasklist", command: "tasklist /v", dialect: "cmd", quality: 4,
      parse: (o) => lines(o).flatMap((l) => {
        const m = /^(\S+\.\S+)\s+(\d+)\s/.exec(l);
        return m
          ? [{ intent: "processes" as Intent, via: "processes/tasklist", name: m[1], pid: Number(m[2]) }]
          : [];
      }),
    },
  ],

  "our-identity": [
    {
      id: "our-identity/id", command: "id", dialect: "posix", quality: 5,
      parse: (o) => {
        const m = /uid=(\d+)\(([^)]*)\)\s+gid=(\d+)\(([^)]*)\)(?:\s+groups=(.*))?/.exec(o ?? "");
        if (!m) return [];
        return [{
          intent: "our-identity" as Intent, via: "our-identity/id",
          uid: Number(m[1]), user: m[2], gid: Number(m[3]), group: m[4],
          groups: (m[5] ?? "").split(",").map((g) => g.trim()).filter(Boolean),
          root: m[1] === "0",
        }];
      },
    },
    {
      id: "our-identity/proc-status", command: "cat /proc/self/status", dialect: "posix",
      quality: 3,
      needs: (c) => c.proc,
      parse: (o) => {
        const uid = /^Uid:\s+(\d+)/m.exec(o ?? "");
        return uid
          ? [{ intent: "our-identity" as Intent, via: "our-identity/proc-status", uid: Number(uid[1]), root: uid[1] === "0" }]
          : [];
      },
    },
    {
      id: "our-identity/whoami-all", command: "whoami /all", dialect: "cmd", quality: 5,
      parse: (o) => {
        const m = /^([\w.-]+\\[\w.$-]+)\s+S-1-/m.exec(o ?? "");
        return [{
          intent: "our-identity" as Intent, via: "our-identity/whoami-all",
          user: m?.[1] ?? "", sid: /S-1-5-21-[\d-]+/.exec(o ?? "")?.[0],
          // the privileges are the point of /all, and they are what decides the
          // next move on Windows
          privileges: [...(o ?? "").matchAll(/^(Se\w+Privilege)/gm)].map((x) => x[1]),
          admin: /S-1-5-32-544/.test(o ?? ""),
        }];
      },
    },
    {
      id: "our-identity/env-username", command: "$env:USERNAME; $env:USERDOMAIN",
      dialect: "powershell", quality: 2,
      parse: (o) => {
        const l = lines(o);
        return l.length > 0
          ? [{ intent: "our-identity" as Intent, via: "our-identity/env-username", user: l[0], domain: l[1] }]
          : [];
      },
    },
  ],

  "host-identity": [
    {
      id: "host-identity/os-release", command: "cat /etc/os-release", dialect: "posix", quality: 5,
      parse: (o) => {
        const name = /^PRETTY_NAME="?([^"\n]+)/m.exec(o ?? "");
        return name
          ? [{ intent: "host-identity" as Intent, via: "host-identity/os-release", os: name[1] }]
          : [];
      },
    },
    {
      id: "host-identity/uname", command: "uname -a", dialect: "posix", quality: 4,
      parse: (o) => {
        const m = /^(\S+)\s+(\S+)\s+(\S+)/.exec((o ?? "").trim());
        return m
          ? [{ intent: "host-identity" as Intent, via: "host-identity/uname", kernel: m[1], hostname: m[2], release: m[3] }]
          : [];
      },
    },
    {
      // macOS has neither /etc/os-release nor a useful uname release
      id: "host-identity/sw_vers", command: "sw_vers", dialect: "posix", quality: 5,
      needs: (c) => c.userland === "bsd" || c.userland === "unknown",
      parse: (o) => {
        const v = /ProductVersion:\s*(\S+)/.exec(o ?? "");
        return v
          ? [{ intent: "host-identity" as Intent, via: "host-identity/sw_vers", os: `macOS ${v[1]}` }]
          : [];
      },
    },
    {
      id: "host-identity/oslevel", command: "oslevel -s", dialect: "posix", quality: 5,
      needs: (c) => c.userland === "bsd" || c.userland === "unknown",
      parse: (o) => {
        const v = /^\d{4}-\d{2}-\d{2}/.exec((o ?? "").trim());
        return v ? [{ intent: "host-identity" as Intent, via: "host-identity/oslevel", os: `AIX ${v[0]}` }] : [];
      },
    },
    {
      id: "host-identity/systeminfo", command: "systeminfo", dialect: "cmd", quality: 5,
      parse: (o) => {
        const os = /^OS Name:\s+(.+)$/m.exec(o ?? "");
        const build = /^OS Version:\s+(.+)$/m.exec(o ?? "");
        const host = /^Host Name:\s+(.+)$/m.exec(o ?? "");
        const domain = /^Domain:\s+(.+)$/m.exec(o ?? "");
        return os || host
          ? [{
            intent: "host-identity" as Intent, via: "host-identity/systeminfo",
            os: os?.[1].trim(), build: build?.[1].trim(), hostname: host?.[1].trim(),
            domain: domain?.[1].trim(),
          }]
          : [];
      },
    },
    {
      id: "host-identity/ver", command: "ver", dialect: "cmd", quality: 2,
      parse: (o) => {
        const m = /Microsoft Windows \[Version ([^\]]+)\]/.exec(o ?? "");
        return m ? [{ intent: "host-identity" as Intent, via: "host-identity/ver", build: m[1] }] : [];
      },
    },
  ],

  interfaces: [
    {
      id: "interfaces/ip", command: "ip -o a", dialect: "posix", quality: 5,
      parse: (o) => lines(o).flatMap((l) => {
        const m = /^\d+:\s+(\S+)\s+inet6?\s+(\S+)/.exec(l);
        return m
          ? [{ intent: "interfaces" as Intent, via: "interfaces/ip", dev: m[1], address: m[2] }]
          : [];
      }),
    },
    {
      id: "interfaces/ifconfig", command: "ifconfig -a", dialect: "posix", quality: 4,
      parse: (o) => {
        const out: Fact[] = [];
        let dev = "";
        for (const l of (o ?? "").split("\n")) {
          const d = /^(\S+?):?\s/.exec(l);
          if (d && !/^\s/.test(l)) dev = d[1].replace(/:$/, "");
          const a = /inet (?:addr:)?(\d+\.\d+\.\d+\.\d+)/.exec(l);
          if (a) out.push({ intent: "interfaces", via: "interfaces/ifconfig", dev, address: a[1] });
        }
        return out;
      },
    },
    {
      id: "interfaces/get-netip", command: "Get-NetIPAddress -AddressFamily IPv4",
      dialect: "powershell", quality: 5,
      parse: (o) => lines(o).flatMap((l) => {
        const m = /^(\d+\.\d+\.\d+\.\d+)\s+(\d+)\s+\S+\s+(\S+)/.exec(l);
        return m
          ? [{ intent: "interfaces" as Intent, via: "interfaces/get-netip", address: `${m[1]}/${m[2]}`, dev: m[3] }]
          : [];
      }),
    },
    {
      id: "interfaces/ipconfig", command: "ipconfig /all", dialect: "cmd", quality: 4,
      parse: (o) => [...(o ?? "").matchAll(/IPv4 Address[.\s]*:\s*(\d+\.\d+\.\d+\.\d+)/g)]
        .map((m) => ({ intent: "interfaces" as Intent, via: "interfaces/ipconfig", address: m[1] })),
    },
  ],

  routes: [
    {
      id: "routes/ip", command: "ip route", dialect: "posix", quality: 5,
      parse: (o) => lines(o).map((l) => {
        const dev = /\bdev\s+(\S+)/.exec(l)?.[1];
        const via = /\bvia\s+(\S+)/.exec(l)?.[1];
        const dst = /^(default|\S+)/.exec(l)?.[1];
        return { intent: "routes" as Intent, via: "routes/ip", destination: dst, gateway: via, dev };
      }),
    },
    {
      id: "routes/netstat-rn", command: "netstat -rn", dialect: "posix", quality: 4,
      parse: (o) => lines(o).flatMap((l) => {
        const m = /^(\d+\.\d+\.\d+\.\d+|default)\s+(\S+)\s+(\S+)\s+\S*\s*(\S+)?/.exec(l);
        return m
          ? [{ intent: "routes" as Intent, via: "routes/netstat-rn", destination: m[1], gateway: m[2], dev: m[4] }]
          : [];
      }),
    },
    {
      id: "routes/route-print", command: "route print", dialect: "cmd", quality: 4,
      parse: (o) => lines(o).flatMap((l) => {
        const m = /^(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)\s+(\S+)\s+(\d+\.\d+\.\d+\.\d+)/.exec(l);
        return m
          ? [{ intent: "routes" as Intent, via: "routes/route-print", destination: m[1], mask: m[2], gateway: m[3], source: m[4] }]
          : [];
      }),
    },
  ],

  neighbours: [
    {
      id: "neighbours/ip-neigh", command: "ip neigh", dialect: "posix", quality: 5,
      parse: (o) => lines(o).flatMap((l) => {
        const m = /^(\d+\.\d+\.\d+\.\d+)\s+dev\s+(\S+)(?:\s+lladdr\s+(\S+))?/.exec(l);
        return m
          ? [{ intent: "neighbours" as Intent, via: "neighbours/ip-neigh", address: m[1], dev: m[2], mac: m[3] }]
          : [];
      }),
    },
    {
      id: "neighbours/arp", command: "arp -an", dialect: "posix", quality: 4,
      parse: (o) => [...(o ?? "").matchAll(/\((\d+\.\d+\.\d+\.\d+)\) at ([0-9a-f:]+)/gi)]
        .map((m) => ({ intent: "neighbours" as Intent, via: "neighbours/arp", address: m[1], mac: m[2] })),
    },
    {
      id: "neighbours/arp-win", command: "arp -a", dialect: "cmd", quality: 4,
      parse: (o) => [...(o ?? "").matchAll(/^\s*(\d+\.\d+\.\d+\.\d+)\s+([0-9a-f-]{17})/gim)]
        .map((m) => ({ intent: "neighbours" as Intent, via: "neighbours/arp-win", address: m[1], mac: m[2] })),
    },
  ],

  "setuid-binaries": [
    {
      id: "setuid-binaries/find-perm", command: "find / -perm -4000 -type f", dialect: "posix",
      quality: 5,
      parse: (o) => lines(o).filter((l) => l.startsWith("/"))
        .map((p) => ({ intent: "setuid-binaries" as Intent, via: "setuid-binaries/find-perm", path: p })),
    },
    {
      id: "setuid-binaries/find-us", command: "find / -perm -u+s -type f", dialect: "posix",
      quality: 5,
      needs: (c) => c.userland === "bsd" || c.userland === "busybox",
      parse: (o) => lines(o).filter((l) => l.startsWith("/"))
        .map((p) => ({ intent: "setuid-binaries" as Intent, via: "setuid-binaries/find-us", path: p })),
    },
  ],
};

/** The resolutions that could work on this channel, best evidence first.
 *
 * Ordered by the QUALITY of the evidence, never by preference: `ss` states the
 * socket directly, `/proc/net/tcp` has to be decoded, and both beat guessing.
 */
export function resolve(intent: Intent, cap: Capability): Resolution[] {
  return VOCABULARY[intent]
    .filter((r) => cap.dialect === "unknown" || r.dialect === cap.dialect)
    .filter((r) => !r.needs || r.needs(cap))
    .filter((r) => {
      const word = r.command.split(/\s+/)[0];
      return !cap.absent.includes(word);
    })
    .sort((a, b) => b.quality - a.quality);
}

export function byId(id: string): Resolution | undefined {
  for (const rs of Object.values(VOCABULARY)) {
    const hit = rs.find((r) => r.id === id);
    if (hit) return hit;
  }
  return undefined;
}

/** "Nothing here can answer that" is a FACT about the asset, not a failure.
 *
 * It is exactly what parking a hypothesis needs: inconclusive with the missing
 * capability NAMED, rather than a false negative about the target. A distroless
 * container with no shell is not a dead end; it is a described one.
 */
export function exhausted(intent: Intent, cap: Capability): string {
  const tried = VOCABULARY[intent].filter((r) => r.dialect === cap.dialect).map((r) => r.id);
  return [
    `Nothing on this channel can answer "${intent}".`,
    tried.length > 0 ? `Tried: ${tried.join(", ")}.` : "No resolution exists for this dialect.",
    `This is a FACT about the asset — dialect ${cap.dialect}, userland ${cap.userland}, ` +
      `interpreters ${cap.interpreters.join(",") || "none"}, /proc ${cap.proc ? "present" : "absent"}` +
      ` — and not a failed attempt. Park the hypothesis and name the capability: it is ` +
      `the missing capability, recorded.`,
  ].join("\n");
}

function psParse(output: string, via: string): Fact[] {
  const out: Fact[] = [];
  for (const l of lines(output)) {
    // pid,user,args and `ps -ef` put them in different columns; both are
    // normalised to the same fact, which is the entire point of this layer.
    const eo = /^(\d+)\s+(\S+)\s+(.+)$/.exec(l);
    const ef = /^(\S+)\s+(\d+)\s+\d+\s+\d+\s+\S+\s+\S+\s+\S+\s+(.+)$/.exec(l);
    if (ef) out.push({ intent: "processes", via, pid: Number(ef[2]), user: ef[1], args: ef[3] });
    else if (eo) out.push({ intent: "processes", via, pid: Number(eo[1]), user: eo[2], args: eo[3] });
  }
  return out;
}
