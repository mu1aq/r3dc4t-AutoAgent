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

/** An engagement is authorized when it names who agreed, for whom, and until when.
 * Absent file -> NOT authorized: the gate exists to make this safe to hand to
 * someone else, and "no record" is the case it is there for. */
export function isAuthorized(eng: Engagement | null): boolean {
  return Boolean(
    eng?.client && eng?.authorized_by && eng?.window?.start && eng?.window?.end,
  );
}
