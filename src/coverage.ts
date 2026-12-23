/** Coverage as a report axis: surface x tactic x did-it-answer, per asset.
 *
 * A coverage claim needs a vocabulary the client already reads, and mapping the
 * surface labels against ATT&CK is what exposed the holes this fills. Three of
 * them were schema holes rather than missing content:
 *
 *   DISCOVERY WAS NOT SPLIT FROM RECONNAISSANCE. `scan` and `enum` scored as one
 *   thing, so the outside-in view and the inside-out view could not be reported
 *   separately -- and those are two different sentences in a report.
 *
 *   THERE WAS NO LABEL FOR COLLECTION. Staging data and pushing it out were both
 *   `exfil`, and only one of those is something an authorised test does.
 *
 *   INITIAL ACCESS EXISTED ONLY AS THE TECHNIQUE THAT ACHIEVED IT. "Which tactic
 *   reached this host" had no field to read, and it is what a client reads first.
 *
 * The decision on that last one, recorded here because it was an open question:
 * Initial Access is NOT a fourth label. It is the `attack` value of the TACTIC
 * field crossed with `reached`, because that is the same fact and one field is
 * cheaper to keep honest than two. The technique stays as the surface label, so
 * "which tactic reached this host, by what technique" is one query over two
 * fields rather than a third thing to maintain.
 *
 * Defense Evasion and Impact stay absent, and that is a standing decision: an
 * authorised test should look like what the client agreed to, and destructive
 * actions are blocked. The related real gap is EGRESS -- attributable
 * infrastructure -- which is about where we appear to come from, not about hiding.
 */
import type { Map as AssetMap } from "./map.ts";
import { coverage as hostGaps } from "./map.ts";
import type { State } from "./state.ts";

/** `surface|tactic|reached` -> count. Bounded by the label whitelist x 3 x 2, so
 * it can live in state without growing with the run. */
export function key(surface: string, tactic: string, reached: boolean): string {
  return `${surface}|${tactic}|${reached ? "reached" : "no"}`;
}

/** Count one classified result on every surface it touched. */
export function record(
  st: State, surfaces: string[], tactic: string, reached: boolean, asset = "",
  m?: AssetMap,
): void {
  const axis = (st.axis ??= {});
  for (const s of surfaces) {
    const k = key(s, tactic, reached);
    axis[k] = (axis[k] ?? 0) + 1;
    // The HOST axis. Coverage could not answer "which host was never reached on
    // this surface", because the grouping had no target in it at all.
    if (m && asset && m.assets[asset] && reached) {
      const list = (m.assets[asset].surfaces ??= []);
      if (!list.includes(s)) list.push(s);
    }
  }
}

export interface Row {
  surface: string;
  tactic: string;
  reached: number;
  unreached: number;
}

export function rows(st: State): Row[] {
  const by = new Map<string, Row>();
  for (const [k, n] of Object.entries(st.axis ?? {})) {
    const [surface, tactic, got] = k.split("|");
    const id = `${surface}|${tactic}`;
    const r = by.get(id) ?? { surface, tactic, reached: 0, unreached: 0 };
    if (got === "reached") r.reached += n;
    else r.unreached += n;
    by.set(id, r);
  }
  return [...by.values()].sort((a, b) =>
    a.surface === b.surface ? a.tactic.localeCompare(b.tactic) : a.surface.localeCompare(b.surface));
}

/** Which assets were never reached on a surface somebody else was reached on.
 *
 * The question a single-host data model could not express, and the one that turns
 * "we tested SMB" into "we tested SMB on four of five hosts, and here is the
 * fifth". */
export function hostAxis(st: State, m: AssetMap): Record<string, string[]> {
  const done: Record<string, string[]> = {};
  for (const [id, a] of Object.entries(m.assets)) {
    if (a.supersededBy) continue;
    for (const s of a.surfaces ?? []) (done[s] ??= []).push(id);
  }
  // Only surfaces this run actually worked are asked about: a surface nobody
  // touched anywhere is not a coverage gap, it is out of scope of the test.
  const worked = new Set(rows(st).map((r) => r.surface));
  for (const s of worked) done[s] ??= [];
  return hostGaps(m, done);
}

export function render(st: State, m: AssetMap): string {
  const out = [
    "<!-- GENERATED. surface x tactic x did-the-target-answer, then the host axis. -->",
    "# Coverage",
    "",
    "| surface | tactic | answered | no answer |",
    "|---|---|---:|---:|",
  ];
  const all = rows(st);
  if (all.length === 0) out.push("| (nothing yet) | | | |");
  for (const r of all) {
    out.push(`| ${r.surface} | ${r.tactic} | ${r.reached} | ${r.unreached} |`);
  }
  out.push(
    "",
    "## Initial Access",
    "",
    "`tactic = attack` crossed with `answered` is Initial Access; the surface",
    "label is the technique that achieved it. Not a field of its own, on purpose:",
    "one field is cheaper to keep honest than two that must agree.",
    "",
  );
  const ia = all.filter((r) => r.tactic === "attack");
  if (ia.length === 0) out.push("No attack has been attempted yet.");
  for (const r of ia) {
    out.push(`- ${r.surface}: ${r.reached} answered, ${r.unreached} never arrived`);
  }
  out.push("", "## Never reached, by host", "");
  const gaps = hostAxis(st, m);
  const any = Object.entries(gaps).filter(([, xs]) => xs.length > 0);
  if (any.length === 0) out.push("(no gaps, or no assets on the map)");
  for (const [surface, assets] of any) {
    out.push(`- ${surface}: ${assets.join(", ")}`);
  }
  return out.join("\n");
}
