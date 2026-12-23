/** One directory per run, and every byte that run writes lives inside it.
 *
 * redcat5 had the SHAPE -- `var/engagements/<engagement>/targets/<target>/` with
 * logs/, blobs/ and findings/ under it -- and never enforced it. Tools wrote
 * wherever they liked, TMPDIR was the system one, and the only write rule was
 * "the agent may not edit its own controls". It was also per TARGET, which is the
 * single-host assumption in directory form: a board and a budget per machine.
 *
 * Here the directory is ENGAGEMENT-scoped, because one board, one budget and one
 * map serve the whole network -- the asset is a dimension of the data, not a
 * directory with its own state. And the containment is enforced in `decide()`,
 * which is what makes it a contractual property rather than tidiness: an operator
 * tars one path and has the whole engagement, and deleting that path leaves
 * nothing behind.
 *
 * No absolute path is ever baked into generated state. The generation before last
 * wrote an absolute hook path into every run's settings, and when the home
 * directory changed every hook died SILENTLY -- taking logging and the guard with
 * it. Root is DISCOVERED; what is stored is relative.
 */
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { strip } from "./describing.ts";

/** The layout. Created before anything else happens, so nothing has to guess
 * whether its directory exists. */
export const DIRS = [
  "logs", // state.json: the board, the budget, the counters
  "sessions", // pi's own JSONL, which is run data like everything else
  "recon", // COLLECTED AND ORGANISED information: the map and the inventory
  "recon/assets", // per-asset: what it can do, and what we hold that touches it
  "findings", // evidence-backed; no event id, not a finding
  "loot", // pulled OFF the target. Separate from recon/ because one is theirs
  "tmp", // TMPDIR for every tool the run invokes
  "channels", // HOME for penelope, so its session logs are run data
] as const;

/** A directory name tmux can address.
 *
 * A target named by IP produced `rc_10.9.9.9_main`, tmux read the first dot as
 * `session.window`, `kill-session` answered `can't find window: rc_10`, and the
 * sessions could not be killed at all -- so a fresh run inherited the previous
 * run's scrollback and a session whose directory had been deleted served commands
 * that failed with `getcwd() failed`. Dots are the specific hazard; the rest is
 * ordinary path hygiene.
 */
export function slug(name: string): string {
  const s = String(name ?? "").trim().replace(/[^A-Za-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "").slice(0, 64);
  return s || "unnamed";
}

/** `<root>/var/runs/<engagement>`. Never per target. */
export function pathOf(root: string, engagement: string): string {
  return join(root, "var/runs", slug(engagement));
}

/** Create the layout. Idempotent, so a resumed run calls it too. */
export function create(root: string, engagement: string): string {
  const dir = pathOf(root, engagement);
  for (const d of DIRS) mkdirSync(join(dir, d), { recursive: true });
  return dir;
}

/** Point every temporary-file variable at the run.
 *
 * A tool that writes a scratch file writes it here, and the one that ignores this
 * is found by the containment test rather than by reading its source. Children
 * inherit process.env, which is the whole mechanism.
 */
export function useTmp(dir: string): void {
  const tmp = join(dir, "tmp");
  mkdirSync(tmp, { recursive: true });
  process.env.TMPDIR = tmp;
  process.env.TMP = tmp;
  process.env.TEMP = tmp;
}

/** penelope's HOME, which relocates its socket and every session log.
 *
 * The default is `~/.penelope`, in the operator's home, where a client's session
 * transcripts would outlive the engagement. Do NOT sudo it: penelope.py:5666
 * reads SUDO_USER before HOME and ignores the relocation entirely -- bind a port
 * above 1024 instead.
 */
export function channelHome(dir: string): string {
  return join(dir, "channels");
}

/** Resolve a path the way the filesystem would, including the parts of it that do
 * not exist yet.
 *
 * `../`, a symlink and `~` all have to be resolved before any comparison, or the
 * check is decorative. realpath fails on a path that does not exist, so the
 * deepest EXISTING ancestor is resolved and the rest is appended -- which is the
 * case that matters, since a write creates its own file.
 */
export function realish(p: string): string {
  let cur = String(p ?? "");
  if (cur === "~" || cur.startsWith("~/")) cur = join(homedir(), cur.slice(1));
  cur = resolve(cur);
  const tail: string[] = [];
  while (!existsSync(cur)) {
    const up = dirname(cur);
    if (up === cur) break;
    tail.unshift(basename(cur));
    cur = up;
  }
  try {
    cur = realpathSync(cur);
  } catch {
    /* unreadable ancestor: compare what we have */
  }
  return tail.length > 0 ? join(cur, ...tail) : cur;
}

/** Is this path inside the run directory?
 *
 * A relative path resolves against the RUN DIRECTORY and not against the process
 * cwd. The run's cwd is the run directory by construction, and when it is not --
 * a test, or pi started from the repository -- resolving against the run is still
 * what the agent meant. Resolving against cwd instead would turn `journal.md`
 * into a write outside the run and block the one action the memory brake asks
 * for.
 */
export function inside(dir: string, p: string): boolean {
  if (!p) return true;
  const base = realish(dir);
  const t = realish(p.startsWith("~") || isAbsolute(p) ? p : join(dir, p));
  return t === base || t.startsWith(base + sep);
}

/** Another engagement's run directory, reached from this one.
 *
 * The run directory makes one engagement per machine possible and nothing
 * enforced that two cannot SEE each other -- and `--fresh` already proved a run
 * will walk into another run's directory if it can: one minute into the first
 * fresh run it read 36 KB of the previous run's world model.
 *
 * More than one engagement on one machine at the same time is the thing a FIRM
 * does, and one client's data reaching another client's report is not a tidiness
 * problem. So the test is not "is this my directory" but "is this a SIBLING of
 * mine", which is a question about where a path RESOLVES.
 *
 * Resolving is the whole mechanism, and the reason the first version of this was
 * wrong twice: matching `var/runs/<name>` as a PREFIX left everything after it
 * unexamined, so `var/runs/Acme/../Other` passed as mine, and a relative
 * `../Other/journal.md` matched no pattern at all.
 */
const PATH_TOKEN = /(?:^|[\s'"=(,:])((?:~|\.{1,2}\/|\/)[^\s'"();|&><]*|[\w.-]+(?:\/[^\s'"();|&><]*)+)/g;

