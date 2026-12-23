/** Surface labels + outcome class, decided ONCE at write time.
 *
 * redcat4 re-derived "did this attempt reach a verdict?" with a different regex
 * in four places, so the rule "conclusiveness, not effort, governs a freeze" was
 * unenforceable: nothing agreed on what conclusive meant. Here the tool_result
 * handler classifies once and stores a field; every consumer reads it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { applies, type Dialect } from "./dialect.ts";
import { extractTargets } from "./scope.ts";
import { HARNESS_TOOLS, isResearch, LOCAL_TOOLS } from "./verdicts.ts";

export const CLASSES = [
  "conclusive_success",
  "conclusive_failure",
  "inconclusive",
  "noise",
] as const;
export type Class = (typeof CLASSES)[number];

// The second axis. A class answers two questions at once and they are not the
// same question: did the TARGET answer (reached), and was that answer yes
// (verdict). Collapsing them is how a run that solved nothing reported 282 wins
// -- every one of them `ran-clean`, which means only that a command exited 0.
const REACHED: Record<string, boolean> = {
  conclusive_success: true,
  conclusive_failure: true,
  inconclusive: false,
  noise: false,
};

/** Did the mechanism under test actually answer? Refutation requires this to be
 * true with a negative verdict; effort with this false is effort, not evidence. */
export function reached(cls: string): boolean {
  return REACHED[cls] ?? false;
}

export const TACTICS = ["observe", "attack", "post"] as const;
export type Tactic = (typeof TACTICS)[number];

interface Rules {
  labels: Set<string>;
  match: Array<[RegExp, string]>;
  classify: Array<[RegExp, Class, string, string[] | undefined]>;
  tactic: Record<string, Tactic>;
}

const cache = new Map<string, Rules>();

function rules(root: string): Rules {
  const hit = cache.get(root);
  if (hit) return hit;
  const d: any = parseToml(readFileSync(join(root, "config/surfaces.toml"), "utf8"));
  const labels = new Set<string>(d.labels);
  const match: Array<[RegExp, string]> = Object.entries(d.match as Record<string, string>)
    .filter(([, lab]) => labels.has(lab))
    .map(([pat, lab]) => [new RegExp(pat, "i"), lab]);
  const classify: Array<[RegExp, Class, string, string[] | undefined]> =
    (d.classify as any[]).map((c) => [
      new RegExp(c.re, "im"),
      c.class as Class,
      c.reason as string,
      // Which dialects the rule applies to. Untagged means universal, and a
      // rule claiming to be universal had better be -- `permission denied` was
      // untagged once and read one denied line inside a `find /` dump as the
      // mechanism refusing us.
      Array.isArray(c.dialects) ? (c.dialects as string[]) : undefined,
    ]);
  const tactic: Record<string, Tactic> = {};
  for (const [lab, t] of Object.entries((d.tactic ?? {}) as Record<string, string>)) {
    // A tactic for a label that is not on the whitelist is a typo, and a silent
    // one: the gate would simply never fire for it.
    if (labels.has(lab) && (TACTICS as readonly string[]).includes(t)) {
      tactic[lab] = t as Tactic;
    }
  }
  const r = { labels, match, classify, tactic };
  cache.set(root, r);
  return r;
}

/** Multi-label, closed whitelist. Unmatched -> ['other'] (honest) or ['research']. */
export function surfaces(command: string, root: string, tool = ""): string[] {
  const { match } = rules(root);
  if (isResearch(tool)) return ["research"];
  const t0 = tool.toLowerCase();
  // The harness's own bookkeeping reaches nothing and is not a surface. It landed
  // in `other`, which is SUBTRACTED before complexity is scored -- so recording
  // the board shrank the budget for working the target.
  if (HARNESS_TOOLS.has(t0)) return ["local"];
  if (!command) {
    if (LOCAL_TOOLS.has(t0)) return ["local"];
    return ["other"];
  }
  const out: string[] = [];
  for (const [rx, lab] of match) {
    if (rx.test(command) && !out.includes(lab)) out.push(lab);
  }
  return out.length > 0 ? out : ["other"];
}

/** Is this action an attack, post-exploitation, or an observation?
 *
 * The field the inventory gate reads. An action whose labels name no tactic is an
 * OBSERVATION: the gate brakes only what it can positively recognise as an
 * attack, which is the fail-open reading and the only safe one for a rule that
 * can be wrong about whether enumeration is finished.
 */
export function tactic(labels: string[], root: string): Tactic {
  const t = rules(root).tactic;
  const got = labels.map((l) => t[l]).filter(Boolean);
  if (got.includes("attack")) return "attack";
  if (got.includes("post")) return "post";
  return "observe";
}

/** host:port / host / '' -- the second half of a surface key (surface@target). */
export function targetKey(command: string): string {
  const t = extractTargets(command);
  return t.length > 0 ? t[0] : "";
}

/** -> [class, reason]. First matching rule wins; order is defined in surfaces.toml. */
export function outcome(
  result: string,
  exitCode: number | null,
  root: string,
  tool = "",
  dialect: Dialect = "unknown",
): [Class, string] {
  const { classify } = rules(root);
  const text = result ?? "";
  const t = tool.toLowerCase();
  // Bookkeeping is not an experiment. Measured live: `answer_critic` was
  // classified `inconclusive / ran-clean` and counted against the ceiling, which
  // is the same defect `isResearch` fixed for a knowledge-base lookup --
  // spending a budget measured in attempts against the target on something that
  // never touched it, and inflating the inconclusive ratio while doing it.
  if (LOCAL_TOOLS.has(t) || HARNESS_TOOLS.has(t)) return ["noise", "local-io"];
  // A lookup is not an attempt against the target, however it turned out. It is
  // classified before the rules run, because a HackTricks page about
  // STATUS_ACCESS_DENIED would otherwise match the refusal rule and be recorded
  // as the mechanism refusing us.
  if (isResearch(tool)) return ["noise", "research"];
  // Emptiness is a code test, never a regex: `^\s*$` under re.M matches any blank
  // line and read a perfectly good multi-line scan as "empty".
  if (!text.trim()) return ["inconclusive", "empty"];
  const head = text.slice(0, 20000);
  for (const [rx, c, reason, dialects] of classify) {
    // Breadth when the dialect is unknown, precision when it is known. A rule
    // that fires in the wrong dialect produces a wrong NUMBER, which is worse
    // than no number.
    if (!applies(dialects, dialect)) continue;
    if (rx.test(head)) return [c, reason];
  }
  if (exitCode !== 0 && exitCode !== null && exitCode !== undefined) {
    // A non-zero exit is the TOOL failing, not the target answering. Only a rule
    // above can say the mechanism spoke.
    return ["inconclusive", `exit=${exitCode}`];
  }
  // Exit 0 with output and no rule match means the command ran. It does NOT mean
  // the target demonstrated anything: on a target whose evidence no rule
  // recognises, this fallback classified a 200-OK page, an sqlmap dump and
  // `sudo -l` all as conclusive_success, so inconclusive_ratio went to ~0 and
  // every tier-1 metric passed trivially. Unrecognised evidence is unmeasured
  // evidence, and saying so is the whole point.
  return ["inconclusive", "ran-clean"];
}
