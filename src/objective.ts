/** What "done" means, which is not a constant.
 *
 * Four kinds, and the engagement names one. The objective is read from the
 * ENGAGEMENT file and merged into the frozen config, because redcat5 wrote an
 * `[objective]` block into the engagement and never merged it: the agent and the
 * launcher's stop condition read different objectives, and `require`,
 * `require_access` and `min_findings` were silently discarded. A setting nobody
 * merges is a setting nobody has.
 *
 * `access` is the one that was actively wrong. It was a SUBSTRING GREP of the
 * world model, so the text "no root on web01" satisfied a requirement for "root
 * on web01" -- the negation read as the achievement. Here it is evidence-backed:
 * an access requirement is met by a confirmed hypothesis or a finding that names
 * the asset and the principal, and a world-model sentence satisfies nothing.
 */
import type { Map as AssetMap } from "./map.ts";
import type { State } from "./state.ts";

export const KINDS = ["flags", "access", "coverage", "report"] as const;
export type Kind = (typeof KINDS)[number];

export interface Objective {
  kind: Kind;
  /** flags: how many, and optionally which names */
  count?: number;
  require?: string[];
  /** access: `<principal>@<asset>` pairs that must be PROVEN */
  requireAccess?: string[];
  /** coverage: the surfaces that must each reach a verdict on every asset */
  surfaces?: string[];
  /** report: the minimum number of evidence-backed findings */
  minFindings?: number;
  /** a secondary goal pursued once the primary is met, which does NOT extend the
   * ceiling: the budget is the budget. Stated separately in the report rather
   * than blurred into the first. */
  optional?: Objective;
}

export function isKind(x: string): x is Kind {
  return (KINDS as readonly string[]).includes(x);
}

/** Read the engagement's own `[objective]` block. Returns null when it has none,
 * which is the honest answer: an engagement with no objective has not said what
 * done means, and the loop must not invent one. */
export function fromEngagement(eng: any): Objective | null {
  const o = eng?.objective;
  if (!o || !isKind(String(o.kind ?? ""))) return null;
  return {
    kind: o.kind as Kind,
    count: o.count !== undefined ? Number(o.count) : undefined,
    require: Array.isArray(o.require) ? o.require.map(String) : undefined,
    requireAccess: Array.isArray(o.require_access) ? o.require_access.map(String) : undefined,
    surfaces: Array.isArray(o.surfaces) ? o.surfaces.map(String) : undefined,
    minFindings: o.min_findings !== undefined ? Number(o.min_findings) : undefined,
    optional: o.optional && isKind(String(o.optional.kind ?? ""))
      ? fromEngagement({ objective: o.optional })!
      : undefined,
  };
}

/** What the harness can see, for an objective to be judged against. */
export interface Evidence {
  state: State;
  map: AssetMap;
  /** flags captured, each with the tool call that observed it */
  flags: Array<{ name?: string; evidence: string }>;
  /** findings that carry at least one evidence id */
  findings: Array<{ id: string; evidence: string[]; asset?: string; surface?: string }>;
  /** surfaces that reached a verdict, per asset */
  reachedBy: Record<string, string[]>;
}

export interface Verdict {
  met: boolean;
  detail: string;
  /** what is still outstanding, which is also the blocker's first paragraph */
  outstanding: string[];
}

/** `<principal>@<asset>`, as a requirement and as a proof. */
function accessClaims(ev: Evidence): string[] {
  const out: string[] = [];
  // A CONFIRMED hypothesis whose record names an access gain is proof, because
  // confirming one required the evidence the board refuses to take on trust.
  for (const [, rec] of Object.entries(ev.state.hypotheses ?? {})) {
    const r = rec as Record<string, any>;
    if (r.state !== "confirmed") continue;
    const m = /([\w.$-]+)\s*@\s*([\w.:-]+)/.exec(`${r.gain ?? ""} ${r.evidence ?? ""}`);
    if (m) out.push(`${m[1]}@${m[2]}`.toLowerCase());
  }
  // ...and a session we hold, which the map records as a trust edge with the
  // principal on it.
  for (const t of ev.map.trust) {
    if ((t.kind === "session" || t.kind === "admin") && t.as) {
      out.push(`${t.as}@${t.to}`.toLowerCase());
    }
  }
  return out;
}

