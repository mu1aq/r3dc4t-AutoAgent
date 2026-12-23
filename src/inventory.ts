/** The asset inventory, and the saturation accounting the gate reads.
 *
 * The loop says "enumerate maximally before you commit" and nothing enforced it:
 * neither generation stopped the agent committing to an exploit on its third
 * call. The reason is not thoroughness as a virtue -- most of what is needed to
 * chain is already sitting in a thorough enumeration, and the work is COMBINING
 * it. Premature commitment is the usual reason a solvable target stalls.
 *
 * Two halves, and the second is the one that gets skipped:
 *
 *   WHAT EACH ASSET CAN DO.  Not what it is. "SMB on 445" is a service; "a
 *   writable share that anonymous can list" is a function. And `unexplored`: what
 *   about this asset has NOT been looked at. An inventory that only lists what was
 *   found cannot say whether enumeration is finished, which is the whole point.
 *
 *   WHAT WE ALREADY HOLD.  For each credential, token, name, path, certificate
 *   subject, redirect target and leaked string: what it PROVES and what it would
 *   unlock. This is the half that makes a chain visible.
 *
 * Rows live on disk under recon/ and are mirrored in state by COUNT, so the brake
 * reads memory and never the filesystem. No evidence id, not in the inventory --
 * the rule findings already live under.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { State } from "./state.ts";
import { slug } from "./rundir.ts";

/** The asset key for information we hold rather than a host we found. */
export const HELD = "_held";

export interface Row {
  /** the host, the service, the endpoint -- or HELD for information in hand */
  asset: string;
  /** what it can DO, or for held information what it PROVES */
  function: string;
  /** the tool call that observed it. Without one this is a belief, not a row. */
  evidence: string;
  /** what this would unlock, in the gap's own terms:
   * new access > new credential > new surface > new fact */
  implies?: string;
  /** what about this asset has NOT been looked at yet. The column the gate needs. */
  unexplored?: string;
  /** `observed` rows are projected from the log; `recorded` rows are the agent's
   * own reading of what it has. Only a recorded row can carry `unexplored`,
   * because only the agent knows what it has not tried. */
  kind: "observed" | "recorded";
  at: number;
}

function assetDir(dir: string, asset: string): string {
  return join(dir, "recon/assets", slug(asset || "unknown"));
}

/** Append one row. JSONL, so two writers never lose each other's row and a
 * truncated line costs one row rather than the file. */
export function record(dir: string, row: Row): void {
  const d = assetDir(dir, row.asset);
  mkdirSync(d, { recursive: true });
  appendFileSync(join(d, "inventory.jsonl"), `${JSON.stringify(row)}\n`);
}

export function rows(dir: string, asset: string): Row[] {
  try {
    return readFileSync(join(assetDir(dir, asset), "inventory.jsonl"), "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => {
        try {
          return JSON.parse(l) as Row;
        } catch {
          return null;
        }
      })
      .filter((r): r is Row => r !== null);
  } catch {
    return [];
  }
}

/** Count rows per asset in state, so the brake reads memory.
 *
 * `explored` counts only rows that answer the gate's question: a row with
 * `unexplored` filled in. An observed row says what was found and therefore
 * cannot say whether anything is left.
 */
export function mirror(st: State, row: Row): void {
  const key = row.asset || "unknown";
  const inv = (st.inventory ??= {});
  const e = (inv[key] ??= { rows: 0, explored: 0 });
  e.rows += 1;
  if (row.kind === "recorded" && String(row.unexplored ?? "").trim()) e.explored += 1;
}

/** Has the agent said what is still unexplored about this asset? */
export function explored(st: State, asset: string): boolean {
  return Number(st.inventory?.[asset || "unknown"]?.explored ?? 0) > 0;
}

// ── saturation ──────────────────────────────────────────────────────────────
//
// "Enumerate for N calls before attacking" is the arbitrary threshold this
// project exists to avoid: wrong on a single web host and wrong on a five-hop
// forest, in opposite directions. The condition is observational instead -- while
// NEW FACTS are still arriving per experiment, enumeration is not finished.

