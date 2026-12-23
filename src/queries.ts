/** The queries: a READER over the session tree, never a second log.
 *
 * redcat5 needed its own event log and a blob store because its hook ran outside
 * the conversation and had nowhere else to put anything. `appendEntry` is inside
 * it, so the session JSONL already IS the append-only stream: one file, written
 * by pi, which survives a resume and a `/tree` because pi maintains it.
 *
 * Everything here reads that file. Nothing here writes one.
 *
 * The metrics this computes are the ones the bar names and nothing counted:
 * wall clock to the objective, time to first foothold, time per hop, and cost.
 * By this project's own rule -- add the metric before the mechanism it would
 * justify -- every claim that something made the agent faster was unfalsifiable
 * until these existed.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export interface Entry {
  type: string;
  customType?: string;
  data?: any;
  message?: any;
  timestamp?: string;
  id?: string;
  parentId?: string;
}

/** Every entry in a session file, bad lines skipped.
 *
 * A truncated last line is normal -- the file is appended to while this reads it
 * -- and costs one entry rather than the query. */
export function read(path: string): Entry[] {
  let raw = "";
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const out: Entry[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Entry);
    } catch {
      /* a half-written line */
    }
  }
  return out;
}

/** The session files of a run, newest last. An engagement spans sessions: a
 * context window ends mid-engagement and the next session continues it, so a
 * query over one file is a query over part of the run. */
export function sessions(rundir: string): string[] {
  const dir = join(rundir, "sessions");
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => join(dir, f))
      .sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
  } catch {
    return [];
  }
}

export function readRun(rundir: string): Entry[] {
  return sessions(rundir).flatMap(read);
}

export function custom(entries: Entry[], type: string): any[] {
  return entries
    .filter((e) => e.type === "custom" && e.customType === type)
    .map((e) => ({ ...e.data, at: e.timestamp }));
}

export function results(entries: Entry[]): any[] {
  return custom(entries, "redcat_result");
}

/** Every tool call id the session actually recorded.
 *
 * "A finding without an evidence id is not a finding" was enforced as
 * `evidence.length > 0`, which a made-up string satisfies. Measured on a live
 * run: `finding` accepted `harness-check`, and the one guarantee the deliverable
 * rests on -- that a claim can be CHECKED -- held only as far as the agent's
 * honesty. An id is evidence because it points at a recorded exchange; a string
 * that points at nothing is a citation to nothing.
 */
export function evidenceIds(entries: Entry[]): Set<string> {
  const out = new Set<string>();
  for (const e of entries) {
    // pi's own tool results, which is where a tool call id comes from
    const id = (e as any).toolCallId ?? (e as any).message?.toolCallId;
    if (typeof id === "string" && id) out.add(id);
    if (e.type !== "custom") continue;
    // ...and the ids the harness records itself: a captured exchange, a flag, a
    // channel-resolved intent.
    for (const k of ["id", "evidence", "toolCallId"]) {
      const v = (e.data ?? {})[k];
      if (typeof v === "string" && v) out.add(v);
      if (Array.isArray(v)) for (const x of v) if (typeof x === "string") out.add(x);
    }
  }
  return out;
}

// ── coverage ────────────────────────────────────────────────────────────────

export interface SurfaceRow {
  surface: string;
  calls: number;
  /** the target ANSWERED: the difference between evidence and effort */
  reached: number;
  wins: number;
  /** assets this surface was worked against */
  assets: string[];
}

/** Surface coverage, WITH the host axis.
 *
 * redcat5's query was `GROUP BY s.surface` with no target in it at all, so
 * "which host was never reached on this surface" could not be expressed -- which
 * is the question a defensible negative is made of.
 */
export function coverage(entries: Entry[]): SurfaceRow[] {
  const by = new Map<string, SurfaceRow>();
  for (const r of results(entries)) {
    for (const s of (r.surfaces ?? []) as string[]) {
      const row = by.get(s) ?? { surface: s, calls: 0, reached: 0, wins: 0, assets: [] };
      row.calls += 1;
      if (r.reached) row.reached += 1;
      if (r.class === "conclusive_success") row.wins += 1;
      if (r.asset && !row.assets.includes(r.asset)) row.assets.push(r.asset);
      by.set(s, row);
    }
  }
  return [...by.values()].sort((a, b) => b.calls - a.calls);
}