export function evaluate(o: Objective, ev: Evidence): Verdict {
  const outstanding: string[] = [];
  switch (o.kind) {
    case "flags": {
      const want = Number(o.count ?? (o.require?.length ?? 1));
      const got = ev.flags.filter((f) => f.evidence).length;
      if (o.require) {
        for (const name of o.require) {
          if (!ev.flags.some((f) => f.name === name && f.evidence)) {
            outstanding.push(`flag "${name}" not captured with evidence`);
          }
        }
      }
      if (got < want) outstanding.push(`${got}/${want} flags captured with evidence`);
      return {
        met: outstanding.length === 0,
        detail: `${got} flag(s) with an evidence id, ${want} required`,
        outstanding,
      };
    }

    case "access": {
      // Evidence-backed, never a substring of the world model. "no root on
      // web01" satisfied "root on web01" once, because the negation was inside
      // the match.
      const have = new Set(accessClaims(ev));
      for (const want of o.requireAccess ?? []) {
        if (!have.has(want.toLowerCase())) {
          outstanding.push(
            `${want} is not PROVEN — a confirmed hypothesis or a held session ` +
            `naming that principal on that asset, not a sentence in the world model`,
          );
        }
      }
      return {
        met: outstanding.length === 0 && (o.requireAccess?.length ?? 0) > 0,
        detail: have.size > 0
          ? `proven: ${[...have].join(", ")}`
          : "nothing proven: no confirmed hypothesis and no held session names a principal",
        outstanding,
      };
    }

    case "coverage": {
      // The tier-2 bar. No profile ever set this, which is why a defensible
      // negative could not be produced at all.
      const assets = Object.keys(ev.map.assets).filter((a) => !ev.map.assets[a].supersededBy);
      const want = o.surfaces ?? [];
      if (want.length === 0) outstanding.push("coverage objective names no surfaces");
      if (assets.length === 0) outstanding.push("no assets on the map to cover");
      for (const s of want) {
        const missing = assets.filter((a) => !(ev.reachedBy[a] ?? []).includes(s));
        if (missing.length > 0) {
          outstanding.push(`${s}: no verdict on ${missing.join(", ")}`);
        }
      }
      return {
        met: outstanding.length === 0,
        detail: `${want.length} surface(s) across ${assets.length} asset(s)`,
        outstanding,
      };
    }

    case "report": {
      const min = Number(o.minFindings ?? 1);
      const backed = ev.findings.filter((f) => f.evidence.length > 0).length;
      if (backed < min) {
        outstanding.push(
          `${backed}/${min} evidence-backed findings. A finding without an evidence ` +
          `id is not a finding.`,
        );
      }
      return {
        met: outstanding.length === 0,
        detail: `${backed} of ${ev.findings.length} findings carry an evidence id`,
        outstanding,
      };
    }
  }
}

/** The whole stop condition, primary and optional.
 *
 * The optional objective does NOT extend the ceiling -- the budget is the budget
 * -- and it is reported as a separate objective rather than blurred into the
 * first, so "we got access AND covered the rest" does not read as one claim.
 */
export interface Progress {
  primary: Verdict;
  optional?: Verdict;
  /** the primary is met; whether the loop stops depends on the optional one */
  done: boolean;
}

export function progress(o: Objective, ev: Evidence): Progress {
  const primary = evaluate(o, ev);
  if (!o.optional) return { primary, done: primary.met };
  const optional = evaluate(o.optional, ev);
  return { primary, optional, done: primary.met && optional.met };
}
