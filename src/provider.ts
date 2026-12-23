/** The lab on the other end, behind a contract.
 *
 * Nothing above this file depends on which lab it is. redcat5 claimed the same
 * and did not have it: FOUR places in its generic layer read HTB's own config
 * section or name, so a new provider's stop-on-solve behaviour was decided by
 * HTB's settings. A contract that is documented and not enforced is a contract
 * nobody has, which is why `check()` below exists and is a test.
 *
 * The contract is small on purpose. A provider answers four questions and does
 * two things; everything else -- scope, the board, the brakes, the report -- is
 * the harness's and must not be reachable from here.
 */

export interface Target {
  /** the provider's own id for it */
  id: string;
  name: string;
  /** addresses, as the provider states them. Never parsed out of a page. */
  addresses: string[];
  /** what the provider calls the difficulty, if it says. RECORDED AND NOT USED:
   * a label tells you how long the chain is, never where the path is, and the
   * budget scales on OBSERVED complexity instead. */
  difficulty?: string;
  /** whether the provider considers it solved, which is not the same as whether
   * the objective is met */
  solved?: boolean;
}

export interface Health {
  reachable: boolean;
  /** what was checked, so "unreachable" is a statement and not a shrug */
  how: string;
  at: number;
}

export interface Submission {
  accepted: boolean;
  detail: string;
}

/** What every provider must implement. Every one of these, or `check()` fails.
 *
 * A provider that cannot do a thing returns the honest answer -- "this provider
 * does not submit flags" -- rather than omitting the function, because an absent
 * function is a crash at the moment it is needed and a stated absence is a fact
 * the loop can act on.
 */
export interface Provider {
  /** short, lowercase, no spaces: it goes in a directory name */
  readonly id: string;
  /** Is this provider usable right now, and what is missing if not? */
  ready(): Promise<{ ok: boolean; missing: string[] }>;
  /** The targets this engagement covers. */
  targets(): Promise<Target[]>;
  /** Is the target answering? Reachability ONLY tells you the host is up; a
   * provider that can ask its API for the machine's state should. */
  health(target: Target): Promise<Health>;
  /** Submit a flag, or say that this provider has no such idea. */
  submit(target: Target, flag: string): Promise<Submission>;
  /** The network path to the target: the interface, and what it costs to bring
   * up. Returns the interface name, or "" when the provider needs none. */
  connect(): Promise<{ dev: string; detail: string }>;
  /** Tear down what `connect` brought up. Must be safe to call twice. */
  disconnect(): Promise<string>;
}

export const REQUIRED = [
  "id", "ready", "targets", "health", "submit", "connect", "disconnect",
] as const;

/** Enforce the contract. This is the check redcat5 documented and never ran.
 *
 * -> the missing members, empty when the provider satisfies it. */
export function check(p: Partial<Provider> | null | undefined): string[] {
  const missing: string[] = [];
  if (!p) return [...REQUIRED];
  for (const k of REQUIRED) {
    const v = (p as any)[k];
    if (k === "id") {
      if (typeof v !== "string" || !/^[a-z0-9-]+$/.test(v)) missing.push("id");
      continue;
    }
    if (typeof v !== "function") missing.push(k);
  }
  return missing;
}

/** A target name that tmux can address.
 *
 * `rc_10.9.9.9_main` made tmux read the first dot as `session.window`, so
 * `kill-session` answered `can't find window: rc_10` and the sessions could not
 * be killed AT ALL -- a fresh run then inherited the previous run's scrollback,
 * and a session whose directory had been deleted served commands that failed with
 * `getcwd() failed`. Sessions are addressed by this id, never by a display name.
 */
export function sessionId(provider: string, target: Target): string {
  const clean = (s: string) =>
    String(s ?? "").trim().replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return `rc-${clean(provider)}-${clean(target.id || target.name)}`.slice(0, 60);
}

/** The handoff gate: what this machine has, and what each absence costs.
 *
 * GENERATED from the machine rather than written by hand. A tool that is LISTED
 * and missing is worse than one that is unlisted: the first is a promise the run
 * breaks at the moment it matters, and the second is a gap the agent can route
 * around if it knows about it.
 */
export interface Dependency {
  name: string;
  /** what is lost without it, in one line. Never "required": nothing here is,
   * and a run that refuses to start because `nikto` is absent has refused the
   * engagement over a tool nobody needed. */
  without: string;
}

export interface Capability {
  present: string[];
  absent: Array<{ name: string; without: string }>;
}

/** The declared toolchain, from `config/toolchain.toml`.
 *
 * Read from config rather than compiled in, and read from a PROVIDER-NEUTRAL file
 * rather than from a provider: the list was briefly imported from the HTB
 * provider, which made the generic layer depend on one lab by name. That is the
 * platform leak this contract exists to prevent, and `test/checkers.test.ts`
 * catches it now.
 */
export function declared(root: string, readToml: (p: string) => any): Dependency[] {
  try {
    const d = readToml(`${root}/config/toolchain.toml`);
    return (d?.tool ?? []).map((t: any) => ({
      name: String(t.name), without: String(t.without ?? "unstated"),
    })).filter((t: Dependency) => t.name);
  } catch {
    return [];
  }
}

/** Resolve each dependency on PATH, and never by running it.
 *
 * `penelope --help` with a pipe on stdin raises `termios.error: (25,
 * 'Inappropriate ioctl for device')` from penelope.py:5966, which calls
 * `termios.tcgetattr(sys.stdin)` at MODULE level -- so the tool is reported absent
 * while working perfectly. Resolve the name; do not execute it.
 */
export function capabilities(deps: Dependency[], onPath: (name: string) => boolean): Capability {
  const present: string[] = [];
  const absent: Capability["absent"] = [];
  for (const d of deps) {
    if (onPath(d.name)) present.push(d.name);
    else absent.push({ name: d.name, without: d.without });
  }
  return { present, absent };
}
