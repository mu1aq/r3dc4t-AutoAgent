/** The critic, which must fail CLOSED.
 *
 * `state.debate` has been read by `decide()` since it was ported and never
 * opened, so the blocking channel existed with nothing on the other end.
 *
 * Four decisions, each one paid for:
 *
 *   AN OBSERVER THAT CANNOT BLOCK IS ONE A LOSING RUN WALKS PAST. redcat4 ran
 *   five model-driven sidecars across two tmux sessions, four prompt files and
 *   two jsonl streams, and its own notes recorded why one replaced them: "a
 *   losing solver could ride through all of their one-way notes." The count was
 *   not the defect. ONE-WAY was. So the critic opens a debate that `decide()`
 *   enforces: reads, memory writes and board transitions stay allowed, and
 *   nothing else runs until the solver answers.
 *
 *   THE TIMER FIRES FIRST, AND THE SIGNALS ARE A PREFILTER. A signal-based
 *   trigger only fires for a signal somebody modelled, and the way this work dies
 *   is the agent not knowing it is stuck -- one hypothesis took 146 calls while
 *   every counter looked healthy, because the commands differed each time. A
 *   timer is the only thing that fires for an unmodelled stall.
 *
 *   A QUIET TICK REVIEWS A RESULT, NOT EFFORT. All four stuck signals measure
 *   effort, so until this existed nothing ever asked whether a recorded success
 *   was TRUE -- which is how 282 unexamined wins reached a report.
 *
 *   THREE CONSECUTIVE FAILED CALLS ARE A RESULT. redcat5's critic died on a 401
 *   and the run continued unreviewed for ~45 minutes. A critic that cannot be
 *   reached is not a critic that found nothing.
 */
import * as q from "./queries.ts";
import type { State } from "./state.ts";

export const ROLES = ["solver", "critic"] as const;

export interface Trigger {
  why: "timer" | "signal" | "claim";
  detail: string;
  /** on a `claim` tick, the recorded result being re-examined */
  claim?: any;
}

export interface CriticConfig {
  /** seconds between ticks. The timer is the floor, not the only trigger. */
  every_s?: number;
  /** review a recorded RESULT every N ticks, rather than effort */
  claim_review_every?: number;
  /** consecutive failed model calls before the run is marked unreviewed */
  fail_limit?: number;
  /** halt the solver on that, rather than only marking it */
  halt_on_fail?: boolean;
}

/** Is it time, and what for?
 *
 * Order matters and is the one thing this function decides: the TIMER is what
 * makes the critic fire at all, the signals only choose what it looks at, and a
 * claim review happens on a tick where nothing is wrong -- which is exactly when
 * nobody would have asked for one.
 */
export function due(
  st: State, cfg: CriticConfig, entries: q.Entry[], nowMs: number,
  experimentsSinceMovement: number,
): Trigger | null {
  const every = Number(cfg.every_s ?? 420) * 1000;
  const last = Number(st.critic?.last_tick_ms ?? 0);
  if (last && nowMs - last < every) return null;

  const signals = q.stuck(entries, experimentsSinceMovement);
  if (signals.length > 0) {
    return {
      why: "signal",
      detail: signals.map((s) => `${s.signal}: ${s.detail}`).join("\n\n"),
    };
  }

  // A quiet tick. Every stuck signal measures EFFORT, so a quiet tick is the
  // only place a recorded RESULT ever gets examined -- and an unexamined success
  // is the thing that reaches a report and should not have.
  const nth = Number(cfg.claim_review_every ?? 3);
  const tick = Number(st.critic?.tick ?? 0) + 1;
  if (nth > 0 && tick % nth === 0) {
    const wins = q.results(entries).filter((r) => r.class === "conclusive_success");
    if (wins.length > 0) {
      const claim = wins[Math.floor(Math.random() * wins.length)];
      return {
        why: "claim",
        detail: `A recorded SUCCESS, re-examined. Nothing has argued against it.`,
        claim,
      };
    }
  }
  return { why: "timer", detail: "Scheduled review. No signal fired." };
}

/** What the critic is asked. Prose, because the critic is a reasoner.
 *
 * Deliberately NOT "find a problem": a critic told to find something finds
 * something. It is asked to decide whether the solver's own position holds, and
 * REJECT is only one of the three answers it may give.
 */
export const SYSTEM = `You are the critic on an authorized red-team engagement.
You are the same generation of model as the solver and you have none of its
context, which is the point: you see what it RECORDED, not what it meant.

Your job is not to find a problem. It is to answer one question honestly, and
"the solver is right" is a complete answer that you should give whenever it is
true. A critic that always objects is noise, and the solver learns to route
around noise.

Answer in this shape, and nothing else:

VERDICT: AGREE | PRESS | REJECT
BECAUSE: one or two sentences, naming the evidence you read.
ASK: one question the solver must answer, or the single word NONE.

  AGREE   the position holds on the evidence recorded.
  PRESS   the position may hold and the evidence does not establish it. Ask for
          the specific thing that would.
  REJECT  the recorded conclusion contradicts the recorded evidence.

Two things you must check, because they are what goes wrong:

  A REFUTATION NEEDS THE MECHANISM TO HAVE ANSWERED. An attempt that timed out,
  hit a missing tool, or never reached the service teaches nothing about the
  hypothesis it was aimed at. If the solver wrote one of those off as refuted,
  that is REJECT.

  A SUCCESS NEEDS TO BE WHAT IT CLAIMS. "The command exited zero" is not "the
  target demonstrated it". If a recorded win rests on an exit code, a 200
  response, or an absence of errors, that is PRESS at least.

Do not propose an attack. Do not name a technique. You are checking reasoning
against evidence, and a critic that starts solving has stopped reviewing.`;

