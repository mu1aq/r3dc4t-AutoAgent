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
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { clockSource, load as loadConfig, loadEngagement } from "../src/config.ts";
import * as engagement from "../src/engagement.ts";
import * as loop from "../src/loop.ts";
import * as objective from "../src/objective.ts";
import * as mapmod from "../src/map.ts";
import * as q from "../src/queries.ts";
import { DIRS, channelHome, pathOf, useTmp } from "../src/rundir.ts";
import { load as loadState } from "../src/state.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const engPath = process.env.REDCAT_ENGAGEMENT ?? join(root, "engagement.toml");
const argvRaw = process.argv.slice(2);
const profile = process.env.REDCAT_PROFILE ?? "";

// ── --help ─────────────────────────────────────────────────────────────────
// Intercepted, because everything else is passed through to pi and pi would
// answer this one with ITS flags -- so `--check` and `--new-lab` would exist and
// be undiscoverable.
//
// pi's own help needs its own flag rather than `-- --help`: pi reads `--` as "end
// option parsing, the rest is a MESSAGE", so `-- --help` starts an interactive
// session whose first prompt is the string "--help". Found by writing that into
// this help text and then running it.
if (argvRaw[0] === "--help-pi") {
  process.exit(spawnSync("pi", ["--help"], { stdio: "inherit", env: process.env }).status ?? 1);
}
if (argvRaw[0] === "--help" || argvRaw[0] === "-h") {
  console.log(`redcat6 -- a red-team harness, as a pi extension

  ./bin/redcat [redcat flags] [-- pi flags...]

REDCAT'S OWN FLAGS, which do not reach pi:

  --check              validate engagement.toml and say what is wrong, by FIELD.
                       Touches no target and starts no model. Exits 1 when the
                       record would block every tool call, so it is usable in a
                       script.

  --new-lab <provider> <name> <address> [<name> <address> ...]
                       scaffold a LAB engagement record. Refuses unless
                       REDCAT_PROFILE=lab, refuses to overwrite, and writes a
                       \`client\` line that says what the file is -- generating an
                       authorization record is, in any other context, forging
                       one. For a client the record comes from the client.
                       The provider is named, never defaulted:
                         ./bin/redcat --new-lab htb Handler 10.129.1.5

  --loop               run the engagement unattended until the objective, the
                       ceiling, an exhausted board, an unreviewable run, or a
                       written blocker. Needs an [objective] block.

  --help, -h           this.

  --help-pi            pi's own help. It needs its own flag: pi reads \`--\` as
                       "the rest is a MESSAGE", so \`-- --help\` would start a
                       session whose first prompt is the string "--help".

EVERYTHING ELSE goes to pi unchanged, so \`--continue\`, \`--resume\`, \`--print\`
and the rest work.

ENVIRONMENT

  REDCAT_PROFILE=lab   the lab posture: no authorization record required, no
                       pace cap, and the one thing only a lab needs -- refusing
                       the published walkthrough. The DEFAULT is the real
                       engagement; a profile turns things OFF.
  REDCAT_RUNDIR        where the run writes. Default var/runs/<client>/.
  REDCAT_ENGAGEMENT    the record. Default ./engagement.toml.
  REDCAT_KB            the knowledge base. Default http://127.0.0.1:8777.

WHAT IT DOES BEFORE pi STARTS

  creates var/runs/<client>/ with its whole layout, points TMPDIR into it, links
  .pi back to this repository, and starts pi with its CWD INSIDE THE RUN -- which
  is what makes a relative write land in the run directory rather than here.`);
  process.exit(0);
}

// ── --new-lab, which GENERATES AN AUTHORIZATION RECORD ─────────────────────
// Only for a lab, only when there is no file to overwrite, and the record says
// what it is in the field an operator reads first. See src/engagement.ts.
if (argvRaw[0] === "--new-lab") {
  // The PROVIDER is named first and is not defaulted: src/engagement.ts does not
  // know which lab you are on, and a generic layer that knows one by name is the
  // platform leak the provider contract exists to prevent.
  const provider = argvRaw[1] ?? "";
  const rest = argvRaw.slice(2);
  const targets: engagement.LabTarget[] = [];
  for (let i = 0; i < rest.length; i += 2) {
    if (!rest[i + 1]) {
      console.error(
        "usage: bin/redcat --new-lab <provider> <name> <address> [<name> <address> ...]\n" +
        "       e.g. bin/redcat --new-lab htb Handler 10.129.1.5",
      );
      process.exit(2);
    }
    targets.push({ name: rest[i], address: rest[i + 1] });
  }
  try {
    const body = engagement.scaffoldLab(targets, {
      profile,
      provider,
      exists: existsSync(engPath),
    });
    writeFileSync(engPath, body);
    console.error(
      `wrote ${engPath}\n\n` +
      `It declares client = "${engagement.LAB_CLIENT}". That line is the whole\n` +
      `defence against this file being used as a client record, so do not edit it\n` +
      `into something that reads like one.\n\n` +
      `Check it:  REDCAT_PROFILE=lab ./bin/redcat --check`,
    );
    process.exit(0);
  } catch (e) {
    console.error(`${(e as Error).message}`);
    process.exit(2);
  }
}

const eng = loadEngagement(engPath);

// ── --check, which touches nothing ─────────────────────────────────────────
if (argvRaw[0] === "--check") {
  const cfg0 = loadConfig(root, profile);
  try {
    cfg0.__clock = clockSource((c, a) => execFileSync(c, a, {
      encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"],
    }));
  } catch {
    /* no timedatectl and no chronyc is not a wrong clock */
  }
  const problems = engagement.check(eng, cfg0, root);
  console.log(engagement.render(problems, engPath));
  // Non-zero when the run would not act, so this is usable in a script.
  process.exit(engagement.blocking(problems) ? 1 : 0);
}

if (!eng) {
  console.error(
    `no engagement record at ${engPath}\n` +
      `cp engagement.example.toml engagement.toml and fill it in: without client, ` +
      `window.start, window.end and authorized_by every tool call is blocked, which ` +
      `is the case the gate exists for.`,
  );
  process.exit(2);
}

const cfg = loadConfig(root, profile);
const dir = process.env.REDCAT_RUNDIR ??
  pathOf(root, eng.client || eng.target?.name || "unnamed");
for (const d of DIRS) mkdirSync(join(dir, d), { recursive: true });
useTmp(dir);

// pi's project resources, reachable from the run directory without moving them.
const link = join(dir, ".pi");
if (!existsSync(link)) symlinkSync(relative(dir, join(root, ".pi")), link, "dir");

const unattended = argvRaw.includes("--loop");
const passthrough = argvRaw.filter((a) => a !== "--loop");

// A record that BLOCKS is worth saying before pi starts rather than one tool call
// at a time. Not a refusal: the gate is the enforcement and this is the warning.
{
  const problems = engagement.check(eng, cfg, root);
  if (engagement.blocking(problems)) {
    console.error(
      engagement.render(problems.filter((p) => p.severity === "blocks"), engPath) +
      "\n\nStarting anyway -- the gate is the enforcement, not this. " +
      "`--check` shows everything.",
    );
  }
}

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