/** Did this result teach us anything we did not already know?
 *
 * A new fact is a result that REACHED the target and whose surface label or
 * target key has not been seen before.
 *
 * Plus one case where `reached` is false and it is still a fact: a label never
 * seen before. An empty or filtered scan does not mean the target is dead, it
 * means the surface you assumed is not the surface that is there -- and
 * re-classifying a surface is progress, not a stall.
 */
export function newFact(st: State, labels: string[], target: string, reached: boolean): boolean {
  const seen = ((st.facts ??= { seen: {}, window: [] }).seen ??= {});
  const keys = [...labels.map((l) => `s:${l}`), ...(target ? [`t:${target}`] : [])];
  let fresh = false;
  for (const k of keys) {
    if (seen[k]) continue;
    // A surface nobody has labelled is not a discovery, whatever else it is.
    if (k === "s:other" || k === "s:local") continue;
    if (reached || k.startsWith("s:")) fresh = true;
  }
  for (const k of keys) seen[k] = (seen[k] ?? 0) + 1;
  return fresh;
}

/** Record this experiment in the saturation window. Called once per experiment. */
export function observe(st: State, fresh: boolean, window: number): void {
  st.facts ??= { seen: {}, window: [] };
  st.facts.window = [...(st.facts.window ?? []), fresh ? 1 : 0].slice(-Math.max(1, window));
}

/** Has enumeration stopped producing new facts?
 *
 * True once a full window has gone by with nothing new in it. On a target that
 * genuinely yields little the facts stop arriving early and this opens early,
 * which is correct: a thin surface is not a stalled gate.
 */
export function saturated(st: State, window: number): boolean {
  const w = st.facts?.window ?? [];
  return w.length >= Math.max(1, window) && w.every((x) => !x);
}

/** What has not been looked at, for the brake's message. */
export function unexplored(dir: string, st: State, asset: string): string[] {
  const out: string[] = [];
  for (const r of rows(dir, asset)) {
    const u = String(r.unexplored ?? "").trim();
    if (u && !out.includes(u)) out.push(u);
  }
  if (out.length === 0) {
    // Nothing recorded, so the honest answer is the observations that exist and
    // have never been followed up.
    for (const r of rows(dir, asset)) {
      if (r.function && !out.includes(r.function)) out.push(r.function);
    }
  }
  return out.slice(0, 8);
}

// ── the projection ──────────────────────────────────────────────────────────

/** recon/inventory.md: generated, like hypotheses.md.
 *
 * Raw tool output stays in the session rather than being copied here. What belongs
 * in recon/ is the ORGANISED form -- duplicating the bytes is how a run directory
 * reaches a gigabyte.
 */
export function render(dir: string, st: State): string {
  const out = [
    "<!-- GENERATED from the inventory rows under recon/assets/. -->",
    "# Inventory",
    "",
    `saturated: ${saturated(st, (st.facts?.window ?? []).length || 1)}` +
      `   window: ${(st.facts?.window ?? []).join("")}`,
    "",
  ];
  const assets = Object.keys(st.inventory ?? {}).sort();
  if (assets.length === 0) out.push("(nothing recorded)");
  for (const a of assets) {
    const rs = rows(dir, a);
    out.push(`## ${a === HELD ? "held information" : a}`, "");
    for (const r of rs) {
      out.push(`- ${r.function}  [${r.evidence}]`);
      if (r.implies) out.push(`    implies: ${r.implies}`);
      if (r.unexplored) out.push(`    unexplored: ${r.unexplored}`);
    }
    if (rs.length === 0) out.push("(no rows on disk)");
    out.push("");
  }
  return out.join("\n");
}

export function write(dir: string, st: State): void {
  writeFileSync(join(dir, "recon/inventory.md"), render(dir, st));
}
