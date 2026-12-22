/** Pace: the brake that must FAIL OPEN.
 *
 * Split from decide.ts because the two brakes have opposite failure directions
 * and should never share a function. A bug in scope handling must not let a
 * packet out, so authority fails closed; a bug in grind detection must not stop a
 * hunt, so pacing fails open. decide.py held both, and that file carried two
 * contradictory policies in one try block -- which is also how the
 * per-hypothesis budget came to warn on 110 consecutive calls without ever
 * stopping anything.
 *
 * Everything here is accounting: experiment ceiling, per-hypothesis budget and
 * its hard stop, frozen hypotheses, identical results, near-identical retries,
 * rate and burst limits, untestable parking, journal stall. Nothing here decides
 * whether an action is PERMITTED -- only whether it is still worth taking.
 *
 * Order is priority and the first non-ALLOW verdict wins, so each stage is its
 * own function and the rule you are reading is the whole rule.
 */
import type { State } from "./state.ts";
import {
  ALLOW, BLOCK, WARN, clearsABrake, effectiveGuard, fingerprint, msg,
  type Verdict,
} from "./verdicts.ts";

export type Decision = [Verdict, string];

type Stage = (
  tool: string, cmd: string, cfg: any, st: State, g: any, sf: any, mode: string,
) => Decision;

export const STAGES = [
  "ceiling", "hypothesis", "escape", "frozen", "repeats", "rate", "serial",
  "untestable", "memory",
] as const;

/** -> [verdict, message]. Never throws: any bookkeeping error is ALLOW. */
export function pace(tool: string, cmd: string, cfg: any, st: State, g: any, sf?: any): Decision {
  const safety = sf ?? cfg?.safety ?? {};
  try {
    const mode = effectiveGuard(cfg, st);
    for (const stage of [
      ceiling, hypothesis, escape, frozen, repeats, rate, serial, untestable, memory,
    ] as Stage[]) {
      const [v, m] = stage(tool, cmd, cfg, st, g, safety, mode);
      if (v !== ALLOW) return [v, m];
    }
  } catch (e) {
    // accounting must never break the hunt
    return [ALLOW, `[guard] accounting skipped: ${(e as Error).name}`];
  }
  return [ALLOW, ""];
}

const ok: Decision = [ALLOW, ""];

const ceiling: Stage = (_tool, _cmd, cfg, st, _g, _sf, mode) => {
  const exp = Number(st.experiments ?? 0);
  const ceil = Number(cfg.budget.ceiling);
  if (exp >= ceil && mode !== "off") {
    return [BLOCK, msg(
      `EXPERIMENT CEILING ${exp}/${ceil} reached.`,
      "Write your blocker (what is unproven and what capability is missing),",
      "then stop. A ceiling is not a failure — it is the end of this budget.",
    )];
  }
  return ok;
};

/** -> [cap, hard, band, mult]. Scaled by OBSERVED complexity, never by a
 * difficulty label: a five-host two-domain environment earns more attempts per
 * hypothesis than a single web host. */
export function budget(cfg: any, st: State): [number, number, string, number] {
  const band = String(st.complexity?.band ?? "medium");
  const mult = Number(cfg.budget.complexity_scale?.[band] ?? 1.0);
  const cap = Math.max(1, Math.round(Number(cfg.budget.per_hypothesis) * mult));
  // ?? , not a bare read, because a run that started before this knob existed
  // carries a frozen config without it -- and a resumed engagement must not die
  // on a missing key in the brake that is supposed to fail open.
  const hard = Math.max(cap + 2, Math.round(cap * Number(cfg.budget.per_hypothesis_hard ?? 1.5)));
  return [cap, hard, band, mult];
}

const hypothesis: Stage = (tool, cmd, cfg, st, _g, _sf, mode) => {
  const hyp = String(st.current_hypothesis ?? "");
  if (!hyp || mode === "off") return ok;
  const spent = Number(st.per_hypothesis?.[hyp]?.spent ?? 0);
  const [cap, hard, band, mult] = budget(cfg, st);
  if (spent >= hard && !clearsABrake(tool, cmd)) {
    // Enforcement, not the thirtieth nudge. One hypothesis took 146 calls against
    // a cap of 36 while this warned on every one of them; a budget that only warns
    // is a log line. Cleared the way MEMORY STALL is, by doing what it asks:
    // moving the focus changes the per-hypothesis key, so `spent` starts again at
    // zero -- and every tool that can record that stays allowed, so this cannot
    // deadlock.
    return [BLOCK, msg(
      `${hyp} is ${spent}/${cap} over its attempt budget ` +
        `(hard stop at ${hard}; complexity ${band}, x${mult}).`,
      "Target actions are blocked until the board moves. Either move the FOCUS to",
      "another hypothesis, or record what NEW information the next attempt would",
      `produce and why the last ${spent} did not produce it.`,
      "Parking a hypothesis is a result. Repeating it is not.",
    )];
  }
  if (spent >= cap) {
    const m = msg(
      `${hyp} has used ${spent}/${cap} of its attempt budget ` +
        `(complexity ${band}, x${mult}); hard stop at ${hard}.`,
      "A budget is not a wall you push through: it is the point at which",
      "continuing costs more than re-reading the board. Either state what NEW",
      "information the next attempt would produce, or switch.",
    );
    // Under guard.mode="block" this blocked the memory writes too, so the one
    // action that clears it was itself refused. Same exemption as the hard stop.
    return [mode === "block" && !clearsABrake(tool, cmd) ? BLOCK : WARN, m];
  }
  return ok;
};

