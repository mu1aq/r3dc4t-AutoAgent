/** ONE coordination object, one writer.
 *
 * redcat4 coordinated nine brakes through fourteen dotfiles (.stop, .debate_turn,
 * .auditor_nudge, .cmd_results, .burst, ...) cleared by a hand-written rm list in
 * the launcher. Every line of that list documented a production bug -- a stale
 * .stop silently killed every watcher at t=0 on resume. One file, one reset, one
 * place to look.
 *
 * redcat5 locked this file with fcntl because watchers in other processes wrote
 * it. The brakes run inside the agent process now, so the lock is gone with the
 * processes that needed it: the object is held in memory and flushed through a
 * temp file and a rename, which is atomic for a reader. If a second writer ever
 * appears, the lock has to come back -- say so here rather than discovering it.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface PerHypothesis {
  spent: number;
  inconclusive: number;
}

/** Current position -> objective, with the hops between.
 *
 * An OBJECT, not prose. "Did the gap shrink" is the most important question in
 * the loop and nothing measured it: the prompt asked the agent to judge it, which
 * is exactly the shape of the agent counting its own spend -- and that number
 * drifted 24x from the enforced one. `movement` counts hops the HARNESS verified,
 * and `at_success` is the success count it had seen when the last one was
 * recorded, which is what stops a hop being claimed for a command that exited 0.
 */
export interface Gap {
  position: string;
  objective: string;
  hops: string[];
  movement: number;
  at: number;
  at_experiment: number;
  at_success: number;
  log: string[];
}

export interface State {
  schema: number;
  experiments: number;
  halted: boolean;
  guard_live: string;
  per_hypothesis: Record<string, PerHypothesis>;
  /** The board. Owned by the harness and written only through a transition;
   * hypotheses.md is its projection. It used to be the other way round, and the
   * model's own spend figure drifted 24x from the enforced one. */
  hypotheses: Record<string, { state?: string; claim?: string }>;
  hypotheses_live: string[];
  current_hypothesis: string;
  surfaces: Record<string, unknown>;
  gap: Gap;
  /** Inventory rows per asset, mirrored by COUNT so the gate reads memory rather
   * than the filesystem. `explored` counts only rows that say what is still
   * UNEXPLORED, which is the question the gate asks. */
  inventory: Record<string, { rows: number; explored: number }>;
  /** Saturation: which surface labels and target keys have been seen, and whether
   * the last N experiments produced anything new. Not transient -- it is the
   * record of what enumeration has covered, which a relaunch must not forget. */
  facts: { seen: Record<string, number>; window: number[] };
  /** `surface|tactic|reached` -> count: the report axis. Bounded by the label
   * whitelist x 3 x 2, so it does not grow with the run. */
  axis: Record<string, number>;
  /** Billed cloud queries, in relative units. Money is the one cost the burst
   * counter cannot see: it measures requests, and a log scan is billed per byte. */
  cloud_spend?: number;
  /** what this host's clock was, and what it claimed about its own
   * synchronisation. The window is enforced against it, and a wrong clock either
   * blocks a legitimate run or authorises an illegitimate one -- both of which
   * look like a correct run from inside. */
  clock?: { now: string; timezone: string; synchronised: string; how: string };
  /** categories of personal data this engagement retrieved, never the data */
  data_touched?: Array<{ asset?: string; categories: string[]; evidence: string }>;
  /** tools this machine does NOT have, and what each absence costs. Generated at
   * run start: a tool that is LISTED and missing is a promise the run breaks at
   * the moment it matters, which is worse than one that is unlisted. */
  absent_tools?: Array<{ name: string; without: string }>;
  progress: { last_fp: string; last_experiment: number };
  repeat: Record<string, { count?: number; same_result?: number; blob?: string }>;
  /** Rate and burst, PER ASSET. It was one global bucket with a single `target`
   * field, which is wrong in both directions on a network: it throttled a
   * ten-host sweep as if it were one host, and it missed ten times the load on
   * one host arriving from ten workers. */
  burst: Record<string, { window_start?: number; count?: number }>;
  critic: {
    tick: number;
    last_verdict: string;
    consecutive_stuck: number;
    surrenders: number;
    /** when the timer last fired. The TIMER is what makes the critic fire at
     * all: a signal-based trigger only fires for a signal somebody modelled, and
     * one hypothesis took 146 calls while every counter looked healthy. */
    last_tick_ms?: number;
    /** consecutive failed model calls. Three is a RESULT: redcat5's critic died
     * on a 401 and the run continued unreviewed for ~45 minutes. */
    failures?: number;
    last_error?: string;
  };
  /** what is unproven and which capability is missing. A RESULT, and the outer
   * loop's stop condition: it ends the engagement rather than relaunching into
   * the same wall. */
  blocker?: string;
  /** ranges entered by DERIVATION rather than by the allow list. Pivoting is
   * ordinary work and the control is DISCLOSURE: the report names these. */
  derived_scope?: Array<{ range: string; from: string; why: string }>;
  /** set when the critic could not be reached. It goes at the TOP of the report,
   * because a run nothing argued against is a different document. */
  unreviewed?: string;
  debate: { open: boolean; turn: string; owner: string; round: number; signal: string; message?: string };
  parked: Record<string, unknown>;
  frozen: Record<string, { reason?: string }>;
  complexity: { band?: string };
  journal_fp: string;
  journal_stall: number;
  conclusive: { success: number; failure: number; inconclusive: number };
}

