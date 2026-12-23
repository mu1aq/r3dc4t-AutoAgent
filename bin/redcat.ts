#!/usr/bin/env -S node --experimental-strip-types
/** Launch pi inside the run directory, and keep launching it until the objective.
 *
 * Two jobs, and the second is Phase 9.
 *
 * THE CWD. The agent's working directory has to be the run directory, or every
 * relative path it writes lands somewhere else -- including journal.md, which is
 * the one action the memory brake asks for, and blocking that has deadlocked a
 * run twice. pi reads `.pi/SYSTEM.md` from its cwd EXACTLY
 * (resource-loader.js:968, no walk up), so the run directory gets a RELATIVE
 * symlink back to the repository's `.pi`. Relative because an absolute path baked
 * into generated state is how the generation before last lost its hook silently
 * when the home directory changed. The link also keeps `.pi/agent` -- the model
 * pin, the packages and auth.json -- in the repository, and `decide()` resolves
 * symlinks before the containment check, so a write through that link is blocked
 * like any other write outside the run.
 *
 * THE OUTER LOOP. A pi session is a turn loop; an ENGAGEMENT is longer than any
 * session. A context window ends mid-engagement, a model call fails, a tunnel
 * drops, and the run carries on from disk. So the loop condition is the
 * OBJECTIVE, never a turn count -- and every iteration begins by telling the
 * agent to ORIENT, because an outer loop over a run that does not write its
 * memory is a waste amplifier rather than a multiplier.
 *
 * A restart is not free and is never silent: each one is counted, its reason is
 * printed, and the budget for them is in config/defaults.toml.
 *
 * Interactive by default. `--loop` runs the engagement unattended; everything
 * after `--` goes to pi.
 */
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load as loadConfig, loadEngagement } from "../src/config.ts";
import * as loop from "../src/loop.ts";
import * as objective from "../src/objective.ts";
import * as mapmod from "../src/map.ts";
import * as q from "../src/queries.ts";
import { DIRS, channelHome, pathOf, useTmp } from "../src/rundir.ts";
import { load as loadState } from "../src/state.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const engPath = process.env.REDCAT_ENGAGEMENT ?? join(root, "engagement.toml");
const eng = loadEngagement(engPath);
if (!eng) {
  console.error(
    `no engagement record at ${engPath}\n` +
      `cp engagement.example.toml engagement.toml and fill it in: without client, ` +
      `window.start, window.end and authorized_by every tool call is blocked, which ` +
      `is the case the gate exists for.`,
  );
  process.exit(2);
}

const cfg = loadConfig(root, process.env.REDCAT_PROFILE ?? "");
const dir = process.env.REDCAT_RUNDIR ??
  pathOf(root, eng.client || eng.target?.name || "unnamed");
for (const d of DIRS) mkdirSync(join(dir, d), { recursive: true });
useTmp(dir);

// pi's project resources, reachable from the run directory without moving them.
const link = join(dir, ".pi");
if (!existsSync(link)) symlinkSync(relative(dir, join(root, ".pi")), link, "dir");

const argv = process.argv.slice(2);
const unattended = argv.includes("--loop");
const passthrough = argv.filter((a) => a !== "--loop");

const baseArgs = [
  "--agent-dir", ".pi/agent",
  "--session-dir", "sessions",
  "--approve",
  "--extension", join(relative(dir, root), "ext/redcat.ts"),
  "--extension", join(relative(dir, root), "ext/kb.ts"),
  "--model", "redcat/pinned",
];

const env = {
  ...process.env,
  REDCAT_ROOT: root,
  REDCAT_RUNDIR: dir,
  REDCAT_ENGAGEMENT: engPath,
  // penelope's socket and session logs: run data, not the operator's home.
  // Do NOT sudo it -- penelope.py:5666 reads SUDO_USER before HOME.
  REDCAT_CHANNEL_HOME: channelHome(dir),
};