/** A hypothesis left over budget and still live, while the focus moved on.
 *
 * `spent` is keyed by hypothesis id, so moving the focus to a fresh id restarts
 * the count -- which is the hard stop's one way out. Opening a new hypothesis is
 * a legitimate move and must stay cheap, so this does not block it: it names the
 * hypothesis that was abandoned mid-budget and asks for the verdict that closing
 * it requires. A hypothesis abandoned without a verdict is effort that bought
 * nothing, and it is invisible in every count.
 */
const escape: Stage = (_tool, _cmd, cfg, st, _g, _sf, mode) => {
  if (mode === "off") return ok;
  const [, hard] = budget(cfg, st);
  const cur = String(st.current_hypothesis ?? "");
  const board = st.hypotheses ?? {};
  const stranded = Object.entries(board)
    .filter(([h, r]) =>
      h !== cur &&
      !["refuted", "confirmed", "parked"].includes(String(r?.state)) &&
      Number(st.per_hypothesis?.[h]?.spent ?? 0) >= hard)
    .map(([h]) => h);
  if (stranded.length === 0) return ok;
  return [WARN, msg(
    `Left over budget and still open: ${stranded.sort().join(", ")}.`,
    "Moving the focus restarts the count, so the hard stop those hypotheses hit no",
    "longer applies to them — and neither does a verdict.",
    "Close each one: refute (the mechanism answered no), park (name the capability",
    "you lack) or confirm. An abandoned hypothesis is spend with nothing bought.",
  )];
};

const frozen: Stage = (_tool, _cmd, _cfg, st, _g, _sf, mode) => {
  const hyp = String(st.current_hypothesis ?? "");
  if (!hyp || !(hyp in (st.frozen ?? {}))) return ok;
  const reason = st.frozen[hyp]?.reason ?? "";
  if (mode === "block") {
    return [BLOCK, msg(
      `${hyp} is FROZEN: ${reason}`,
      "Pick a different hypothesis, or re-open it with NEW evidence explaining what",
      "changed.",
    )];
  }
  if (mode === "warn") {
    return [WARN, `[guard] ${hyp} is frozen (${reason}) — switching is expected.`];
  }
  return ok;
};

const repeats: Stage = (tool, cmd, _cfg, st, g, _sf, mode) => {
  const rep = st.repeat?.[fingerprint(tool, cmd)] ?? {};
  const lim = Number(g.identical_result_limit ?? 2);
  if (Number(rep.same_result ?? 0) >= lim) {
    return [BLOCK, msg(
      `This exact command already returned the SAME result ${rep.same_result}x.`,
      `  ${cmd.slice(0, 160)}`,
      "Re-running cannot teach you anything new and may be hammering a stuck",
      `service. The result is in blobs/${String(rep.blob ?? "").slice(0, 12)}. ` +
        "Change the approach.",
    )];
  }
  if (Number(rep.count ?? 0) >= Number(g.repeat_freeze ?? 4) && mode !== "off") {
    const m = msg(
      `${rep.count} near-identical attempts on this action.`,
      "State what NEW information this attempt would produce, or switch.",
    );
    return [mode === "block" ? BLOCK : WARN, m];
  }
  return ok;
};

