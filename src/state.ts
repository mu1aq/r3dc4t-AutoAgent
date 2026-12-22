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
  progress: { last_fp: string; last_experiment: number };
  repeat: Record<string, { count?: number; same_result?: number; blob?: string }>;
  burst: { window_start?: number; count?: number; target?: string };
  critic: { tick: number; last_verdict: string; consecutive_stuck: number; surrenders: number };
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
    progress: { last_fp: "", last_experiment: 0 },
    repeat: {},
    burst: {},
    critic: { tick: 0, last_verdict: "", consecutive_stuck: 0, surrenders: 0 },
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
