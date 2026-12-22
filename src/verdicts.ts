/** The three verdicts, the tools a brake may never block, and the banner.
 *
 * A leaf module so the two brakes -- authority (decide.ts, fails CLOSED) and
 * pacing (pacing.ts, fails OPEN) -- can share a vocabulary without importing
 * each other.
 */
import { createHash } from "node:crypto";

export const ALLOW = "allow";
export const WARN = "warn";
export const BLOCK = "block";
export type Verdict = typeof ALLOW | typeof WARN | typeof BLOCK;

/** pi's built-in tools, by what they can reach.
 *
 * redcat5 named the opposite set -- TARGET_TOOLS = {Bash, BashOutput, WebFetch,
 * KillShell} -- so a tool whose name was not in it skipped the scope, exfil and
 * destructive checks entirely. mcp/servers.json shipped empty, which is the only
 * reason that never fired: it is the first file a web engagement populates, and
 * at that moment the one brake governed none of that traffic. The test is
 * inverted here. A tool is local because it is NAMED local; anything else --
 * every MCP tool, every extension tool added later -- reaches the network as far
 * as this harness is concerned, and is checked.
 */
export const LOCAL_TOOLS = new Set(["read", "write", "edit", "grep", "find", "ls"]);

export function reachesNetwork(tool: string): boolean {
  return !LOCAL_TOOLS.has(tool.toLowerCase());
}

/** Tools that reach something that is NOT the target: the knowledge base, a web
 * fetch, a search. They stay scope-checked, because a tool that opens a socket
 * is checked whatever it claims to be -- but they are not EXPERIMENTS, and
 * counting them as experiments spends a budget measured in attempts against the
 * target on lookups that never touched it. Observed the first time a kb_binary
 * call incremented `experiments`.
 *
 * Matched by prefix, because the set grows: an MCP research server added next
 * week should not have to be named here to be counted correctly. */
const RESEARCH_PREFIXES = ["kb_", "web", "search", "research", "mcp__kb"];

export function isResearch(tool: string): boolean {
  const t = tool.toLowerCase();
  return RESEARCH_PREFIXES.some((p) => t.startsWith(p));
}

/** Tools that can only read, think or write MEMORY. No brake may block these:
 * every block in this system is cleared by doing the thing it asks for, and
 * every one of those things is a read or a file write. Blocking them turns a
 * nudge into a trap. */
export const DEBATE_SAFE = new Set(["read", "grep", "find", "ls", "write", "edit"]);

// The board moved from a file the model edits to a COMMAND it runs, and the
// exemption did not follow: the hard stop blocked the board transition, which is
// the one action that clears it. Observed as a live deadlock the first time the
// stop fired. Every brake that tells the agent to close a hypothesis must let it
// close one.
const BOARD = /(^|[;&|]|\s)redcat\s+hypothesis\b/;
// A memory write done through the shell. The tool-name exemption covers write and
// edit, but the agent's habitual idiom is a heredoc, and MEMORY STALL blocked
// `cat >> journal.md` -- the exact action its own message demands. Twice, on two
// different runs. A brake that refuses the thing it is asking for is a trap, and
// the fix has to be on the ACTION, not on which tool performed it.
const MEMORY = /(>>?|tee\s+(-a\s+)?)\s*\S*\b(journal|worldmodel|hypotheses|recall)\.md\b/;

/** Is this the action a brake is ASKING for? Those are never blocked. */
export function clearsABrake(tool: string, cmd: string): boolean {
  if (DEBATE_SAFE.has(tool.toLowerCase())) return true;
  if (!cmd) return false;
  return BOARD.test(cmd) || MEMORY.test(cmd);
}

export function msg(...lines: string[]): string {
  const bar = "\u2500".repeat(72);
  return [bar, ...lines, bar].join("\n");
}

/** The operator's floor, or the critic's live level, whichever is stricter. */
export function effectiveGuard(cfg: any, st: any): string {
  const rank: Record<string, number> = { off: 0, warn: 1, block: 2 };
  const floor = cfg?.guard?.mode ?? "off";
  const live = String(st?.guard_live ?? "off");
  return (rank[floor] ?? 0) >= (rank[live] ?? 0) ? floor : live;
}

/** Literal-repeat shape. Semantic sameness is the critic's job, not a regex's. */
export function fingerprint(tool: string, cmd: string): string {
  let body = (cmd ?? "").replace(/\s+/g, " ").trim();
  body = body.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "IP");
  body = body.replace(/[0-9a-f]{8,}/gi, "HEX").slice(0, 200);
  return createHash("sha256").update(`${tool}|${body}`).digest("hex").slice(0, 16);
}
