/** The outer loop: keep going until the objective, or a wall worth naming.
 *
 * A pi session is a turn loop. An ENGAGEMENT is longer than any session: a
 * context window ends mid-engagement, a model call fails, a tunnel drops, and the
 * run has to carry on from disk. So the loop condition is THE OBJECTIVE, never a
 * turn count and never a session.
 *
 * Two rules decide the shape:
 *
 *   EVERY ITERATION BEGINS WITH ORIENT. The generation before last restarted
 *   sixty times and remembered nothing each time, which is sixty first attempts.
 *   An outer loop over a run that does not write its memory is a WASTE
 *   AMPLIFIER, so the memory contract is a prerequisite rather than a nicety --
 *   and this module refuses to restart a run whose journal has not moved.
 *
 *   A RESTART IS NOT FREE AND MUST BE VISIBLE. redcat5 counted restarts against
 *   a budget and said why each one happened. An outer loop that silently
 *   relaunches hides the thing most worth seeing.
 */
import type { Progress } from "./objective.ts";
import type { State } from "./state.ts";

export type Stop =
  | "objective" // done, and the deliverable is the point
  | "ceiling" // the end of this budget, which is not a failure
  | "blocker" // the agent wrote what is unproven and what it lacks
  | "board-exhausted" // every hypothesis closed or parked: a RESULT
  | "unreviewed" // the critic could not be reached: fail closed
  | "halted" // the operator
  | "restart-budget" // relaunching is not progress
  | "no-memory"; // the loop would amplify waste rather than work

export interface Decision {
  /** null means: keep going */
  stop: Stop | null;
  /** what to write down about stopping, or about continuing */
  why: string;
  /** does this iteration need a relaunch, and why */
  restart?: string;
}

export interface LoopConfig {
  /** relaunches allowed per engagement. Not unlimited: a restart that fixes
   * nothing is a restart that spends the budget twice. */
  max_restarts?: number;
  /** consecutive iterations with no journal write before the loop refuses to
   * continue. An unwritten loop is a loop that did not happen. */
  memory_stall_limit?: number;
}

/** What ended the session, as the harness can tell them apart.
 *
 * Each needs a different answer and three of them must NOT end the engagement:
 * pi compacts a context overflow by itself and the loop only has to re-prompt;
 * the model router already falls back on a failed call, so the loop backs off;
 * a usage limit is a wait and not a result, and spending a restart on one is
 * exactly the waste the restart budget exists to prevent.
 */
export type SessionEnd =
  | "turn-complete"
  | "context-overflow"
  | "model-failed"
  | "usage-limit"
  | "silent"
  | "crashed";

export interface Reaction {
  /** seconds to wait before the next iteration */
  backoffS: number;
  /** does this consume one of the restart budget? */
  costsRestart: boolean;
  why: string;
}

export function react(end: SessionEnd, consecutive: number): Reaction {
  switch (end) {
    case "turn-complete":
      return { backoffS: 0, costsRestart: false, why: "the turn finished; continue" };
    case "context-overflow":
      return {
        backoffS: 0,
        costsRestart: false,
        why: "pi compacts a context overflow itself. Re-prompt from the memory " +
          "files, which is what they are for.",
      };
    case "model-failed":
      return {
        // The router already sent the retry to the FALLBACK model, because
        // retrying a model that is refusing or overloaded is the one thing that
        // cannot help. What is left for the loop is to wait.
        backoffS: Math.min(300, 2 ** Math.min(consecutive, 6) * 5),
        costsRestart: false,
        why: `model call failed ${consecutive}x; the router has already moved to ` +
          `the fallback, so this is a wait, not a restart`,
      };
    case "usage-limit":
      return {
        backoffS: 900,
        costsRestart: false,
        why: "a usage limit is a WAIT and not a result. Spending a restart on one " +
          "is how a budget gets burned on nothing.",
      };
    case "silent":
      return {
        backoffS: 0,
        costsRestart: true,
        why: "no output for too long: kill the ATTEMPT, not the run",
      };
    case "crashed":
      return { backoffS: 5, costsRestart: true, why: "the session died" };
  }
}