function fresh(): State {
  return {
    schema: 1,
    experiments: 0,
    halted: false,
    guard_live: "off",
    per_hypothesis: {},
    hypotheses: {},
    hypotheses_live: [],
    current_hypothesis: "",
    surfaces: {},
    gap: {
      position: "", objective: "", hops: [], movement: 0,
      at: 0, at_experiment: 0, at_success: 0, log: [],
    },
    inventory: {},
    facts: { seen: {}, window: [] },
    axis: {},
    progress: { last_fp: "", last_experiment: 0 },
    repeat: {},
    burst: {},
    critic: { tick: 0, last_verdict: "", consecutive_stuck: 0, surrenders: 0, failures: 0 },
    debate: { open: false, turn: "", owner: "", round: 0, signal: "" },
    parked: {},
    frozen: {},
    complexity: {},
    journal_fp: "",
    journal_stall: 0,
    conclusive: { success: 0, failure: 0, inconclusive: 0 },
  };
}

// Keys that must NOT survive a relaunch: transient coordination, not memory.
const TRANSIENT = ["halted", "debate", "repeat", "burst"] as const;

export function pathFor(rundir: string): string {
  return join(rundir, "logs/state.json");
}

/** Defaults are rebuilt per call, never shared. A shallow copy of a module
 * constant let the first write poison it and every later reset. */
export function load(rundir: string): State {
  const p = pathFor(rundir);
  const base = fresh();
  let stored: Partial<State> = {};
  try {
    const raw = readFileSync(p, "utf8").trim();
    if (raw) stored = JSON.parse(raw);
  } catch {
    stored = {};
  }
  return { ...base, ...stored } as State;
}

/** Keys sorted at every depth, so two states diff as text.
 *
 * NOT stringify's replacer ARRAY, which is a key FILTER at every depth: passing
 * the top-level key names there wrote `"conclusive": {}` and `"critic": {}` to
 * disk, because a nested key is not in that list. Found by reading the first
 * state file this harness wrote.
 */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, stable(v)]),
    );
  }
  return value;
}

export function save(rundir: string, st: State): void {
  const p = pathFor(rundir);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify(stable(st), null, 1));
  renameSync(tmp, p);
}

/** Called once per launch, before anything reads the state. Replaces the rm list. */
export function resetTransient(rundir: string): State {
  const st = load(rundir);
  const base = fresh();
  for (const k of TRANSIENT) (st as any)[k] = (base as any)[k];
  save(rundir, st);
  return st;
}

export { fresh };