const rate: Stage = (_tool, _cmd, _cfg, st, g, sf, mode) => {
  const b = st.burst ?? {};
  const window = Number(g.burst_window_s ?? 60);
  const isFresh = Date.now() / 1000 - Number(b.window_start ?? 0) < window;
  if (!isFresh) return ok;
  const n = Number(b.count ?? 0);
  const rl = Number(sf.rate_limit_per_min ?? 0);
  if (rl && n >= rl) {
    return [BLOCK, msg(
      `RATE LIMIT: ${n} requests to ${b.target ?? "?"} in under ${window}s, ` +
        `and this engagement caps it at ${rl}/min.`,
      "Wait for the window, or reduce concurrency. A client agreed to a pace as",
      "well as a scope.",
    )];
  }
  if (n >= Number(g.burst_hard ?? 60)) {
    return [BLOCK, msg(
      `${n} requests to one endpoint in under ${window}s — self-DoS guard.`,
      "Slow down or change vector; you may be rate-limited already, which makes",
      "every result INCONCLUSIVE and your conclusions worthless.",
    )];
  }
  if (n >= Number(g.burst_max ?? 25) && mode !== "off") {
    return [WARN,
      `[burst] ${n} requests to ${b.target ?? "?"} in this window. If you are being ` +
      `throttled, every result collected now is INCONCLUSIVE — including the ones ` +
      `you already recorded.`];
  }
  return ok;
};

/** Several hypotheses live, and all the recent effort on one of them.
 *
 * WARN only, and deliberately so: there is no safe way for a brake to decide that
 * two hypotheses are independent, and being wrong would stop legitimate work. But
 * wall-clock is half of "can it do this well AND fast", and on the run that
 * prompted this the solver had three live hypotheses and worked them in series --
 * `parallelism` measured 0.14, i.e. the tunnel was idle 86% of the time while one
 * hypothesis consumed a third of the budget. The prompt already asks for
 * concurrency; nothing ever noticed its absence.
 */
const serial: Stage = (_tool, _cmd, _cfg, st, g, _sf, mode) => {
  const live = (st.hypotheses_live ?? []).filter(
    (h) => !(h in (st.frozen ?? {})) && !(h in (st.parked ?? {})),
  );
  if (live.length === 0) return ok; // board empty: nothing to compare
  const hyp = String(st.current_hypothesis ?? "");
  const every = Number(g.serial_nudge_every ?? 25);
  if (mode === "off" || live.length < 2 || !hyp || !every) return ok;
  const spent = Number(st.per_hypothesis?.[hyp]?.spent ?? 0);
  if (spent && spent % every === 0) {
    const others = live.filter((h) => h !== hyp).join(", ") || "the others";
    return [WARN, msg(
      `${live.length} hypotheses are live and the last ${spent} actions all went to ${hyp}.`,
      `Still open: ${others}.`,
      "Independent work belongs in the same window: a long scan in the background, a",
      "research sub-agent, and a hands-on probe can all be in flight at once. Serial",
      "work on independent questions is the cheapest wall-clock there is to recover.",
    )];
  }
  return ok;
};

const untestable: Stage = (_tool, _cmd, cfg, st) => {
  const hyp = String(st.current_hypothesis ?? "");
  if (!hyp) return ok;
  const unt = Number(st.per_hypothesis?.[hyp]?.inconclusive ?? 0);
  if (unt >= Number(cfg.budget.untestable_max ?? 4) && !(hyp in (st.parked ?? {}))) {
    return [WARN, msg(
      `${hyp}: ${unt} materially-different attempts and not one reached the mechanism.`,
      "That is UNTESTABLE, not refuted. Park it: record which capability you are",
      "missing (a credential, a route, a tool, a foothold), and come back when you",
      "have it. Do not write it off.",
    )];
  }
  return ok;
};

const memory: Stage = (tool, cmd, cfg, st, g) => {
  const stall = Number(st.journal_stall ?? 0);
  // Enforcement, not a thirty-first nudge. The exemption is what keeps this from
  // deadlocking: every tool that can WRITE the journal stays allowed, so the block
  // is cleared by doing the thing it asks for.
  if (stall >= Number(g.journal_stall_block ?? 40) && !clearsABrake(tool, cmd)) {
    return [BLOCK, msg(
      `MEMORY STALL: ${stall} experiments since the last journal entry.`,
      "Target actions are blocked until you write one. This is not a nudge: disk is",
      "your memory across a relaunch, and an unwritten run cannot survive one — 60",
      "restarts of a run that remembers nothing is 60 first attempts.",
      "Append to journal.md now: what you tried, what you saw, what it ruled out, and",
      "the single thing you will do next and why. Then continue.",
    )];
  }
  if (stall >= Number(g.journal_stall ?? 15)) {
    return [WARN,
      `[memory] ${stall} experiments since the last journal entry. Your successor ` +
      `resumes from those files; an unwritten loop is a loop that did not happen.`];
  }
  // last, because a ceiling warning must not pre-empt a memory block
  const exp = Number(st.experiments ?? 0);
  if (exp === Number(cfg.budget.warn_at)) {
    return [WARN,
      `[budget] ${exp}/${Number(cfg.budget.ceiling)} experiments. Is the privilege gap ` +
      `smaller than 50 actions ago? If not, the vector is wrong, not the effort.`];
  }
  return ok;
};
