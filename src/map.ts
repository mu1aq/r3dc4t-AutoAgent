/** The map, because more than one machine is the normal case.
 *
 * Four things were keyed on the assumption of a single host: coverage had no
 * host axis, every fact was keyed on an address, no reachability fact carried a
 * vantage point, and the run directory was per target. The last one is fixed
 * (Phase 1) and this file is the other three.
 *
 * A REACHABILITY FACT WITHOUT A VANTAGE IS NOT A FACT. "10.0.5.7:445 answered"
 * is a statement about a RELATION -- reachable FROM here, over this route, at
 * this time -- and recording it as a fact about the world is what makes it
 * silently wrong after a pivot. Nothing is ever deleted on a pivot: every edge
 * from the old vantage stays true and stays labelled with it. What a pivot
 * demands is RE-ENUMERATION from the new one, which is the entire reason the
 * pivot was worth making.
 *
 * And the gap becomes a PATH QUERY. The ranking the loop already asks for --
 * confidence x gap closed / cost -- is computable over a graph, instead of a
 * judgement made from prose, so "which host next" stops being answered by
 * recency.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as asset from "./asset.ts";
import type { Asset } from "./asset.ts";

/** What a hop buys, ordered. The loop's own ranking, as a number the map can
 * sort on: an action that only adds a fact is worth less than one that adds
 * access, and that ordering is the loop's, not this file's invention. */
export const GAIN = {
  access: 4,
  credential: 3,
  surface: 2,
  fact: 1,
} as const;
export type Gain = keyof typeof GAIN;

export interface Reach {
  /** where we were standing. "local" is the attack host. */
  vantage: string;
  asset: string;
  ports: number[];
  /** interface, tunnel or proxy chain -- how the packets actually went */
  route: string;
  evidence: string;
  at: number;
}

export type TrustKind =
  | "authenticates" // credential C authenticates to A as principal P
  | "trusts" // A trusts domain D
  | "admin" // principal P is local admin on A
  | "session" // we hold a session on A as user U
  | "canreach"; // A can reach B even though WE cannot

export interface Trust {
  kind: TrustKind;
  from: string;
  to: string;
  /** the principal, the credential, the user -- whichever the kind names */
  as?: string;
  gain: Gain;
  /** what it would cost to use: time, noise, risk. Relative, not a unit. */
  cost: number;
  evidence: string;
  at: number;
}

export interface Map {
  schema: number;
  assets: Record<string, Asset>;
  reach: Reach[];
  trust: Trust[];
  /** where we are standing NOW. Every reachability fact recorded from here
   * carries it. */
  vantage: string;
  /** Our own address per vantage, from `ip route get <target>`. Three things
   * depend on it: the scope exemption for our own address, the listener-binding
   * warning that names the interface, and the callback address a payload is
   * given. Re-run per pivot, never cached per run. */
  ours: Record<string, { address: string; dev: string; at: number }>;
}

export function fresh(): Map {
  return { schema: 1, assets: {}, reach: [], trust: [], vantage: "local", ours: {} };
}

export function pathFor(rundir: string): string {
  return join(rundir, "recon/map.json");
}

export function load(rundir: string): Map {
  try {
    const raw = readFileSync(pathFor(rundir), "utf8").trim();
    return raw ? { ...fresh(), ...JSON.parse(raw) } : fresh();
  } catch {
    return fresh();
  }
}

export function save(rundir: string, m: Map): void {
  writeFileSync(pathFor(rundir), JSON.stringify(m, null, 1));
}

function blank(id: string, at: number): Asset {
  return { id, ids: {}, addresses: {}, names: [], spent: 0, merged: [], at };
}

/** Record an address at the current vantage, creating the asset if new. */
export function seen(m: Map, address: string, at = 0, vantage = m.vantage): string {
  const key = asset.addressKey(vantage, address);
  for (const a of Object.values(m.assets)) {
    if ((a.addresses[vantage] ?? []).includes(address) && !a.supersededBy) return a.id;
  }
  const a = (m.assets[key] ??= blank(key, at));
  (a.addresses[vantage] ??= []).push(address);
  return a.id;
}

export interface IdResult {
  id: string;
  decision: asset.Decision;
  /** what to tell the operator, when the decision is one that needs saying */
  note: string;
}

/** Record an identifier against an asset, and act on what it means.
 *
 * A merge RE-KEYS THE ACCOUNTING. Coverage, effort and the board move with it,
 * or a merge halves the recorded effort and the next decision is made on a
 * number wrong by a factor of two.
 */