export interface Iteration {
  state: State;
  progress: Progress;
  /** experiments at the start of the previous iteration, to see whether the run
   * is doing anything at all */
  lastExperiments: number;
  /** the journal fingerprint at the start of the previous iteration */
  lastJournalFp: string;
  restartsUsed: number;
  /** the agent wrote a blocker: what is unproven, and which capability is
   * missing to prove it */
  blocker?: string;
}

/** Should the loop run another iteration?
 *
 * Order is the policy. The operator's halt and an unreviewed run come before the
 * objective, because a run nothing argued against has not met an objective -- it
 * has recorded that it did.
 */
export function next(it: Iteration, cfg: LoopConfig = {}): Decision {
  const st = it.state;

  if (st.halted) {
    return { stop: "halted", why: "Halted by the operator. Write the report from what is recorded." };
  }
  if (st.unreviewed) {
    return {
      stop: "unreviewed",
      why: `${st.unreviewed} Stopping rather than adding unexamined work to it: a ` +
        `run nothing argued against is a different document, and it says so at the ` +
        `top of its report.`,
    };
  }
  if (it.blocker) {
    return {
      stop: "blocker",
      why: "The agent wrote a blocker: what is unproven, and which capability is " +
        "missing to prove it. That is a result.",
    };
  }
  if (it.progress.done) {
    return {
      stop: "objective",
      why: it.progress.optional
        ? `Primary and secondary objectives met. ${it.progress.primary.detail}; ` +
          `${it.progress.optional.detail}`
        : `Objective met. ${it.progress.primary.detail}`,
    };
  }

  // The board has nothing live. Not a failure and not a ceiling: it is the
  // statement that every idea on hand has been closed or parked, and continuing
  // means inventing one rather than testing one.
  const live = (st.hypotheses_live ?? []).filter(
    (h) => !(h in (st.frozen ?? {})) && !(h in (st.parked ?? {})),
  );
  const opened = Object.keys(st.hypotheses ?? {}).length;
  if (opened > 0 && live.length === 0) {
    const parked = Object.keys(st.parked ?? {});
    return {
      stop: "board-exhausted",
      why: `Every hypothesis is closed or parked${parked.length > 0
        ? ` (parked: ${parked.join(", ")})`
        : ""}. Each parked one names a capability that is missing, and those are ` +
        `the blocker. Continuing would mean inventing a hypothesis rather than ` +
        `testing one.`,
    };
  }

  // The memory contract, enforced. An outer loop over a run that does not write
  // its memory is a waste amplifier, and this is the check that refuses to be one.
  const stalled = st.journal_fp === it.lastJournalFp && st.experiments > it.lastExperiments;
  const limit = Number(cfg.memory_stall_limit ?? 2);
  if (stalled && Number(st.journal_stall ?? 0) >= limit * 20) {
    return {
      stop: "no-memory",
      why: `${st.journal_stall} experiments since the last journal entry, across ` +
        `iterations. A relaunch reads those files to continue; without them a ` +
        `restart is a first attempt, and sixty of those is what the generation ` +
        `before last actually did.`,
    };
  }

  if (it.restartsUsed >= Number(cfg.max_restarts ?? 6)) {
    return {
      stop: "restart-budget",
      why: `${it.restartsUsed} restarts used. Relaunching is not progress, and a ` +
        `restart that fixes nothing spends the budget twice.`,
    };
  }

  return {
    stop: null,
    why: `Objective not met (${it.progress.primary.outstanding.join("; ") || "no detail"}); ` +
      `${live.length} hypothesis(es) live.`,
  };
}

/** The ceiling is checked by the brakes, not here -- `pacing.ceiling` blocks
 * every target action at it. This is the loop's reading of the same fact, so the
 * loop stops instead of iterating against a wall of blocks. */
export function atCeiling(st: State, cfg: any): Decision | null {
  const exp = Number(st.experiments ?? 0);
  const ceil = Number(cfg?.budget?.ceiling ?? 0);
  if (!ceil || exp < ceil) return null;
  return {
    stop: "ceiling",
    why: `${exp}/${ceil} experiments. A ceiling is not a failure -- it is the end ` +
      `of this budget. Write the blocker: what is unproven, and what capability is ` +
      `missing.`,
  };
}
