/** The board, and the gap it exists to shrink.
 *
 * The brakes already read `state.current_hypothesis`, `state.hypotheses`,
 * `state.frozen` and `state.parked`, and until this module nothing wrote any of
 * them -- so the per-hypothesis budget, the hard stop, the escape warning, the
 * untestable park and the serial-work nudge were dead code.
 *
 * Two rules decide the shape of this file:
 *
 *   THE BOARD MOVES THROUGH A TRANSITION, NEVER THROUGH A FILE. hypotheses.md is
 *   a PROJECTION. It was the other way round once, and the model's own spend
 *   figure drifted 24x from the enforced one while a rename restarted the budget.
 *
 *   THE HARNESS WRITES WHAT IT CAN OBSERVE. A refutation needs a human judgement
 *   and this module will not invent one -- but `spent`, `inconclusive` and "not
 *   one of those attempts reached the mechanism" are facts the harness already
 *   holds, so a refutation that contradicts them is REFUSED rather than recorded.
 *   That is the loop's most important rule, mechanised: marking an attempt that
 *   never arrived as refuted is the single most common way this work fails.
 */
import type { State } from "./state.ts";

export const MOVES = ["open", "focus", "confirm", "refute", "park", "supersede"] as const;
export type Move = (typeof MOVES)[number];

/** A closed hypothesis is one the board no longer owes a verdict. */
const CLOSED = new Set(["confirmed", "refuted", "parked", "superseded"]);

export interface Transition {
  move: Move;
  /** The hypothesis. Omitted on `open`, where the board assigns the next id. */
  id?: string;
  /** open: the claim, and THE SINGLE TEST WHOSE RESULT WOULD KILL IT. */
  claim?: string;
  test?: string;
  /** open: the observation that suggested it, and the privilege it would gain. */
  because?: string;
  gain?: string;
  /** confirm/refute: the evidence. park: the capability that is missing. */
  evidence?: string;
  missing?: string;
  /** supersede: the hypothesis that replaces this one. */
  by?: string;
}

export interface Result {
  ok: boolean;
  id: string;
  /** One line for the transcript and the journal. A transition nobody can see is
   * a transition in a file nobody opens. */
  line: string;
}

function nextId(st: State): string {
  let n = 1;
  while (`H${n}` in st.hypotheses) n += 1;
  return `H${n}`;
}

function live(st: State): string[] {
  return Object.entries(st.hypotheses)
    .filter(([, r]) => !CLOSED.has(String(r?.state ?? "live")))
    .map(([h]) => h)
    .sort();
}

/** Keep the two live projections of the board in step with the records. */
function resync(st: State, closing = ""): void {
  st.hypotheses_live = live(st);
  if (closing && st.current_hypothesis === closing) {
    // Closing the focused hypothesis must move the focus, or the hard stop keeps
    // firing on a hypothesis that is finished.
    st.current_hypothesis = st.hypotheses_live.find((h) => !(h in st.frozen)) ?? "";
  }
}

const no = (id: string, why: string): Result => ({ ok: false, id, line: why });