export function identify(
  m: Map,
  id: string,
  kind: string,
  value: string,
  evidence: string,
  at = 0,
  liveAddresses: Set<string> = new Set(),
): IdResult {
  const a = (m.assets[id] ??= blank(id, at));
  const decision = asset.classify(m.assets, id, kind, value, liveAddresses);
  const obs: asset.Observation = { kind: kind as asset.Kind, value, evidence, at };

  switch (decision.action) {
    case "merge":
    case "multihomed": {
      const into = decision.action === "merge" ? decision.into : decision.id;
      mergeInto(m, into, id);
      (m.assets[into].ids[kind] ??= []).push(obs);
      return {
        id: into,
        decision,
        note: decision.action === "multihomed"
          ? `${id} and ${into} answered at once with the same ${kind}: one asset ` +
            `with two interfaces, not two assets.`
          : `${id} is ${into} at another address (${kind} matches). Effort, ` +
            `coverage and the board move with it.`,
      };
    }
    case "split": {
      const next = `${id}#${Object.keys(m.assets).filter((k) => k.startsWith(`${id}#`)).length + 2}`;
      a.supersededBy = next;
      const fresh_ = blank(next, at);
      fresh_.supersedes = id;
      fresh_.addresses = structuredClone(a.addresses);
      fresh_.ids[kind] = [obs];
      m.assets[next] = fresh_;
      return {
        id: next,
        decision,
        note: `${kind} CHANGED at this address (${decision.was.slice(0, 24)} -> ` +
          `${value.slice(0, 24)}): DHCP reuse or a rebuilt host. The asset is split, ` +
          `not updated — the old observations belong to the old machine and deleting ` +
          `them would rewrite history. ${next} starts with no facts.`,
      };
    }
    default: {
      (a.ids[kind] ??= []).push(obs);
      return { id, decision, note: "" };
    }
  }
}

/** Move everything that was keyed on `from` onto `into`. */
function mergeInto(m: Map, into: string, from: string): void {
  if (into === from) return;
  const dst = (m.assets[into] ??= blank(into, 0));
  const src = m.assets[from];
  if (!src) return;
  for (const [v, addrs] of Object.entries(src.addresses)) {
    const list = (dst.addresses[v] ??= []);
    for (const x of addrs) if (!list.includes(x)) list.push(x);
  }
  for (const [k, obs] of Object.entries(src.ids)) (dst.ids[k] ??= []).push(...obs);
  for (const n of src.names) if (!dst.names.includes(n)) dst.names.push(n);
  dst.os ??= src.os;
  // the half that is actually load-bearing: a merge that loses effort makes the
  // next decision on a number wrong by a factor of two
  dst.spent += src.spent;
  dst.merged.push(from, ...src.merged);
  delete m.assets[from];
  for (const r of m.reach) if (r.asset === from) r.asset = into;
  for (const t of m.trust) {
    if (t.from === from) t.from = into;
    if (t.to === from) t.to = into;
  }
}

export function reach(m: Map, r: Omit<Reach, "vantage"> & { vantage?: string }): void {
  m.reach.push({ ...r, vantage: r.vantage ?? m.vantage });
}

export function trust(m: Map, t: Trust): void {
  const same = m.trust.find(
    (x) => x.kind === t.kind && x.from === t.from && x.to === t.to && x.as === t.as,
  );
  if (same) Object.assign(same, t);
  else m.trust.push(t);
}

/** Move the vantage. Nothing is deleted: every edge keeps the vantage it was
 * observed from, and what the move requires is re-enumeration. */
export function pivot(m: Map, vantage: string): string[] {
  const was = m.vantage;
  m.vantage = vantage;
  const known = m.reach.filter((r) => r.vantage === vantage).length;
  return [
    `vantage ${was} -> ${vantage}.`,
    `Every reachability fact from ${was} stays true and stays labelled with it; ` +
      `none of it is a fact about ${vantage}.`,
    known === 0
      ? "Nothing has been enumerated from here yet. The newly reachable set is the " +
        "entire reason this pivot was worth making, and the inventory gate applies " +
        "again: a new vantage is new surface."
      : `${known} reachability facts already recorded from here.`,
    "Re-run the route resolution: which interface reaches a target, and what " +
      "address it sees us as, are both different now.",
  ];
}

// ── the gap as a path ───────────────────────────────────────────────────────

export interface Hop {
  to: string;
  via: TrustKind;
  as?: string;
  gain: Gain;
  cost: number;
}

/** The cheapest route from here to the objective, by cost / gain.
 *
 * Dijkstra over trust edges with weight `cost / gain`, so a hop that buys access
 * outranks one that buys a fact at the same cost. `canreach` edges are what make
 * this worth having: an asset we cannot touch is reachable through one we can.
 */
