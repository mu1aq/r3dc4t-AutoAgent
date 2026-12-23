/** Which interface reaches a target, and what address it sees us as.
 *
 * `ip route get <target>` answers both questions at once and is AUTHORITATIVE
 * when more than one tunnel is up -- which is the case this exists for, because
 * guessing from `ip a` picks whichever interface was listed first.
 *
 * It must be RE-RUN PER PIVOT, never cached per run. Three things depend on the
 * answer and all three are already in the code:
 *
 *   the scope exemption for our own address  (decide.ts, ctx.tunIp)
 *   the listener-binding warning that names the interface  (decide.ts, LISTENER)
 *   the callback address a payload is given  (the operator's, and the prompt's)
 *
 * Attack-host only, and Linux only: `ip` is iproute2. That is the standing
 * assumption declared in dialect.ATTACK_HOST, and the parse is separated from the
 * execution so the parse can be tested without one.
 */
import { execFileSync } from "node:child_process";

export interface Vantage {
  /** the address the kernel says we are, for this destination */
  address: string;
  /** the interface the packets leave by */
  dev: string;
  /** the next hop, when there is one. Absent means the destination is on-link. */
  via?: string;
}

/** Parse `ip route get`.
 *
 *   10.9.9.9 via 10.10.14.1 dev tun0 src 10.10.15.35 uid 1000
 *   10.0.0.5 dev eth0 src 10.0.0.9 uid 1000
 *
 * `src` is the answer to "what address does it see us as" and `dev` to "which
 * interface reaches it". Anything else on the line is noise for this purpose.
 */
export function parse(output: string): Vantage | null {
  const t = (output ?? "").trim();
  if (!t) return null;
  const dev = /\bdev\s+(\S+)/.exec(t);
  const src = /\bsrc\s+(\S+)/.exec(t);
  if (!dev || !src) return null;
  const via = /\bvia\s+(\S+)/.exec(t);
  return { address: src[1], dev: dev[1], ...(via ? { via: via[1] } : {}) };
}

/** Run it. Returns null rather than throwing: this is an observation, and a
 * missing `ip` is a fact about the attack host, not a reason to stop. */
export function resolve(target: string): Vantage | null {
  if (!/^[0-9a-fA-F:.]+$/.test(target)) return null; // an address, never a name
  try {
    return parse(execFileSync("ip", ["route", "get", target], {
      encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"],
    }));
  } catch {
    return null;
  }
}
