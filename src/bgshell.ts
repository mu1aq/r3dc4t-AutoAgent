/** A background shell: spawn, poll, kill.
 *
 * pi's `bash` tool takes a command and a timeout and nothing else, so everything
 * it runs is synchronous. Two things in this work cannot be:
 *
 *   A HANDLER MUST BE LISTENING BEFORE THE PAYLOAD FIRES. A listener started
 *   synchronously blocks the turn that was going to trigger the callback, which
 *   is a deadlock with extra steps.
 *
 *   A LONG SCAN IS WALL CLOCK NOBODY HAS TO WAIT FOR. Most of the time here is
 *   waiting on I/O; doing independent things one at a time spends the token
 *   window on waiting, which is what makes maximal enumeration slow instead of
 *   fast.
 *
 * Output goes to a FILE IN THE RUN DIRECTORY, not into a pipe this process has to
 * drain: a pipe nobody reads fills and stops the child, and the run directory is
 * where every byte belongs anyway.
 *
 * A poll and a kill must be CHEAP ENOUGH NOT TO TRIP THE BRAKES. They are
 * bookkeeping, like the board and the inventory, and a brake that fires on its
 * own bookkeeping is the deadlock pattern this project has already built twice.
 * `verdicts.HARNESS_TOOLS` is where that exemption lives.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export interface Job {
  id: string;
  command: string;
  pid: number;
  /** path, relative to the run directory, of the combined output */
  log: string;
  startedAt: number;
  exitCode: number | null;
  signal: string | null;
  endedAt?: number;
}

const jobs = new Map<string, Job>();

export function all(): Job[] {
  return [...jobs.values()].sort((a, b) => a.startedAt - b.startedAt);
}

export function get(id: string): Job | undefined {
  return jobs.get(id);
}

function nextId(): string {
  let n = 1;
  while (jobs.has(`j${n}`)) n += 1;
  return `j${n}`;
}

/** Start a command detached, with its output in the run directory.
 *
 * `detached` so a kill reaches the whole process GROUP: a scanner that forks and
 * a handler that re-execs both survive killing the shell alone, and a surviving
 * listener on a client network is worse than no listener.
 */
/** Mechanical fixes to a background command, announced. Same class as the
 * `2>/dev/null` rewrite: mechanics, never a judgement.
 *
 * TWO of them, and both are failures this lineage paid for.
 *
 * penelope's default HOME is `~/.penelope`, in the OPERATOR's home, where a
 * client's session transcripts outlive the engagement. `HOME=<rundir>/channels`
 * relocates the socket and every log into the run directory, which per-client
 * deletion covers. Do NOT sudo it: penelope.py:5666 reads SUDO_USER before HOME
 * and ignores the relocation entirely.
 *
 * And a tool that reads the terminal at startup dies without one. penelope calls
 * `termios.tcgetattr(sys.stdin)` at MODULE level, so it is reported absent while
 * working perfectly -- the fix is a PTY, which means tmux, and the session is
 * addressed by an ID with no dots in it because tmux reads a dot as
 * `session.window`.
 */
export function prepare(rundir: string, command: string, sessionId = ""): { command: string; note: string } {
  const notes: string[] = [];
  let out = command;

  if (/(^|[\s;&|])penelope(\s|$)/.test(out) && !/\bHOME=/.test(out)) {
    if (/\bsudo\b/.test(out)) {
      notes.push(
        "[harness] this command sudoes penelope, and penelope.py:5666 reads " +
        "SUDO_USER before HOME -- so its socket and the client's session logs go to " +
        "the invoking user's home and OUTLIVE the engagement. Bind a port above " +
        "1024 instead, or grant CAP_NET_BIND_SERVICE.",
      );
    } else {
      out = `HOME=${JSON.stringify(join(rundir, "channels"))} ${out}`;
      notes.push(
        "[harness] prepended HOME=<rundir>/channels: penelope's default is " +
        "~/.penelope, in the operator's home, where a client's session transcripts " +
        "would outlive the engagement.",
      );
    }
  }

  // A PTY, for the tools that need one. Addressed by ID, because a session name
  // with a dot in it cannot be killed: `rc_10.9.9.9_main` made kill-session answer
  // `can't find window: rc_10`, so a fresh run inherited the previous run's
  // scrollback.
  if (sessionId && !/\btmux\b/.test(out)) {
    const id = sessionId.replace(/[^A-Za-z0-9_-]+/g, "-");
    out = `tmux new-session -d -s ${JSON.stringify(id)} ${JSON.stringify(out)} && ` +
      `tmux pipe-pane -o -t ${JSON.stringify(id)} ` +
      `${JSON.stringify(`cat >> ${join(rundir, "tmp", "jobs", `${id}.pty.log`)}`)}`;
    notes.push(
      `[harness] running it in tmux session ${id} so it has a PTY, and piping the ` +
      `pane into the run directory. Addressed by ID: tmux reads a dot in a session ` +
      `name as session.window, and a session that cannot be addressed cannot be ` +
      `killed.`,
    );
  }
  return { command: out, note: notes.join("\n") };
}

