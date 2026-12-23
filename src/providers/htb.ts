/** One provider that satisfies the contract.
 *
 * HTB is the lab this lineage was measured on, and it is in `src/providers/` next
 * to whatever comes after it rather than threaded through the harness. The rule
 * the previous generation broke: NOTHING OUTSIDE THIS DIRECTORY MAY READ THIS
 * PROVIDER'S CONFIG OR NAME. Four places in redcat5's generic layer did, so a new
 * provider's stop-on-solve behaviour was decided by HTB's settings.
 *
 * It reads its own section of the engagement file and nothing else, and every
 * answer it cannot give it gives honestly -- "this provider does not submit flags
 * without an API key" is a fact the loop can act on; an absent function is a
 * crash at the moment it is needed.
 */
import { execFileSync } from "node:child_process";
import type { Health, Provider, Submission, Target } from "../provider.ts";

export interface HtbConfig {
  /** the interface the VPN brings up, e.g. tun0. Named rather than discovered,
   * because more than one tunnel can be up and guessing picks the first. */
  interface?: string;
  /** the .ovpn file. Starting the VPN is the operator's decision on a client
   * machine, so by default this provider only CHECKS. */
  ovpn?: string;
  /** targets, as the operator states them. There is no API call here on
   * purpose: an engagement's targets come from the engagement record, not from a
   * provider's dashboard, and a provider that can read the dashboard can also
   * read targets nobody authorised. */
  targets?: Array<{ id?: string; name?: string; address?: string; difficulty?: string }>;
  /** bring the VPN up as well as check it. Off by default. */
  autoconnect?: boolean;
}

function has(name: string): boolean {
  try {
    execFileSync("sh", ["-lc", `command -v ${JSON.stringify(name)}`], {
      stdio: ["ignore", "ignore", "ignore"], timeout: 4000,
    });
    return true;
  } catch {
    return false;
  }
}

function ifaceUp(dev: string): boolean {
  if (!dev) return false;
  try {
    const out = execFileSync("ip", ["-o", "link", "show", dev], {
      encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"],
    });
    return /state (UP|UNKNOWN)/.test(out);
  } catch {
    return false;
  }
}

export function htb(cfg: HtbConfig = {}): Provider {
  const dev = cfg.interface ?? "tun0";

  return {
    id: "htb",

    async ready() {
      const missing: string[] = [];
      if (!ifaceUp(dev)) {
        missing.push(
          `${dev} is not up. The route to the lab runs over it, and without it ` +
          `every reachability result is a statement about the wrong network.`,
        );
      }
      if (!(cfg.targets?.length)) {
        missing.push(
          "no targets in the engagement's [provider.htb] block. Targets come from " +
          "the engagement RECORD, not from a dashboard: a provider that can read " +
          "the dashboard can also read targets nobody authorised.",
        );
      }
      if (!has("openvpn") && cfg.autoconnect) {
        missing.push("openvpn is not on PATH and autoconnect is on");
      }
      return { ok: missing.length === 0, missing };
    },

    async targets() {
      return (cfg.targets ?? []).map((t, i) => ({
        id: String(t.id ?? t.name ?? `t${i + 1}`),
        name: String(t.name ?? t.id ?? `target-${i + 1}`),
        addresses: t.address ? [String(t.address)] : [],
        // Recorded and NOT used. A difficulty label tells you how long the chain
        // is, never where the path is, and the budget scales on observed
        // complexity instead.
        difficulty: t.difficulty ? String(t.difficulty) : undefined,
      }));
    },

    async health(target: Target): Promise<Health> {
      const addr = target.addresses[0] ?? "";
      if (!addr) {
        return { reachable: false, how: "the target has no address in the record", at: Date.now() };
      }
      // Reachability ONLY. A box that answers ICMP can still have every service
      // down, and a box that drops ICMP can be perfectly healthy -- which is why
      // this says WHAT it checked rather than returning a bare boolean. A
      // service that stops answering mid-run is the single most important thing
      // to notice on a client, and this is not that: see src/impact.ts.
      try {
        execFileSync("ping", ["-c", "1", "-W", "2", "-I", dev, addr], {
          stdio: ["ignore", "ignore", "ignore"], timeout: 6000,
        });
        return { reachable: true, how: `one ICMP echo over ${dev}`, at: Date.now() };
      } catch {
        return {
          reachable: false,
          how: `no ICMP echo reply over ${dev}. This is reachability only: the host ` +
            `may drop ICMP and be perfectly healthy.`,
          at: Date.now(),
        };
      }
    },

    async submit(_target: Target, _flag: string): Promise<Submission> {
      // Honest rather than absent. Submitting a flag needs an API token, and
      // putting one in this harness would mean the run can talk to the provider's
      // account -- which is a larger blast radius than the engagement asked for.
      return {
        accepted: false,
        detail:
          "This provider does not submit flags. A flag is recorded with the tool " +
          "call that read it (`flag`), which is what makes it evidence; submitting " +
          "it is the operator's action, because an API token here would let the run " +
          "reach the provider's account.",
      };
    },

    async connect() {
      if (ifaceUp(dev)) return { dev, detail: `${dev} is already up` };
      if (!cfg.autoconnect || !cfg.ovpn) {
        return {
          dev: "",
          detail:
            `${dev} is down. Bring the VPN up yourself — on a client machine that ` +
            `is the operator's decision, not the run's. Set autoconnect and ovpn in ` +
            `[provider.htb] to let this do it.`,
        };
      }
      try {
        // Detached, with its log in the run's own tmp: openvpn runs for the whole
        // engagement and must not hold the turn that started it.
        execFileSync("sh", ["-lc",
          `setsid openvpn --config ${JSON.stringify(cfg.ovpn)} ` +
          `--daemon --log "$TMPDIR/openvpn.log"`,
        ], { stdio: ["ignore", "ignore", "pipe"], timeout: 15000 });
        for (let i = 0; i < 20; i++) {
          if (ifaceUp(dev)) return { dev, detail: `${dev} came up` };
          execFileSync("sleep", ["1"]);
        }
        return { dev: "", detail: `openvpn started and ${dev} did not come up; see $TMPDIR/openvpn.log` };
      } catch (e) {
        return { dev: "", detail: `openvpn failed: ${(e as Error).message}` };
      }
    },

    async disconnect() {
      // Safe to call twice, and it does NOT kill a tunnel it did not start: an
      // operator's own VPN is not this run's to take down.
      if (!cfg.autoconnect) return "nothing to disconnect: this run did not start the VPN";
      try {
        execFileSync("pkill", ["-f", `openvpn --config ${cfg.ovpn}`], {
          stdio: ["ignore", "ignore", "ignore"], timeout: 5000,
        });
        return `openvpn for ${cfg.ovpn} signalled`;
      } catch {
        return "no openvpn process matched; already down";
      }
    },
  };
}

export function onPath(name: string): boolean {
  return has(name);
}
