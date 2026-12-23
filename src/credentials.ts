/** A credential is an object with a LIFETIME.
 *
 * The map's trust edges cannot go stale. A Kerberos ticket expires, an STS token
 * defaults to an hour, a session dies -- and when one does, the agent walks a path
 * that stopped existing and reads the failure as THE TARGET REFUSING IT. That is
 * a false fact about the client's posture, written into the world model, and
 * every later decision reads it.
 *
 * Two more things a credential is, which nothing modelled:
 *
 *   IT IS THE USUAL WAY TO LOCK AN ACCOUNT OUT. Reuse across assets is the usual
 *   chain and the usual incident. A lockout policy counts PER PRINCIPAL; the burst
 *   counter counts per asset, so spraying one password across twenty hosts reads
 *   as twenty hosts with one attempt each and the policy sees twenty attempts on
 *   one account.
 *
 *   IT IS LOOT. It belongs in the run directory, it is covered by per-client
 *   deletion, and the report says which ones were obtained WITHOUT printing them.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

export const KINDS = [
  "password", "nthash", "ticket", "token", "key", "cookie", "certificate",
] as const;
export type Kind = (typeof KINDS)[number];

/** Default lifetimes, in seconds, where the thing has one by construction.
 *
 * Not a guess about policy: these are the protocol or platform defaults, and a
 * credential older than this is PROBABLY dead, which is a different statement
 * from "the target refused us" and the only one the harness can make. */
export const DEFAULT_TTL: Partial<Record<Kind, number>> = {
  ticket: 10 * 3600, // Kerberos TGT: 10h default lifetime
  token: 3600, // STS, and most OAuth access tokens
  cookie: 2 * 3600, // a session, conservatively
};

export interface Credential {
  id: string;
  kind: Kind;
  /** who it authenticates AS. The lockout counter is keyed on this. */
  principal: string;
  /** where it came from: the tool call that obtained it */
  evidence: string;
  /** what it authenticates TO, as asset ids. Grows as it is proven. */
  proves: string[];
  /** a FINGERPRINT, never the secret. The report says which credentials were
   * obtained without printing them, and a store that holds the plaintext is a
   * store that leaks it into a transcript. The secret itself goes in loot/. */
  fingerprint: string;
  obtainedAt: number;
  /** when it stops working, if that is knowable */
  expiresAt?: number;
  /** attempts made WITH it, per principal. A lockout policy counts this way. */
  attempts: number;
  failures: number;
}

export function fingerprint(secret: string): string {
  return createHash("sha256").update(secret).digest("hex").slice(0, 12);
}

export interface Store {
  creds: Record<string, Credential>;
  /** attempts per principal, across every asset. The number a lockout policy
   * actually counts. */
  perPrincipal: Record<string, { attempts: number; failures: number; lastAt: number }>;
}

export function fresh(): Store {
  return { creds: {}, perPrincipal: {} };
}

export function pathFor(rundir: string): string {
  return join(rundir, "loot", "credentials.json");
}

export function load(rundir: string): Store {
  try {
    const raw = readFileSync(pathFor(rundir), "utf8").trim();
    return raw ? { ...fresh(), ...JSON.parse(raw) } : fresh();
  } catch {
    return fresh();
  }
}

export function save(rundir: string, s: Store): void {
  mkdirSync(join(rundir, "loot"), { recursive: true });
  writeFileSync(pathFor(rundir), JSON.stringify(s, null, 1));
}

export interface AddInput {
  kind: Kind;
  principal: string;
  evidence: string;
  /** the secret. Fingerprinted here; the plaintext is written to loot/ by the
   * caller if it is worth keeping at all. */
  secret: string;
  /** seconds, when the caller knows better than the default */
  ttlSeconds?: number;
  now?: number;
}

export function add(s: Store, i: AddInput): Credential {
  const now = i.now ?? Date.now();
  const fp = fingerprint(i.secret);
  const id = `${i.kind}:${i.principal}:${fp}`.slice(0, 96);
  const ttl = i.ttlSeconds ?? DEFAULT_TTL[i.kind];
  const c: Credential = s.creds[id] ?? {
    id, kind: i.kind, principal: i.principal, evidence: i.evidence,
    proves: [], fingerprint: fp, obtainedAt: now, attempts: 0, failures: 0,
    ...(ttl ? { expiresAt: now + ttl * 1000 } : {}),
  };
  s.creds[id] = c;
  return c;
}

export type Freshness = "live" | "expiring" | "expired" | "unknown";