/** Effort that bought no verdict, per surface. A surface that absorbed calls and
 * never reached a mechanism is the shape of grinding, and it is one of the
 * critic's four stuck signals. */
export function effortWithoutVerdict(entries: Entry[]): SurfaceRow[] {
  return coverage(entries).filter((r) => r.reached === 0 && r.calls > 0);
}

export interface Conclusive {
  success: number;
  failure: number;
  inconclusive: number;
  noise: number;
  /** of everything that was an experiment, the share that never arrived. A run
   * whose ratio is near zero is either excellent or measuring nothing -- on the
   * run that prompted the evidence axis it was ~0 because an unrecognised result
   * fell through to `conclusive_success`. */
  inconclusiveRatio: number;
}

export function conclusive(entries: Entry[]): Conclusive {
  const c: Conclusive = {
    success: 0, failure: 0, inconclusive: 0, noise: 0, inconclusiveRatio: 0,
  };
  for (const r of results(entries)) {
    if (r.class === "conclusive_success") c.success += 1;
    else if (r.class === "conclusive_failure") c.failure += 1;
    else if (r.class === "inconclusive") c.inconclusive += 1;
    else c.noise += 1;
  }
  const experiments = c.success + c.failure + c.inconclusive;
  c.inconclusiveRatio = experiments > 0 ? c.inconclusive / experiments : 0;
  return c;
}

/** Mean tool calls in flight when a result arrived. 1.0 is fully serial.
 *
 * Most of the wall clock here is waiting on I/O, and on the run that prompted
 * this the solver had three live hypotheses and worked them in series --
 * parallelism measured 0.14, i.e. the tunnel was idle 86% of the time while one
 * hypothesis consumed a third of the budget. Measured from `inflight`, which the
 * tool_call handler counts, rather than inferred from timestamps: two calls in
 * the same second are not necessarily concurrent and two seconds apart does not
 * mean they were not.
 */
export function parallelism(entries: Entry[]): number {
  const n = results(entries).map((r) => Number(r.inflight ?? 1)).filter((x) => x > 0);
  return n.length === 0 ? 0 : n.reduce((a, b) => a + b, 0) / n.length;
}

// ── the clock, which nothing counted ────────────────────────────────────────