export function start(rundir: string, command: string, label = ""): Job {
  const id = nextId();
  const dir = join(rundir, "tmp", "jobs");
  mkdirSync(dir, { recursive: true });
  const rel = join("tmp", "jobs", `${id}${label ? `-${label.replace(/[^\w.-]/g, "_")}` : ""}.log`);
  const fd = openSync(join(rundir, rel), "a");
  const child = spawn("/bin/sh", ["-c", command], {
    cwd: rundir,
    detached: true,
    stdio: ["ignore", fd, fd],
    env: process.env,
  });
  const job: Job = {
    id, command, pid: child.pid ?? -1, log: rel, startedAt: Date.now(),
    exitCode: null, signal: null,
  };
  child.on("exit", (code, sig) => {
    job.exitCode = code;
    job.signal = sig;
    job.endedAt = Date.now();
  });
  // The parent must not wait on it: that is the whole point.
  child.unref();
  jobs.set(id, job);
  return job;
}

export interface Poll {
  job: Job;
  running: boolean;
  bytes: number;
  /** the tail of the log, which is what a poll is for */
  tail: string;
}

export function poll(rundir: string, id: string, tailBytes = 8000): Poll | null {
  const job = jobs.get(id);
  if (!job) return null;
  const path = join(rundir, job.log);
  let bytes = 0;
  let tail = "";
  try {
    bytes = statSync(path).size;
    const buf = readFileSync(path);
    tail = buf.subarray(Math.max(0, buf.length - tailBytes)).toString("utf8");
  } catch {
    tail = "(no output yet)";
  }
  return { job, running: job.exitCode === null && job.signal === null, bytes, tail };
}

/** Kill the process GROUP, then the process.
 *
 * `-pid` is the group. A scanner that forked and a handler that re-exec'd both
 * outlive killing the shell, and a listener left bound on a client network is the
 * failure mode worth two system calls.
 */
export function kill(id: string, signal: NodeJS.Signals = "SIGTERM"): string {
  const job = jobs.get(id);
  if (!job) return `no such job: ${id}`;
  if (job.exitCode !== null || job.signal !== null) {
    return `${id} already ended (exit ${job.exitCode ?? job.signal})`;
  }
  const tried: string[] = [];
  try {
    process.kill(-job.pid, signal);
    tried.push(`group ${job.pid}`);
  } catch (e) {
    tried.push(`group: ${(e as Error).message}`);
  }
  try {
    process.kill(job.pid, signal);
    tried.push(`pid ${job.pid}`);
  } catch (e) {
    tried.push(`pid: ${(e as Error).message}`);
  }
  return `${signal} -> ${tried.join(", ")}`;
}

/** Everything still running. The run must not end with a listener bound on a
 * client's network, and the only way to be sure is to look. */
export function running(): Job[] {
  return all().filter((j) => j.exitCode === null && j.signal === null);
}

export function logPath(rundir: string, id: string): string {
  const job = jobs.get(id);
  return job ? join(rundir, job.log) : "";
}

export function exists(rundir: string, id: string): boolean {
  const p = logPath(rundir, id);
  return Boolean(p) && existsSync(p);
}

/** For tests: forget everything. The real process has one job table per run. */
export function reset(): void {
  jobs.clear();
}
