/** Retention: the run directory is the unit, and nothing a finding references is
 * removed.
 *
 * Two failures this is shaped by.
 *
 *   THE GENERATION BEFORE LAST KEPT EVERY BYTE FOREVER: 2.5 GB of runs, one run
 *   at 1.1 GB, and ten timestamped copies of it. Keeping everything is not
 *   caution; it is a client's data on a disk nobody is thinking about.
 *
 *   AND THE OBVIOUS FIX IS WORSE. A prune that removes the oldest files takes the
 *   evidence a finding cites, and a finding whose evidence is gone is a claim
 *   nobody can check -- which is the one thing this project says a finding is not.
 *
 * So the protected set is computed from the findings FIRST, and everything else is
 * what may go. Deleting a client's engagement data is irreversible, so `plan()`
 * decides and returns, and `apply()` is a separate call the operator makes.
 */
import { readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

export interface Plan {
  /** paths, relative to the run directory, that a finding references */
  protectedPaths: string[];
  /** what may be removed, with why */
  removable: Array<{ path: string; bytes: number; why: string }>;
  /** what stays, and why it stays */
  kept: Array<{ path: string; why: string }>;
  bytesRemovable: number;
  bytesTotal: number;
}

export interface Policy {
  /** days after which a file with no finding referencing it may go */
  keepDays?: number;
  /** directories whose contents are the engagement's MEMORY and never pruned by
   * age: the journal, the world model, the board, the map, the report. */
  never?: string[];
}

const DEFAULT_NEVER = [
  "journal.md", "worldmodel.md", "hypotheses.md", "report.md",
  "recon", "findings", "logs",
];

function walk(root: string, dir = root, out: string[] = []): string[] {
  let entries: ReturnType<typeof readdirSync>;
  try {
    entries = readdirSync(dir, { withFileTypes: true } as any) as any;
  } catch {
    return out;
  }
  for (const e of entries as any[]) {
    const p = join(dir, e.name);
    if (e.isSymbolicLink?.()) continue; // never follow a link out of the run
    if (e.isDirectory()) walk(root, p, out);
    else out.push(relative(root, p));
  }
  return out;
}

/** Every path a finding references.
 *
 * A finding's `evidence` is a list of tool call ids, and the proxy writes one
 * file per captured exchange named by id -- so an evidence id resolves to a path
 * without the finding having to know where the proxy puts things. Anything a
 * finding names directly is protected too.
 */
export function referenced(rundir: string): string[] {
  const out = new Set<string>();
  let files: string[] = [];
  try {
    files = readdirSync(join(rundir, "findings")).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  for (const f of files) {
    out.add(join("findings", f));
    let body: any;
    try {
      body = JSON.parse(readFileSync(join(rundir, "findings", f), "utf8"));
    } catch {
      continue;
    }
    for (const id of (body.evidence ?? []) as string[]) {
      // The captured exchange for that id, if the proxy wrote one.
      out.add(join("findings", "exchanges", `${id}.txt`));
      // ...and anything else named by the id, wherever it was put.
      for (const p of walk(rundir)) if (p.includes(id)) out.add(p);
    }
    // A path written into the finding itself.
    for (const v of Object.values(body)) {
      if (typeof v === "string" && /^[\w.-]+\//.test(v)) out.add(v);
    }
  }
  return [...out];
}

/** What a prune WOULD do. Decides and returns; it removes nothing. */
export function plan(rundir: string, p: Policy = {}): Plan {
  const keepDays = Number(p.keepDays ?? 90);
  const never = p.never ?? DEFAULT_NEVER;
  const cutoff = Date.now() - keepDays * 86_400_000;
  const protectedPaths = referenced(rundir);
  const removable: Plan["removable"] = [];
  const kept: Plan["kept"] = [];
  let bytesTotal = 0;

  for (const rel of walk(rundir)) {
    let bytes = 0;
    let mtime = Date.now();
    try {
      const st = statSync(join(rundir, rel));
      bytes = st.size;
      mtime = st.mtimeMs;
    } catch {
      continue;
    }
    bytesTotal += bytes;

    if (protectedPaths.includes(rel)) {
      kept.push({ path: rel, why: "a finding references it — a finding whose evidence is gone is a claim nobody can check" });
      continue;
    }
    const top = rel.split(sep)[0];
    if (never.includes(top) || never.includes(rel)) {
      kept.push({ path: rel, why: `${top} is the engagement's memory and is never pruned by age` });
      continue;
    }
    if (mtime >= cutoff) {
      kept.push({ path: rel, why: `newer than ${keepDays} days` });
      continue;
    }
    removable.push({
      path: rel, bytes,
      why: `older than ${keepDays} days, no finding references it, and it is not memory`,
    });
  }
  return {
    protectedPaths, removable, kept,
    bytesRemovable: removable.reduce((a, b) => a + b.bytes, 0),
    bytesTotal,
  };
}

/** Carry out a plan. SEPARATE from deciding on purpose: deleting a client's
 * engagement data is irreversible, so the decision and the deletion are two
 * calls and an operator makes the second. */
export function apply(rundir: string, pl: Plan): { removed: number; bytes: number } {
  let removed = 0;
  let bytes = 0;
  for (const r of pl.removable) {
    // Belt and braces: never delete something the plan also protects. A plan
    // built from a stale finding set and applied later is the way this goes
    // wrong, and the check costs nothing.
    if (pl.protectedPaths.includes(r.path)) continue;
    try {
      rmSync(join(rundir, r.path));
      removed += 1;
      bytes += r.bytes;
    } catch {
      /* already gone */
    }
  }
  return { removed, bytes };
}

/** The whole engagement, as one path. An operator tars this to hand over and
 * deletes it to end the engagement, and nothing is left behind -- which is the
 * contractual property the run directory exists for. */
export function handover(rundir: string): string {
  return [
    `tar czf engagement.tar.gz -C ${JSON.stringify(rundir)} .`,
    "",
    `Per-client deletion is \`rm -rf ${rundir}\`. Everything this engagement`,
    "wrote is inside it: the board, the map, the findings, the captured exchanges,",
    "the loot and the credentials. Nothing else on the machine was written.",
    "",
    "What that does NOT delete: the model transcript, which is in sessions/ inside",
    "this directory and IS deleted — and anything quoted into a conversation that",
    "left this machine, which is not.",
  ].join("\n");
}

/** What the report says about what we left behind. */
export function forReport(rundir: string, pl: Plan): string[] {
  return [
    `Everything this engagement wrote is under \`${rundir}\`: ` +
    `${(pl.bytesTotal / 1048576).toFixed(1)} MB in ${pl.kept.length + pl.removable.length} ` +
    `files, including ${pl.protectedPaths.length} that findings reference.`,
    "",
    "Deleting that one path ends the engagement's data, and nothing outside it was " +
    "written — which is enforced rather than claimed: `decide()` blocks a write " +
    "whose resolved path leaves the directory, and a test asserts no file outside " +
    "it changed during a step.",
    "",
    "**What we left on your machines.** Any listener, shell or scheduled item this " +
    "engagement created is in the journal with the command that created it. " +
    "Nothing persistent was installed; a reverse shell ends when its process does.",
  ];
}
