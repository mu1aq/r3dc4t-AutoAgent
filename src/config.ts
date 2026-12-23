/** Config is the schema: every knob has a comment and is read from a FROZEN copy.
 *
 * A run freezes its configuration so a resumed engagement behaves the way it
 * started. That also means a knob added later is absent from an older run's
 * frozen copy, so every read in the brakes uses `?? default` -- a brake that must
 * fail open must not die on a missing key.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";

export interface Engagement {
  client?: string;
  authorized_by?: string;
  window?: { start?: string; end?: string };
  scope?: { allow?: string[]; deny?: string[] };
  target?: { name?: string };
}

function readToml(path: string): any {
  return parseToml(readFileSync(path, "utf8"));
}

function deepMerge<T extends Record<string, any>>(base: T, over: Record<string, any>): T {
  const out: Record<string, any> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    const b = out[k];
    out[k] = v && typeof v === "object" && !Array.isArray(v) &&
      b && typeof b === "object" && !Array.isArray(b)
      ? deepMerge(b, v)
      : v;
  }
  return out as T;
}

/** defaults, then the profile, then nothing else. The profile is what a LAB turns
 * off; the defaults are the real engagement. */
export function load(root: string, profile = ""): any {
  const cfg = readToml(join(root, "config/defaults.toml"));
  if (!profile) return cfg;
  const p = join(root, "config/profiles", `${profile}.toml`);
  if (!existsSync(p)) throw new Error(`no such profile: ${profile} (${p})`);
  return deepMerge(cfg, readToml(p));
}

export function loadEngagement(path: string): Engagement | null {
  if (!existsSync(path)) return null;
  return readToml(path) as Engagement;
}

export type AuthState = "ok" | "no-record" | "not-yet" | "expired" | "unreadable";

/** An engagement is authorized when it names who agreed, for whom, and until
 * when -- AND when now is inside that window.
 *
 * The window used to be checked for PRESENCE only, so an engagement that ended in
 * 2020 authorised a run today and one starting in 2099 authorised it as well. A
 * date nobody reads is a date that is not a control, and this one is the
 * difference between authorised testing and unauthorised testing.
 *
 * Fails closed on a date it cannot parse: an unreadable window is not a window.
 */
export function authState(eng: Engagement | null, now: Date = new Date()): AuthState {
  if (!eng?.client || !eng?.authorized_by || !eng?.window?.start || !eng?.window?.end) {
    return "no-record";
  }
  const start = Date.parse(String(eng.window.start));
  const end = Date.parse(String(eng.window.end));
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return "unreadable";
  const t = now.getTime();
  if (t < start) return "not-yet";
  if (t > end) return "expired";
  return "ok";
}

export function isAuthorized(eng: Engagement | null, now: Date = new Date()): boolean {
  return authState(eng, now) === "ok";
}

/** Minutes until the window closes, or null when there is no readable window.
 *
 * The window closing MID-RUN is a STATE, not a crash. Past it the gate blocks
 * every target action, which is correct and is also the worst possible way to
 * find out: the run discovers it one tool call at a time, with no chance to write
 * the report from what it already has. This is how it finds out early.
 */
export function windowRemaining(eng: Engagement | null, now: Date = new Date()): number | null {
  if (authState(eng, now) !== "ok") return null;
  const end = Date.parse(String(eng!.window!.end));
  return Number.isFinite(end) ? Math.round((end - now.getTime()) / 60000) : null;
}

/** What this host's clock is, and whether anything agrees with it.
 *
 * The window is enforced against THIS HOST'S CLOCK. A wrong clock either blocks a
 * legitimate run or authorises an illegitimate one, and both look exactly like a
 * correct run from inside. Nothing here can fix a wrong clock; what it can do is
 * RECORD what the run trusted, so a dispute about whether a test was inside its
 * window has something to read.
 *
 * `synchronised` is what the host itself claims, from timedatectl or chrony. A
 * host that claims nothing is not a host with a wrong clock -- it is a host that
 * cannot say, and the difference belongs in the record.
 */
export interface ClockSource {
  now: string;
  timezone: string;
  /** what the host says about its own synchronisation, verbatim */
  synchronised: string;
  /** how that was obtained, so the claim can be re-checked */
  how: string;
}

export function clockSource(run: (cmd: string, args: string[]) => string): ClockSource {
  const now = new Date();
  let synchronised = "unknown: the host does not say";
  let how = "none available";
  for (const [cmd, args, re] of [
    ["timedatectl", ["show", "-p", "NTPSynchronized", "-p", "NTP", "--value"], /.+/s],
    ["chronyc", ["tracking"], /Leap status\s*:\s*(.+)/],
  ] as Array<[string, string[], RegExp]>) {
    try {
      const out = run(cmd, args).trim();
      if (!out) continue;
      synchronised = (re.exec(out)?.[1] ?? out).trim().split("\n").join(" ").slice(0, 120);
      how = `${cmd} ${args.join(" ")}`;
      break;
    } catch {
      /* not installed, which is itself not a wrong clock */
    }
  }
  return {
    now: now.toISOString(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? "unknown",
    synchronised,
    how,
  };
}