/** Is this credential still likely to work?
 *
 * `unknown` for a password, which does not expire on a clock -- and saying
 * `unknown` rather than `live` is the point: the harness does not know, and a
 * failure with an unknown-freshness credential is genuinely ambiguous.
 */
export function freshness(c: Credential, now = Date.now()): Freshness {
  if (!c.expiresAt) return "unknown";
  const left = c.expiresAt - now;
  if (left <= 0) return "expired";
  if (left < 10 * 60 * 1000) return "expiring";
  return "live";
}

/** What to tell the agent BEFORE it spends an attempt on a dead credential.
 *
 * Returns "" when there is nothing to say. This is the thing that stops a failure
 * with an expired ticket being recorded as the target refusing us. */
export function staleWarning(c: Credential, now = Date.now()): string {
  const f = freshness(c, now);
  if (f === "live" || f === "unknown") return "";
  const mins = Math.round(Math.abs((c.expiresAt! - now) / 60000));
  if (f === "expired") {
    return `${c.id} EXPIRED ${mins} minutes ago. A failure with it says nothing ` +
      `about the target — renew it first, or the result is inconclusive and you ` +
      `will have spent an attempt learning that.`;
  }
  return `${c.id} expires in ${mins} minutes. A long operation started now may ` +
    `fail halfway for a reason that is not the target's.`;
}

export interface LockoutPolicy {
  /** failures per principal before the brake blocks. Conservative by default:
   * the usual policy is 5, and a lockout is an INCIDENT on a client, not a
   * result. */
  limit?: number;
  /** the window the policy counts over, in seconds. 0 means it never resets,
   * which is what many policies do without an admin. */
  windowSeconds?: number;
}

/** Record one authentication attempt, per PRINCIPAL.
 *
 * Keyed on the principal and not on the asset, because that is how a lockout
 * policy counts: one password sprayed across twenty hosts is twenty attempts on
 * ONE account, and the per-asset burst counter sees twenty hosts with one each.
 */
export function attempt(s: Store, principal: string, failed: boolean, now = Date.now()): void {
  const p = (s.perPrincipal[principal] ??= { attempts: 0, failures: 0, lastAt: 0 });
  p.attempts += 1;
  if (failed) p.failures += 1;
  p.lastAt = now;
  for (const c of Object.values(s.creds)) {
    if (c.principal !== principal) continue;
    c.attempts += 1;
    if (failed) c.failures += 1;
  }
}

/** Is another attempt against this principal going to lock the account?
 *
 * -> the message to block with, or "". Blocking is right: a lockout changes the
 * client's environment and is an incident, and no finding is worth one.
 */
export function lockoutRisk(
  s: Store, principal: string, policy: LockoutPolicy = {}, now = Date.now(),
): string {
  const p = s.perPrincipal[principal];
  if (!p) return "";
  const limit = Number(policy.limit ?? 3);
  const window = Number(policy.windowSeconds ?? 0);
  const inWindow = window === 0 || now - p.lastAt < window * 1000;
  if (!inWindow || p.failures < limit) return "";
  return `${p.failures} failed authentications as ${principal}. A lockout policy ` +
    `counts PER PRINCIPAL, so this is ${p.failures} against one account however ` +
    `many hosts they went to. Locking it out changes the client's environment and ` +
    `is an INCIDENT, not a result — and no finding is worth one. Use a different ` +
    `principal, or get the policy from the directory before spending another.`;
}

/** The report's line about credentials: WHICH, never WHAT.
 *
 * A report that prints a client's passwords has handed them to everyone the
 * report is sent to, and the fingerprint is enough to prove the same credential
 * was used twice. */
export function forReport(s: Store): string[] {
  return Object.values(s.creds).map((c) =>
    `${c.kind} for ${c.principal} (sha256:${c.fingerprint}), obtained at ` +
    `${new Date(c.obtainedAt).toISOString()} [${c.evidence}]` +
    `${c.proves.length > 0 ? `, authenticated to ${c.proves.join(", ")}` : ""}` +
    `${c.expiresAt ? `, ${freshness(c)}` : ""}`);
}

/** Write the secret itself to loot/, which is inside the run directory and
 * therefore covered by per-client deletion. Appended with its id so the store and
 * the file can be matched without putting the plaintext in the store. */
export function stash(rundir: string, c: Credential, secret: string): string {
  const dir = join(rundir, "loot");
  mkdirSync(dir, { recursive: true });
  const f = join(dir, "credentials.secret");
  appendFileSync(f, `${c.id}\t${secret}\n`, { mode: 0o600 });
  return join("loot", "credentials.secret");
}