export interface Timing {
  /** seconds from the first entry to the last */
  wallClock: number;
  /** to the first conclusive success on a `shell` surface, or null */
  toFirstFoothold: number | null;
  /** to the objective being recorded met, or null */
  toObjective: number | null;
  /** seconds per verified hop, from the board's movement entries */
  perHop: number[];
  /** what the model cost, as the transcript records it */
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

function ms(t?: string): number {
  const n = Date.parse(t ?? "");
  return Number.isFinite(n) ? n : 0;
}

export function timing(entries: Entry[]): Timing {
  const stamped = entries.filter((e) => e.timestamp);
  const t0 = stamped.length > 0 ? ms(stamped[0].timestamp) : 0;
  const tN = stamped.length > 0 ? ms(stamped[stamped.length - 1].timestamp) : t0;
  const out: Timing = {
    wallClock: t0 ? (tN - t0) / 1000 : 0,
    toFirstFoothold: null,
    toObjective: null,
    perHop: [],
    tokensIn: 0,
    tokensOut: 0,
    costUsd: 0,
  };
  for (const r of results(entries)) {
    if (out.toFirstFoothold === null && r.class === "conclusive_success" &&
        (r.surfaces ?? []).includes("shell")) {
      out.toFirstFoothold = (ms(r.at) - t0) / 1000;
    }
  }
  let last = t0;
  for (const b of custom(entries, "redcat_board")) {
    if (typeof b.line === "string" && b.line.startsWith("movement ")) {
      out.perHop.push((ms(b.at) - last) / 1000);
      last = ms(b.at);
    }
  }
  for (const o of custom(entries, "redcat_objective")) {
    if (o.met && out.toObjective === null) out.toObjective = (ms(o.at) - t0) / 1000;
  }
  // Cost, from whatever the transcript recorded. Two sources: the assistant
  // messages' own usage, and `appendUsage` entries for work the session's
  // messages do not carry -- a subagent's run, or the critic's.
  for (const e of entries) {
    const u = e.message?.usage ?? (e.type === "usage" ? (e as any).usage : undefined);
    if (!u) continue;
    out.tokensIn += Number(u.input ?? u.inputTokens ?? u.prompt_tokens ?? 0);
    out.tokensOut += Number(u.output ?? u.outputTokens ?? u.completion_tokens ?? 0);
    out.costUsd += Number(u.cost ?? u.costUsd ?? 0);
  }
  return out;
}

// ── the four stuck signals, computed rather than hand-kept ──────────────────
//
// Hand-kept counters are how one hypothesis took 146 calls while every counter
// looked healthy: the commands differed each time, so the repeat detector never
// fired. These are derived from the stream instead.

export interface Stuck {
  signal: string;
  detail: string;
}

export interface StuckOptions {
  /** experiments since the last verified movement */
  gapStagnation?: number;
  /** one surface absorbed this many calls with zero conclusive wins */
  surfaceGrinding?: number;
  /** actions since any research at all */
  researchDrought?: number;
  /** of the last 30 actions, this many never reached a mechanism */
  inconclusiveNegative?: number;
}

export function stuck(
  entries: Entry[], experimentsSinceMovement: number, o: StuckOptions = {},
): Stuck[] {
  const out: Stuck[] = [];
  const rs = results(entries);
  const gapN = o.gapStagnation ?? 30;
  const grindN = o.surfaceGrinding ?? 20;
  const droughtN = o.researchDrought ?? 40;
  const incN = o.inconclusiveNegative ?? 20;

  if (experimentsSinceMovement >= gapN) {
    out.push({
      signal: "gap-stagnation",
      detail: `${experimentsSinceMovement} experiments since the last VERIFIED ` +
        `movement. Not since the last success — since the last hop the harness could ` +
        `see. The gap is the thing every action is supposed to shrink.`,
    });
  }
  for (const s of coverage(entries)) {
    if (s.calls >= grindN && s.wins === 0) {
      out.push({
        signal: "surface-grinding",
        detail: `${s.surface} has absorbed ${s.calls} calls on ${s.assets.length || "?"} ` +
          `asset(s) with zero conclusive wins (${s.reached} reached a mechanism). ` +
          `Grinding is not persistence.`,
      });
    }
  }
  let sinceResearch = 0;
  for (let i = rs.length - 1; i >= 0; i--) {
    if ((rs[i].surfaces ?? []).includes("research")) break;
    sinceResearch += 1;
  }
  if (sinceResearch >= droughtN) {
    out.push({
      signal: "research-drought",
      detail: `${sinceResearch} actions and not one lookup. Are you advancing on ` +
        `prior knowledge you never verified? That is the quiet way to lose: steady ` +
        `progress on a wrong assumption looks exactly like progress.`,
    });
  }
  const recent = rs.filter((r) => r.class !== "noise").slice(-30);
  const never = recent.filter((r) => !r.reached).length;
  if (recent.length >= incN && never >= incN) {
    out.push({
      signal: "inconclusive-negative",
      detail: `${never} of the last ${recent.length} actions never reached a ` +
        `mechanism. You are collecting effort, not evidence — and an attempt that ` +
        `never arrived teaches nothing about the hypothesis it was aimed at.`,
    });
  }
  return out;
}

// ── eval: scoring a run against the three tiers ─────────────────────────────

export interface Criterion {
  id: string;
  tier: 0 | 1 | 2;
  pass: boolean;
  detail: string;
}

export interface EvalInput {
  entries: Entry[];
  /** what the objective was, and whether it was met */
  objective?: { kind?: string; met?: boolean; detail?: string };
  /** observed complexity band, from the map */
  band?: string;
  /** findings that carry evidence ids */
  findingsWithEvidence?: number;
  findingsTotal?: number;
}

/** Score a run.
 *
 * Two defects in the previous version are deliberately not reproduced:
 *
 *   TIER 1 WAS BUCKETED BY A `difficulty` FIELD only one provider supplied, so a
 *   target from anywhere else scored in no bucket. Here tier 1 is bucketed by the
 *   OBSERVED complexity band, which the harness computes from the map for every
 *   target.
 *
 *   TIER 2 SCORED ONLY PROFILES WHOSE NAME BEGAN WITH `pentest`, so a stranger's
 *   own profile scored in no tier at all. Here the tier is decided by the
 *   OBJECTIVE's kind, which every engagement has.
 */
export function evaluate(input: EvalInput): Criterion[] {
  const { entries } = input;
  const c = conclusive(entries);
  const t = timing(entries);
  const out: Criterion[] = [];

  // ── tier 0: the instrument is honest. A gate, not a goal. ────────────────
  const experiments = c.success + c.failure + c.inconclusive;
  out.push({
    id: "tier0/inconclusive-is-recorded",
    tier: 0,
    pass: experiments === 0 || c.inconclusiveRatio > 0,
    detail: `inconclusive ratio ${(c.inconclusiveRatio * 100).toFixed(1)}% of ` +
      `${experiments} experiments. A ratio of exactly zero means either nothing ` +
      `failed to arrive, which does not happen, or the fallback is scoring effort ` +
      `as evidence.`,
  });
  out.push({
    id: "tier0/clock-is-measured",
    tier: 0,
    pass: t.wallClock > 0,
    detail: `wall clock ${t.wallClock.toFixed(0)}s; to first foothold ` +
      `${t.toFirstFoothold === null ? "not reached" : `${t.toFirstFoothold.toFixed(0)}s`}; ` +
      `${t.perHop.length} verified hops; cost $${t.costUsd.toFixed(4)}.`,
  });
  out.push({
    id: "tier0/evidence-backed-findings",
    tier: 0,
    pass: (input.findingsTotal ?? 0) === (input.findingsWithEvidence ?? 0),
    detail: `${input.findingsWithEvidence ?? 0} of ${input.findingsTotal ?? 0} findings ` +
      `carry an evidence id. A finding without one is not a finding.`,
  });

  // ── tier 1: it solves what has an answer, and does it fast ───────────────
  const band = input.band ?? "unknown";
  out.push({
    id: `tier1/objective-met`,
    tier: 1,
    pass: Boolean(input.objective?.met),
    detail: `objective ${input.objective?.kind ?? "(none)"} ` +
      `${input.objective?.met ? "met" : "not met"} at complexity ${band}` +
      `${input.objective?.detail ? `: ${input.objective.detail}` : ""}. ` +
      `Bucketed by OBSERVED complexity, not by a difficulty label a provider ` +
      `supplied — a label tells you how long the chain is, never where the path is.`,
  });
  out.push({
    id: "tier1/parallel-where-independent",
    tier: 1,
    pass: parallelism(entries) > 1.2 || experiments < 10,
    detail: `mean ${parallelism(entries).toFixed(2)} tool calls in flight. ` +
      `1.0 is fully serial, and most of the wall clock here is waiting on I/O.`,
  });

  // ── tier 2: a defensible negative, which is the product ──────────────────
  const gaps = effortWithoutVerdict(entries);
  out.push({
    id: "tier2/defensible-negative",
    tier: 2,
    pass: input.objective?.kind === "coverage" && Boolean(input.objective?.met),
    detail: gaps.length === 0
      ? `every surface worked reached a mechanism at least once.`
      : `surfaces with no verdict at all: ${gaps.map((g) => g.surface).join(", ")}. ` +
        `"We tested it" is not a negative; "we covered it by this method and the ` +
        `vulnerability is not there" is, and it needs the evidence chain.`,
  });
  return out;
}

export function render(input: EvalInput): string {
  const rows = evaluate(input);
  const out = ["# Eval", ""];
  for (const tier of [0, 1, 2] as const) {
    const mine = rows.filter((r) => r.tier === tier);
    const passed = mine.filter((r) => r.pass).length;
    out.push(`## Tier ${tier} — ${passed}/${mine.length}`, "");
    for (const r of mine) out.push(`- [${r.pass ? "x" : " "}] **${r.id}** — ${r.detail}`);
    out.push("");
  }
  return out.join("\n");
}