export function otherRuns(dir: string, text: string): string[] {
  const mine = realish(dir);
  const parent = dirname(mine); // <root>/var/runs
  if (basename(parent) !== "runs") return [];
  const out: string[] = [];
  for (const m of String(text ?? "").matchAll(PATH_TOKEN)) {
    const raw = m[1];
    const hit = realish(isAbsolute(raw) || raw.startsWith("~") ? raw : join(dir, raw));
    // Mine, or the parent itself, or somewhere else entirely: not a peer.
    if (hit === mine || hit.startsWith(mine + sep)) continue;
    if (!hit.startsWith(parent + sep)) continue;
    if (!out.includes(raw)) out.push(raw);
  }
  return out;
}

// Devices are not the filesystem. `2>/dev/null`, `>/dev/stdout` and a `/dev/tcp`
// socket are all writes that containment has no opinion about: a device write
// that matters is blocked by hostDestructive, and a socket by the scope gate.
const DEVICE = /^\/dev\//;

// A redirection, which is the write the path fields never see. `>&2` and `2>&1`
// duplicate a descriptor and `>(...)` is a process, so neither carries a path --
// but `&>file` sends BOTH streams to a file and is a write like any other. The
// two are told apart by which side the `&` is on, which is why there are two
// patterns and not one.
const REDIRECT = /(?<![0-9&>])(\d?)>{1,2}(?![&(])\s*(['"]?)([^\s'"|;&<>()]+)\2/g;
const AMP_REDIRECT = /&>{1,2}\s*(['"]?)([^\s'"|;&<>()]+)\1/g;
// Writers whose DESTINATION is an operand rather than a redirection.
const TEE = /(?:^|[\n;&|]\s*)tee\s+((?:-\S+\s+)*)([^\s|;&<>]+)/gi;
const DD_OF = /\bof=(['"]?)([^\s'"|;&<>]+)\1/gi;
const OUT_FLAG = /\s(?:-o|-O|--output|--output-document)[=\s]+(['"]?)([^\s'"|;&<>]+)\1/gi;

/** Every path a shell command would WRITE, as far as this harness can read one.
 *
 * shortcut: redirections, tee, dd of= and -o/-O only, and only for bash. A write
 * smuggled through `cp`, `install`, a script's own argument or an interpreter is
 * not seen here, and neither is a tool whose own arguments name a destination --
 * `decide()` reads the path field of `write` and `edit`, so an MCP tool that
 * writes is uncontained. Upgrade when either shows up: the containment TEST (no
 * file created outside the run after a real step) is what finds them.
 *
 * The heredoc body is dropped first: a journal entry that quotes `foo > /etc/bar`
 * is prose about a redirection, not one.
 */
export function writeTargets(command: string): string[] {
  const text = strip(command ?? "");
  const out: string[] = [];
  const add = (p: string | undefined) => {
    if (p && !DEVICE.test(p) && !out.includes(p)) out.push(p);
  };
  for (const m of text.matchAll(REDIRECT)) add(m[3]);
  for (const m of text.matchAll(AMP_REDIRECT)) add(m[2]);
  for (const m of text.matchAll(TEE)) add(m[2]);
  for (const m of text.matchAll(DD_OF)) add(m[2]);
  for (const m of text.matchAll(OUT_FLAG)) add(m[2]);
  return out;
}
