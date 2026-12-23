/** A client for penelope's socket. NOT a session manager.
 *
 * penelope 0.21.0 already keeps everything a channel record needs, and serves it
 * over a unix socket, so this is a thing to READ rather than a thing to build:
 *
 *   penelope.py:2122  self.ip = _socket.getpeername()[0] -- the remote address,
 *                     bound AT CONNECTION TIME. Not parsed out of a prompt, which
 *                     matters: a target's shell output is attacker-controlled text
 *                     relative to us, and a compromised host can lie about where
 *                     it is.
 *   penelope.py:2345  hostname, OS, system, arch, user -- its own identity probe.
 *   penelope.py:2215  self.name = f"{hostname}~{ip}~{system}" -- a channel id.
 *   penelope.py:6082  a JSON server on a unix socket, as a daemon thread.
 *   penelope.py:6085  the socket path is ~/.penelope/mcp.sock, so it follows HOME.
 *
 * `exec` is the method that collapses the problem: a target-side command runs on
 * a channel whose id, address, hostname and OS are already known, so the VANTAGE
 * comes for free and nothing is inferred from shell banter. The command still
 * passes `tool_call` like any other, so `decide()` governs it unchanged.
 *
 * Two operational facts, verified rather than assumed:
 *
 *   HOME RELOCATES IT. `HOME=<rundir>/channels penelope -i tun0 -p 4444` puts the
 *   socket and every session log inside the run directory.
 *
 *   DO NOT SUDO IT. penelope.py:5666 reads SUDO_USER before HOME and resolves the
 *   home directory from it, so `sudo penelope` writes to the invoking user's home
 *   and ignores the relocation entirely. Bind a port above 1024, or grant
 *   CAP_NET_BIND_SERVICE, rather than reaching for sudo.
 *
 * And never probe penelope by running it: `penelope --help` with a pipe on stdin
 * raises `termios.error: (25, 'Inappropriate ioctl for device')` from
 * penelope.py:5966, which calls termios.tcgetattr(sys.stdin) at MODULE level --
 * so the tool is reported absent while working perfectly.
 */
import { connect } from "node:net";
import { join } from "node:path";
import { type Dialect, fromSession, userlandOf } from "./dialect.ts";
import { type Capability, readProbe, unknownCapability } from "./intent.ts";

/** penelope's session record, as its socket serves it. Fields are its names. */
export interface Session {
  id?: number | string;
  name?: string;
  ip?: string;
  port?: number;
  type?: string;
  subtype?: string;
  source?: string;
  hostname?: string;
  system?: string;
  arch?: string;
  cwd?: string;
}

/** What this harness adds on top of the record: the dialect it answers, the
 * capability probe, and the vantage it is a vantage FOR. */
export interface Channel {
  id: string;
  session: Session;
  dialect: Dialect;
  capability: Capability;
  /** the asset id this channel lands on, once the map knows it */
  asset?: string;
  /** probed at open, re-probed after a shell upgrade because a PTY changes what
   * works */
  probedAt?: number;
}

export function socketPath(channelHome: string): string {
  return join(channelHome, ".penelope", "mcp.sock");
}

export class ChannelError extends Error {}

/** One JSON request over the socket.
 *
 * Newline-delimited JSON, one request per connection: the simplest thing that
 * works against a server that answers and closes, and it cannot leave a
 * half-read buffer behind for the next call to trip over.
 */
export function call(
  sock: string, method: string, params: Record<string, unknown> = {}, timeoutMs = 120000,
): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = connect(sock);
    let buf = "";
    const done = (err: Error | null, value?: any) => {
      c.destroy();
      err ? reject(err) : resolve(value);
    };
    c.setTimeout(timeoutMs, () => done(new ChannelError(`${method}: timed out after ${timeoutMs}ms`)));
    c.on("error", (e) => done(new ChannelError(
      `penelope socket ${sock}: ${(e as Error).message}. ` +
      `Start it with HOME=<rundir>/channels penelope -i <iface> -p <port>, and do NOT sudo it.`,
    )));
    c.on("connect", () => c.write(`${JSON.stringify({ method, params })}\n`));
    c.on("data", (d) => {
      buf += d.toString();
      const nl = buf.indexOf("\n");
      if (nl === -1) return;
      try {
        const msg = JSON.parse(buf.slice(0, nl));
        if (msg?.error) done(new ChannelError(`${method}: ${JSON.stringify(msg.error)}`));
        else done(null, msg?.result ?? msg);
      } catch (e) {
        done(new ChannelError(`${method}: unreadable answer: ${(e as Error).message}`));
      }
    });
    c.on("end", () => {
      if (buf.trim()) return; // handled in 'data'
      done(new ChannelError(`${method}: the socket closed without answering`));
    });
  });
}

export async function listSessions(sock: string): Promise<Session[]> {
  const r = await call(sock, "list_sessions");
  const list = Array.isArray(r) ? r : (r?.sessions ?? []);
  return list as Session[];
}

export async function sessionInfo(sock: string, id: string | number): Promise<Session> {
  return (await call(sock, "get_session_info", { session: id })) as Session;
}

/** Run a command IN a named session. The result is the target's output. */
export async function exec(
  sock: string, id: string | number, command: string, timeoutMs = 120000,
): Promise<{ output: string; exitCode: number | null }> {
  const r = await call(sock, "exec", { session: id, command }, timeoutMs);
  if (typeof r === "string") return { output: r, exitCode: null };
  return {
    output: String(r?.output ?? r?.result ?? r?.stdout ?? ""),
    exitCode: r?.exit_code ?? r?.exitCode ?? null,
  };
}

export async function kill(sock: string, id: string | number): Promise<void> {
  await call(sock, "kill_session", { session: id });
}

/** A channel record from a session, with the dialect read rather than probed.
 *
 * penelope has already run its identity probe by the time the session is listed,
 * so the dialect is known before this harness sends anything. The capability
 * probe still has to be RUN -- what interpreters exist and whether /proc is there
 * is not something penelope asks.
 */
export function fromPenelope(session: Session): Channel {
  const dialect = fromSession(session);
  const cap = unknownCapability(dialect);
  cap.userland = userlandOf(session);
  return {
    id: String(session.name ?? session.id ?? session.ip ?? "unnamed"),
    session,
    dialect,
    capability: cap,
  };
}

/** Send the capability probe and fold the answer into the channel.
 *
 * Re-run after a shell upgrade: a PTY changes what works, and a channel that
 * reports its pre-upgrade capabilities will pick a worse resolution than it
 * needs to.
 */
export async function probe(sock: string, ch: Channel, at = 0): Promise<Channel> {
  const { CAPABILITY_PROBE } = await import("./intent.ts");
  const { output } = await exec(sock, ch.session.id ?? ch.id, CAPABILITY_PROBE[ch.dialect]);
  const cap = readProbe(ch.dialect, output);
  // penelope's own record is better evidence for the userland than our probe when
  // the probe could not tell: it comes from the remote end's own identity probe.
  if (cap.userland === "unknown") cap.userland = userlandOf(ch.session, output);
  return { ...ch, capability: cap, probedAt: at };
}