export function path(m: Map, from: string, to: string): Hop[] | null {
  if (from === to) return [];
  const dist = new global.Map<string, number>([[from, 0]]);
  const prev = new global.Map<string, Hop>();
  const seen_ = new Set<string>();
  while (true) {
    let cur = "";
    let best = Infinity;
    for (const [n, d] of dist) {
      if (!seen_.has(n) && d < best) {
        best = d;
        cur = n;
      }
    }
    if (!cur) break;
    if (cur === to) break;
    seen_.add(cur);
    for (const t of m.trust) {
      if (t.from !== cur) continue;
      const w = Math.max(0.01, t.cost) / GAIN[t.gain];
      const alt = best + w;
      if (alt < (dist.get(t.to) ?? Infinity)) {
        dist.set(t.to, alt);
        prev.set(t.to, { to: t.to, via: t.kind, as: t.as, gain: t.gain, cost: t.cost });
      }
    }
  }
  if (!dist.has(to)) return null;
  const out: Hop[] = [];
  for (let n = to; n !== from; ) {
    const h = prev.get(n);
    if (!h) return null;
    out.unshift(h);
    n = m.trust.find((t) => t.to === h.to && t.kind === h.via && t.as === h.as)?.from ?? from;
  }
  return out;
}

// ── the counters a single-host data model could not express ─────────────────

/** Which host was never reached on this surface. Coverage with a HOST AXIS,
 * which is the question the old `GROUP BY s.surface` could not express. */
export function coverage(m: Map, surfaces: Record<string, string[]>): Record<string, string[]> {
  const all = Object.keys(m.assets).filter((id) => !m.assets[id].supersededBy);
  const out: Record<string, string[]> = {};
  for (const [surface, done] of Object.entries(surfaces)) {
    out[surface] = all.filter((id) => !done.includes(id));
  }
  return out;
}

/** OBSERVED complexity, which is what the per-hypothesis budget scales on.
 *
 * `pacing.budget()` has read `state.complexity.band` since it was ported and
 * nothing ever wrote it, so every budget has scaled at `medium` -- on a single
 * web host and on a five-host two-domain forest alike. Counted, never labelled:
 * a difficulty label tells you how long the chain is, never where the path is.
 */
export function complexity(m: Map, realms = 0): { band: string; why: string } {
  const live = Object.values(m.assets).filter((a) => !a.supersededBy);
  const hosts = live.length;
  const segments = new Set(
    live.flatMap((a) => Object.values(a.addresses).flat())
      .map((x) => x.split(".").slice(0, 3).join(".")),
  ).size;
  const chain = m.trust.filter((t) => t.kind === "authenticates" || t.kind === "admin").length;
  const hops = m.trust.filter((t) => t.kind === "canreach").length;
  const score = hosts + segments + realms + chain + hops;
  const band = score >= 24 ? "extreme" : score >= 12 ? "high" : score >= 4 ? "medium" : "low";
  return {
    band,
    why: `${hosts} assets, ${segments} segments, ${realms} auth realms, ` +
      `${chain} credential edges, ${hops} indirect-reach edges -> ${score} (${band})`,
  };
}

// ── the projection ──────────────────────────────────────────────────────────

export function render(m: Map): string {
  const out = [
    "<!-- GENERATED from recon/map.json. -->",
    "# Map",
    "",
    `vantage: ${m.vantage}`,
  ];
  const ours = m.ours[m.vantage];
  if (ours) out.push(`we are ${ours.address} on ${ours.dev} from here`);
  out.push("", "## Assets", "");
  const live = Object.values(m.assets).filter((a) => !a.supersededBy);
  if (live.length === 0) out.push("(none)");
  for (const a of live) {
    const addrs = Object.entries(a.addresses)
      .map(([v, xs]) => `${v}: ${xs.join(", ")}`).join("  |  ");
    out.push(`- **${a.id}**${a.os ? ` (${a.os})` : ""}  spent ${a.spent}`);
    if (addrs) out.push(`    ${addrs}`);
    for (const [k, obs] of Object.entries(a.ids)) {
      out.push(`    ${k}: ${obs.map((o) => o.value.slice(0, 32)).join(" -> ")}`);
    }
    if (a.merged.length > 0) out.push(`    absorbed: ${a.merged.join(", ")}`);
    if (a.supersedes) out.push(`    replaces: ${a.supersedes} (same address, new machine)`);
  }
  out.push("", "## Reachable", "");
  if (m.reach.length === 0) out.push("(nothing recorded)");
  for (const r of m.reach) {
    out.push(`- from ${r.vantage}: ${r.asset} on ${r.ports.join(",")} via ${r.route}` +
      `  [${r.evidence}]`);
  }
  out.push("", "## Trust", "");
  if (m.trust.length === 0) out.push("(nothing recorded)");
  for (const t of m.trust) {
    out.push(`- ${t.from} --${t.kind}${t.as ? `(${t.as})` : ""}--> ${t.to}` +
      `  gain ${t.gain}, cost ${t.cost}  [${t.evidence}]`);
  }
  return out.join("\n");
}

export function write(rundir: string, m: Map): void {
  save(rundir, m);
  writeFileSync(join(rundir, "recon/map.md"), render(m));
}