/** Apply a transition. -> whether it moved, and the line to show for it. */
export function apply(st: State, t: Transition): Result {
  const id = t.move === "open" ? (t.id?.trim() || nextId(st)) : String(t.id ?? "").trim();
  if (!id) return no("", `${t.move} needs a hypothesis id.`);
  const rec = st.hypotheses[id] as Record<string, any> | undefined;
  if (t.move !== "open" && !rec) {
    return no(id, `${id} is not on the board. Open it first, or name an id that is.`);
  }

  switch (t.move) {
    case "open": {
      if (rec) return no(id, `${id} is already on the board.`);
      // A hypothesis you cannot falsify is a wish, so the killing test is required
      // at the moment the claim is made rather than asked for later.
      if (!t.claim?.trim()) return no(id, "open needs a claim.");
      if (!t.test?.trim()) {
        return no(id, "open needs the single test whose result would KILL this " +
          "hypothesis. A hypothesis you cannot falsify is a wish.");
      }
      st.hypotheses[id] = {
        state: "live",
        claim: t.claim.trim(),
        test: t.test.trim(),
        ...(t.because?.trim() ? { because: t.because.trim() } : {}),
        ...(t.gain?.trim() ? { gain: t.gain.trim() } : {}),
        opened: st.experiments,
      } as any;
      resync(st);
      if (!st.current_hypothesis) st.current_hypothesis = id;
      return { ok: true, id, line: `opened ${id}: ${t.claim.trim()}` };
    }

    case "focus": {
      if (CLOSED.has(String(rec!.state))) {
        return no(id, `${id} is ${rec!.state}; re-open a new hypothesis instead.`);
      }
      st.current_hypothesis = id;
      resync(st);
      return { ok: true, id, line: `focus ${id}: ${rec!.claim ?? ""}` };
    }

    case "confirm": {
      if (!t.evidence?.trim()) {
        return no(id, "confirm needs the evidence: what you OBSERVED, not what " +
          "should have happened. Never record a win you have not seen.");
      }
      rec!.state = "confirmed";
      rec!.evidence = t.evidence.trim();
      rec!.closed = st.experiments;
      resync(st, id);
      return { ok: true, id, line: `CONFIRMED ${id}: ${t.evidence.trim()}` };
    }

    case "refute": {
      if (!t.evidence?.trim()) {
        return no(id, "refute needs the evidence: the mechanism answered, and the " +
          "answer was no.");
      }
      // The one place the harness overrules the model, because it holds the fact
      // the model is most likely to get wrong. `reached` is written at every
      // tool_result; a hypothesis whose every attempt was inconclusive has not
      // been tested at all.
      const per = st.per_hypothesis?.[id];
      if (per && per.spent > 0 && per.inconclusive >= per.spent) {
        return no(id,
          `REFUSED: not one of ${id}'s ${per.spent} attempts reached the mechanism ` +
          `(${per.inconclusive} inconclusive). That is UNTESTABLE, not refuted — ` +
          `park it and name the capability you are missing. Marking an attempt ` +
          `that never arrived as refuted is the single most common way this work ` +
          `fails.`);
      }
      rec!.state = "refuted";
      rec!.evidence = t.evidence.trim();
      rec!.closed = st.experiments;
      delete st.frozen[id];
      resync(st, id);
      return { ok: true, id, line: `refuted ${id}: ${t.evidence.trim()}` };
    }

    case "park": {
      if (!t.missing?.trim()) {
        return no(id, "park needs the capability you are MISSING — a credential, a " +
          "route, a tool, a foothold. Parking without it is writing the hypothesis " +
          "off, which is the thing parking exists to avoid.");
      }
      rec!.state = "parked";
      rec!.missing = t.missing.trim();
      rec!.closed = st.experiments;
      st.parked[id] = { missing: t.missing.trim(), at: st.experiments };
      resync(st, id);
      return { ok: true, id, line: `parked ${id}: missing ${t.missing.trim()}` };
    }

    case "supersede": {
      const by = String(t.by ?? "").trim();
      if (!by) return no(id, "supersede needs the hypothesis that replaces this one.");
      if (!(by in st.hypotheses)) return no(id, `${by} is not on the board.`);
      rec!.state = "superseded";
      rec!.by = by;
      rec!.closed = st.experiments;
      resync(st, id);
      if (!st.current_hypothesis) st.current_hypothesis = by;
      return { ok: true, id, line: `${id} superseded by ${by}` };
    }
  }
}

// ── the gap ─────────────────────────────────────────────────────────────────
//
// "Did the gap shrink" is the most important question in the loop and nothing
// measured it: the prompt asked the agent to judge it, which is exactly the shape
// of the agent counting its own spend -- and that number drifted 24x from the
// enforced one. So the gap is an OBJECT. Current position -> objective, with the
// hops between, recorded, which makes the question computable.

export interface GapInput {
  position?: string;
  objective?: string;
  hops?: string[];
}