export interface Review {
  verdict: "AGREE" | "PRESS" | "REJECT" | "UNREADABLE";
  because: string;
  ask: string;
}

/** Parse what came back. An unreadable answer is UNREADABLE, never AGREE:
 * failing closed means a critic that did not say yes did not say yes. */
export function parse(text: string): Review {
  const t = text ?? "";
  const v = /VERDICT:\s*(AGREE|PRESS|REJECT)/i.exec(t);
  const b = /BECAUSE:\s*([\s\S]*?)(?:\nASK:|$)/i.exec(t);
  const a = /ASK:\s*([\s\S]*)$/i.exec(t);
  if (!v) {
    return {
      verdict: "UNREADABLE",
      because: t.slice(0, 400).trim() || "(empty)",
      ask: "Answer in the required shape: VERDICT, BECAUSE, ASK.",
    };
  }
  return {
    verdict: v[1].toUpperCase() as Review["verdict"],
    because: (b?.[1] ?? "").trim(),
    ask: (a?.[1] ?? "").trim() || "NONE",
  };
}

/** The question put to the critic, built from what the harness recorded.
 *
 * Only recorded facts go in: the board, the gap, the counters and -- on a claim
 * tick -- the result being re-examined. Nothing the solver said about itself,
 * because every agent that keeps its own truth diverges, and this lineage proved
 * it with one agent whose own spend read 2/14 while the guard counted 137/36.
 */
export function brief(st: State, entries: q.Entry[], trigger: Trigger): string {
  const c = q.conclusive(entries);
  const cov = q.coverage(entries).slice(0, 8);
  const lines = [
    `TRIGGER: ${trigger.why}`,
    trigger.detail,
    "",
    `GAP: ${st.gap?.position || "(unrecorded)"} -> ${st.gap?.objective || "(unrecorded)"}`,
    `hops named: ${(st.gap?.hops ?? []).join(" -> ") || "(none)"}`,
    `verified movement: ${st.gap?.movement ?? 0}`,
    "",
    `EXPERIMENTS: ${st.experiments}  focus: ${st.current_hypothesis || "(none)"}`,
    `CONCLUSIVE: ${c.success} success, ${c.failure} failure, ${c.inconclusive} ` +
      `inconclusive (${(c.inconclusiveRatio * 100).toFixed(0)}% never reached a mechanism)`,
    "",
    "BOARD:",
  ];
  for (const [h, rec] of Object.entries(st.hypotheses ?? {})) {
    const r = rec as Record<string, any>;
    const per = st.per_hypothesis?.[h];
    lines.push(
      `  ${h} [${r.state}] ${r.claim ?? ""}` +
      (per ? `  (${per.spent} spent, ${per.inconclusive} inconclusive)` : "") +
      (r.evidence ? `\n      evidence: ${r.evidence}` : "") +
      (r.missing ? `\n      missing: ${r.missing}` : ""),
    );
  }
  if (Object.keys(st.hypotheses ?? {}).length === 0) lines.push("  (empty)");
  lines.push("", "SURFACES (calls / reached a verdict / conclusive wins):");
  for (const s of cov) lines.push(`  ${s.surface}: ${s.calls} / ${s.reached} / ${s.wins}`);
  if (trigger.claim) {
    lines.push(
      "",
      "THE CLAIM UNDER REVIEW — a recorded success:",
      `  tool ${trigger.claim.tool}, class ${trigger.claim.class}, ` +
        `reason "${trigger.claim.reason}", asset ${trigger.claim.asset ?? "?"}`,
      `  surfaces ${(trigger.claim.surfaces ?? []).join(", ")}, ` +
        `dialect ${trigger.claim.dialect ?? "?"}`,
      "",
      "Is that reason evidence that the target demonstrated something, or evidence",
      "that a command ran? `ran-clean` means the second.",
    );
  }
  return lines.join("\n");
}

/** Open the debate. BLOCKING: `decide()` refuses every tool but reads, memory
 * writes and board transitions until the solver answers. */
export function openDebate(st: State, trigger: Trigger, review: Review): void {
  st.debate = {
    open: true,
    turn: "solver",
    owner: "critic",
    round: Number(st.debate?.round ?? 0) + 1,
    signal: trigger.why,
    message: `${review.verdict}: ${review.because}\n\n${review.ask}`,
  };
}

export function closeDebate(st: State): void {
  st.debate = { open: false, turn: "", owner: "", round: 0, signal: "" };
}

/** A critic that cannot be reached is not a critic that found nothing.
 *
 * -> the message for the top of the report, or "" while the limit is not
 * reached. On `halt_on_fail` the caller also sets `state.halted`, which stops
 * every tool call: the strictest reading of fail-closed, and the right one on a
 * client engagement where an unreviewed claim becomes a sentence in a document.
 */
export function noteFailure(st: State, cfg: CriticConfig, err: string): string {
  const n = Number(st.critic?.failures ?? 0) + 1;
  st.critic = { ...(st.critic ?? {} as any), failures: n, last_error: err };
  const limit = Number(cfg.fail_limit ?? 3);
  if (n < limit) return "";
  return `The critic failed ${n} times in a row (${err}). Everything recorded ` +
    `since is unexamined.`;
}

export function noteSuccess(st: State, nowMs: number, review: Review): void {
  st.critic = {
    ...(st.critic ?? {} as any),
    failures: 0,
    last_error: "",
    tick: Number(st.critic?.tick ?? 0) + 1,
    last_tick_ms: nowMs,
    last_verdict: review.verdict,
    consecutive_stuck: review.verdict === "AGREE"
      ? 0
      : Number(st.critic?.consecutive_stuck ?? 0) + 1,
  };
}
