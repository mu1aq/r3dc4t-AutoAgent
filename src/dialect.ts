/** The dialect belongs to the CHANNEL, not to the asset.
 *
 * One Windows host answers PowerShell over WinRM, cmd through an SMB exec, and
 * either through a web shell. A dialect flag on the asset would be wrong for two
 * of those three.
 *
 * The asymmetry that decides how this is used:
 *
 *   FOR SAFETY, BREADTH.  Scope extraction must recognise a destination in ANY
 *   dialect, union and never selection, because an unrecognised dialect is a gap
 *   in the only control standing between the model and the network. That is why
 *   `scope.extract` is dialect-blind and stays that way.
 *
 *   FOR MEASUREMENT, PRECISION.  A classify rule that fires in the wrong dialect
 *   produces a wrong NUMBER, which is worse than no number. `permission denied`
 *   already proved it: on Linux and on the web that text is ordinary output, and
 *   reading it as a verdict is how one denied line inside a `find /` dump
 *   classified a whole result as the mechanism refusing us.
 *
 * So a rule may declare the dialects it applies to. When the dialect of a result
 * is KNOWN, only rules that are untagged or tagged with it are tried; when it is
 * unknown, every rule is tried, which is the breadth reading and today's
 * behaviour.
 */

export const DIALECTS = ["posix", "powershell", "cmd", "unknown"] as const;
export type Dialect = (typeof DIALECTS)[number];

export function isDialect(d: string): d is Dialect {
  return (DIALECTS as readonly string[]).includes(d);
}

/** The userland, which differs more than the shells do.
 *
 * `ps aux` against `ps -ef` is the usual first casualty, busybox has no `ss` and
 * usually no python, AIX has BSD `ps` flags and `oslevel`, and macOS has no
 * `/proc` -- which decides half the fallbacks. */
export const USERLANDS = ["gnu", "bsd", "busybox", "windows", "unknown"] as const;
export type Userland = (typeof USERLANDS)[number];

/** Probes, in the order to try them. Cheap, and the answers are unambiguous.
 *
 * Separate commands rather than one compound line, because the separator is
 * itself dialect-specific: `;` chains in POSIX and PowerShell and is a literal in
 * cmd, and `&` backgrounds in POSIX. A probe that needs a separator to work
 * cannot establish which dialect it is talking to.
 */
export const PROBES: Array<{ command: string; dialect: Dialect }> = [
  { command: "echo $0", dialect: "posix" },
  { command: "$PSVersionTable.PSVersion.ToString()", dialect: "powershell" },
  { command: "ver", dialect: "cmd" },
];

const POSIX_SHELL = /(^|\/)(bash|sh|dash|ash|zsh|ksh|busybox)\b/im;
const PS_VERSION = /^\s*\d+\.\d+\.\d+(\.\d+)?\s*$/m;
const PS_TABLE = /PSVersion\s|PSEdition\s|\bPSReadLine\b/i;
const CMD_VER = /Microsoft Windows \[Version|Microsoft Windows XP \[/i;
// PowerShell announces itself when a cmdlet is missing, and cmd announces itself
// differently -- the error text is as good a probe answer as the success text.
const PS_ERROR = /is not recognized as the name of a cmdlet|CategoryInfo\s*:|FullyQualifiedErrorId/i;
const CMD_ERROR = /is not recognized as an internal or external command/i;

/** The dialect a probe answer reveals, or `unknown`.
 *
 * Checked in order of certainty, not in the order the probes are sent: a
 * PowerShell error is more certain than a bare version-shaped line, because
 * `echo $0` under POSIX can print anything the user set.
 */
export function detect(output: string): Dialect {
  const t = output ?? "";
  if (CMD_VER.test(t) || CMD_ERROR.test(t)) return "cmd";
  if (PS_TABLE.test(t) || PS_ERROR.test(t)) return "powershell";
  if (POSIX_SHELL.test(t)) return "posix";
  if (PS_VERSION.test(t)) return "powershell";
  return "unknown";
}

/** The dialect penelope's own session record implies.
 *
 * Read rather than probed where it can be: penelope binds the remote address at
 * connection time and runs its own identity probe (penelope.py:2345), so the
 * system is known before we send anything. A Windows session is cmd unless it
 * says PowerShell, because that is what a reverse shell on Windows usually is.
 */
export function fromSession(session: {
  system?: string;
  type?: string;
  subtype?: string;
  shell?: string;
}): Dialect {
  const hay = [session.system, session.type, session.subtype, session.shell]
    .filter(Boolean).join(" ").toLowerCase();
  if (/powershell|pwsh/.test(hay)) return "powershell";
  if (/windows|win32|nt/.test(hay)) return "cmd";
  if (/linux|unix|darwin|bsd|solaris|aix/.test(hay)) return "posix";
  return "unknown";
}

export function userlandOf(session: { system?: string }, probe = ""): Userland {
  const hay = `${session.system ?? ""} ${probe}`.toLowerCase();
  if (/windows|win32/.test(hay)) return "windows";
  if (/busybox/.test(hay)) return "busybox";
  if (/darwin|freebsd|openbsd|netbsd|aix|sunos|solaris/.test(hay)) return "bsd";
  if (/linux|gnu/.test(hay)) return "gnu";
  return "unknown";
}

/** Does a rule tagged with these dialects apply to this one?
 *
 * An untagged rule applies everywhere -- there are genuinely universal ones, such
 * as an empty result -- and every rule applies when the dialect is unknown.
 */
export function applies(tags: string[] | undefined, dialect: Dialect): boolean {
  if (!tags || tags.length === 0) return true;
  if (dialect === "unknown") return true;
  return tags.includes(dialect);
}

/** THE ATTACK HOST IS ASSUMED TO BE LINUX. Written down because it never was.
 *
 * `decide.HOST_DESTRUCTIVE` matches `rm -rf /`, `mkfs`, `dd of=/dev/sd*`,
 * `iptables -F` and `shutdown`: correct for Linux and for nothing else. The
 * containment check and the control-file check compare POSIX path prefixes,
 * which is decorative on a Windows attack host -- a backslash path, a drive
 * letter, a UNC root and an 8.3 short name all slip past a prefix comparison.
 *
 * This harness is run from Kali. If that changes, the two path comparisons and
 * the host-destructive patterns are the places that break, and they break
 * SILENTLY, which is why this constant exists to be grepped for.
 */
export const ATTACK_HOST: { os: "linux"; dialect: Dialect; pathStyle: "posix" } = {
  os: "linux",
  dialect: "posix",
  pathStyle: "posix",
};