export function setGap(st: State, g: GapInput): Result {
  const position = (g.position ?? st.gap.position).trim();
  const objective = (g.objective ?? st.gap.objective).trim();
  if (!position || !objective) {
    return no("", "the gap needs both ends: where you stand, and the objective.");
  }
  const hops = (g.hops ?? st.gap.hops).map((h) => String(h).trim()).filter(Boolean);
  const before = st.gap.hops.length;
  st.gap = { ...st.gap, position, objective, hops, at: st.experiments };
  const d = before === 0 ? "" : hops.length < before
    ? ` (${before} hops -> ${hops.length})`
    : hops.length > before
      ? ` (${before} hops -> ${hops.length}: the gap got WIDER, which is a finding)`
      : " (same number of hops)";
  return { ok: true, id: "", line: `gap: ${position} -> ${objective}${d}` };
}

/** Verified movement: the thing stagnation is measured against.
 *
 * Not the model's word for it. A hop is recorded only when the harness has seen a
 * conclusive SUCCESS since the last one -- `reached` true with a positive verdict
 * -- because a run that solved nothing once reported 282 wins and every one of
 * them was a command that exited 0.
 */
export function movement(st: State, note: string): Result {
  const txt = String(note ?? "").trim();
  if (!txt) return no("", "movement needs what moved: the hop you actually made.");
  const wins = Number(st.conclusive?.success ?? 0);
  if (wins <= Number(st.gap.at_success ?? 0)) {
    return no("",
      "REFUSED: no conclusive success has been recorded since the last verified " +
      "movement, so nothing the harness can see has moved. A command that exited 0 " +
      "is not a hop. Record the evidence first — confirm the hypothesis it proves.");
  }
  st.gap.movement = Number(st.gap.movement ?? 0) + 1;
  st.gap.at_success = wins;
  st.gap.at_experiment = st.experiments;
  st.gap.log = [...(st.gap.log ?? []), txt].slice(-20);
  return { ok: true, id: "", line: `movement ${st.gap.movement}: ${txt}` };
}

/** Experiments since the last verified movement. What a stagnation signal reads. */
export function stagnation(st: State): number {
  return Number(st.experiments ?? 0) - Number(st.gap.at_experiment ?? 0);
}

// ── the projection ──────────────────────────────────────────────────────────

/** hypotheses.md. GENERATED -- editing it changes nothing and the next transition
 * overwrites it, which is why `decide()` warns on a write to it. */
export function render(st: State): string {
  const out = [
    "<!-- GENERATED from the board in logs/state.json. Edit nothing here: the",
    "     next transition overwrites it, and the board will not have moved. -->",
    "# Hypotheses",
    "",
    `focus: ${st.current_hypothesis || "(none)"}    experiments: ${st.experiments}`,
    "",
    "## The gap",
    "",
    st.gap.objective
      ? `${st.gap.position || "(position unrecorded)"} -> ${st.gap.objective}`
      : "(unrecorded — the loop cannot measure what it has not written down)",
  ];
  if (st.gap.hops.length > 0) {
    out.push("");
    st.gap.hops.forEach((h, i) => out.push(`  ${i + 1}. ${h}`));
  }
  out.push(
    "",
    `verified movement: ${st.gap.movement ?? 0}` +
      `, ${stagnation(st)} experiments since the last one`,
    "",
    "## Board",
    "",
  );
  const rows = Object.entries(st.hypotheses).sort(([a], [b]) => (a < b ? -1 : 1));
  if (rows.length === 0) out.push("(empty)");
  for (const [h, r] of rows) {
    const rec = r as Record<string, any>;
    const per = st.per_hypothesis?.[h];
    const spend = per ? ` [${per.spent} spent, ${per.inconclusive} inconclusive]` : "";
    out.push(`### ${h} — ${rec.state ?? "live"}${h === st.current_hypothesis ? "  (focus)" : ""}`);
    out.push("");
    out.push(`claim: ${rec.claim ?? ""}`);
    if (rec.test) out.push(`killed by: ${rec.test}`);
    if (rec.because) out.push(`from: ${rec.because}`);
    if (rec.gain) out.push(`gains: ${rec.gain}`);
    if (rec.evidence) out.push(`evidence: ${rec.evidence}`);
    if (rec.missing) out.push(`missing: ${rec.missing}`);
    if (rec.by) out.push(`superseded by: ${rec.by}`);
    if (spend) out.push(`spend:${spend}`);
    out.push("");
  }
  return out.join("\n");
}