function runPi(extra: string[]): number {
  const r = spawnSync("pi", [...baseArgs, ...extra], { cwd: dir, stdio: "inherit", env });
  return r.status ?? 1;
}

if (!unattended) {
  process.exit(runPi(passthrough));
}

// ── the outer loop ─────────────────────────────────────────────────────────

/** Every iteration begins with ORIENT. The generation before last restarted
 * sixty times and remembered nothing each time, which is sixty first attempts. */
const ORIENT = [
  "ORIENT. Read journal.md, worldmodel.md, hypotheses.md, recon/inventory.md and",
  "recon/map.md before anything else. You may be resuming: CONTINUE, never",
  "restart. State in one line where you stand and where the objective is, then",
  "work. Call `objective` when you believe you are done, and `blocker` when you",
  "are not and cannot be with what you have.",
].join(" ");

const o = objective.fromEngagement(eng);
if (!o) {
  console.error(
    "--loop needs an objective: add an [objective] block to the engagement file.\n" +
    "Without one nothing can say whether the engagement is done, and the loop\n" +
    "would run to the ceiling and call that a result.",
  );
  process.exit(2);
}

let restarts = 0;
let consecutiveFailures = 0;
let lastExperiments = -1;
let lastJournalFp = "";

for (let iteration = 1; ; iteration++) {
  const status = runPi([...passthrough, "-p", ORIENT]);
  const st = loadState(dir);
  const map = mapmod.load(dir);

  // What ended the session. `pi -p` exits 0 on a completed turn; anything else is
  // read as a crash, because the loop must not treat a dead session as a done one.
  const end: loop.SessionEnd = status === 0 ? "turn-complete" : "crashed";
  consecutiveFailures = end === "turn-complete" ? 0 : consecutiveFailures + 1;
  const reaction = loop.react(end, consecutiveFailures);
  if (reaction.costsRestart) restarts += 1;

  // The evidence the objective is judged on, assembled here rather than imported
  // from the extension: the extension needs a live pi, and this process has none.
  const entries = q.readRun(dir);
  const reachedBy: Record<string, string[]> = {};
  for (const r of q.results(entries)) {
    if (!r.reached || !r.asset) continue;
    const list = (reachedBy[r.asset] ??= []);
    for (const s of (r.surfaces ?? []) as string[]) if (!list.includes(s)) list.push(s);
  }
  const progress = objective.progress(o, {
    state: st,
    map,
    flags: q.custom(entries, "redcat_flag").map((f: any) => ({
      name: f.name, evidence: String(f.evidence ?? ""),
    })),
    findings: q.custom(entries, "redcat_finding").map((f: any) => ({
      id: f.id, evidence: f.evidence ?? [], asset: f.asset, surface: f.surface,
    })),
    reachedBy,
  });

  const ceiling = loop.atCeiling(st, cfg);
  const decision = ceiling ?? loop.next({
    state: st,
    progress,
    lastExperiments,
    lastJournalFp,
    restartsUsed: restarts,
    blocker: st.blocker,
  }, cfg.loop ?? {});

  console.error(
    `\n[loop] iteration ${iteration}: ${st.experiments} experiments, ` +
    `${restarts} restart(s), session ended "${end}" — ${reaction.why}\n` +
    `[loop] ${decision.stop ?? "continue"}: ${decision.why}`,
  );

  if (decision.stop) {
    // Every stop is a result and every result gets the report. A run that stops
    // without one has spent its budget and delivered nothing.
    runPi([...passthrough, "-p",
      `The engagement is ending: ${decision.stop}. ${decision.why} ` +
      `Call \`report\` now, with a blocker if the objective is not met.`]);
    process.exit(decision.stop === "objective" ? 0 : 1);
  }

  lastExperiments = st.experiments;
  lastJournalFp = st.journal_fp;
  if (reaction.backoffS > 0) {
    console.error(`[loop] waiting ${reaction.backoffS}s`);
    await new Promise((r) => setTimeout(r, reaction.backoffS * 1000));
  }
}
