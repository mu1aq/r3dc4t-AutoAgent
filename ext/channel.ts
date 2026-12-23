/** Channels, as tools: penelope's sessions, an exec that carries a vantage, and
 * the intent vocabulary.
 *
 * Every target-side command goes through here rather than through `bash`, and the
 * reason is not tidiness: a command sent through a channel runs on a record whose
 * id, address, hostname and OS penelope already bound AT CONNECTION TIME, so the
 * VANTAGE comes for free and nothing is inferred from shell banter. A target's
 * shell output is attacker-controlled text relative to us, and a compromised host
 * can lie about where it is.
 *
 * The call still passes `tool_call` like any other, so `decide()` governs it
 * unchanged -- and `ext/redcat.ts` appends the channel's own address to the text
 * the scope gate reads, so a command through a channel is scope-checked against
 * the asset it lands on and not only against what the command string says.
 */
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as ch from "../src/channel.ts";
import * as dialect from "../src/dialect.ts";
import * as intent from "../src/intent.ts";
import * as inv from "../src/inventory.ts";
import * as kb from "../src/kb.ts";
import * as map from "../src/map.ts";
import type { Host } from "./board.ts";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });
const bad = (t: string) => ({ ...text(t), isError: true });

/** The channels this run knows about, by the id a tool call names.
 *
 * Exported because `ext/redcat.ts` needs the ADDRESS of the channel a call is
 * about, to put it in front of the scope gate. Nothing else reads it.
 */
export const channels = new Map<string, ch.Channel>();

export function addressOf(sessionId: string): string {
  return channels.get(String(sessionId))?.session.ip ?? "";
}

/** Is this tool a channel tool, so its destination is the channel and not the
 * command text? */
export const CHANNEL_TOOLS = new Set(["rc_exec", "rc_intent"]);

export default function (pi: ExtensionAPI, host: Host) {
  const sock = () => ch.socketPath(host.channelHome());

  const remember = (c: ch.Channel) => {
    channels.set(c.id, c);
    if (c.session.id !== undefined) channels.set(String(c.session.id), c);
    return c;
  };

  /** Put the channel on the map: an address at a vantage, with the dialect and
   * what penelope's own identity probe said. */
  const onMap = (c: ch.Channel): string => {
    const m = host.map();
    const addr = c.session.ip ?? "";
    if (!addr) return "";
    const id = map.seen(m, addr, host.state().experiments);
    const a = m.assets[id];
    if (c.session.hostname && !a.names.includes(c.session.hostname)) {
      a.names.push(c.session.hostname);
    }
    a.os ??= c.session.system;
    // A session is a trust edge, and the most actionable one on the graph: we
    // hold it, as someone, right now.
    map.trust(m, {
      kind: "session", from: "local", to: id, as: c.capability.privilege,
      gain: "access", cost: 0, evidence: `channel:${c.id}`,
      at: host.state().experiments,
    });
    host.saveMap();
    c.asset = id;
    return id;
  };

  pi.registerTool({
    name: "rc_sessions",
    label: "Channels",
    description:
      "List the channels penelope holds: id, address, hostname, OS, and the " +
      "dialect each one answers. Reads penelope's own socket — the address is " +
      "bound at connection time, not parsed out of a prompt, which matters " +
      "because a compromised host can lie about where it is. A new channel is " +
      "probed for its capabilities (shell, userland, interpreters, /proc, " +
      "privilege) and put on the map as an asset at the current vantage. " +
      "Never blocked.",
    parameters: Type.Object({
      probe: Type.Optional(Type.Boolean({
        description: "re-probe capabilities, which a shell upgrade requires",
      })),
    }),
    async execute(_id: string, params: any) {
      let sessions: ch.Session[];
      try {
        sessions = await ch.listSessions(sock());
      } catch (e) {
        return bad(
          `${(e as Error).message}\n` +
          `This is a TOOLING failure, not an absence of channels: penelope is not ` +
          `running or its socket is elsewhere. Expected at ${sock()}.`,
        );
      }
      if (sessions.length === 0) {
        return text(
          "No channels. penelope is running and holds nothing — a listener with no " +
          "callback is not a foothold.",
        );
      }
      const out: string[] = [];
      for (const s of sessions) {
        let c = channels.get(String(s.id ?? s.name)) ?? ch.fromPenelope(s);
        if (params?.probe || c.probedAt === undefined) {
          try {
            c = await ch.probe(sock(), c, host.state().experiments);
          } catch (e) {
            out.push(`  (capability probe failed: ${(e as Error).message})`);
          }
        }
        remember(c);
        const asset = onMap(c);
        const cap = c.capability;
        out.push(
          `${c.id}  ${s.ip ?? "?"}  ${s.hostname ?? "?"}  ${s.system ?? "?"} ${s.arch ?? ""}`,
          `    dialect ${c.dialect}, userland ${cap.userland}, ` +
            `interpreters ${cap.interpreters.join(",") || "none"}, ` +
            `/proc ${cap.proc ? "present" : "absent"}` +
            `${cap.privilege ? `, we are ${cap.privilege}` : ""}`,
          `    asset ${asset || "(no address)"}, vantage ${host.map().vantage}`,
        );
      }
      return text(out.join("\n"));
    },
  });

  pi.registerTool({
    name: "rc_exec",
    label: "Exec on a channel",
    description:
      "Run a command IN a channel. Use this for every target-side command: the " +
      "channel carries the id, the address, the OS and therefore the VANTAGE, so " +
      "the result is a fact about a known asset rather than about whatever the " +
      "shell printed. The command is governed by the same gate as everything " +
      "else, and the channel's own address is what scope checks it against.\n" +
      "Prefer rc_intent when the question is one of the eight it knows: it picks " +
      "a form that works on THIS channel and returns normalised facts rather " +
      "than text.",
    parameters: Type.Object({
      session: Type.String({ description: "channel id from rc_sessions" }),
      command: Type.String({ description: "the command, in this channel's dialect" }),
      timeout_ms: Type.Optional(Type.Number({ description: "default 120000" })),
    }),
    async execute(_id: string, params: any) {
      const c = channels.get(String(params.session));
      if (!c) {
        return bad(`No channel '${params.session}'. Call rc_sessions first.`);
      }
      try {
        const r = await ch.exec(
          sock(), c.session.id ?? c.id, String(params.command), params.timeout_ms ?? 120000,
        );
        return {
          content: [{ type: "text" as const, text: r.output || "(no output)" }],
          details: { channel: c.id, dialect: c.dialect, asset: c.asset, exitCode: r.exitCode },
        };
      } catch (e) {
        return bad(`${(e as Error).message}`);
      }
    },
  });

  pi.registerTool({
    name: "rc_intent",
    label: "Intent",
    description:
      "Ask a channel a QUESTION instead of typing a command: " +
      `${intent.INTENTS.join(", ")}. ` +
      "The channel resolves it to a form that works there — busybox has no ss, " +
      "macOS has no /proc, a distroless container may have no shell beyond what " +
      "the exploit brought — and returns NORMALISED facts. /proc/net/tcp is " +
      "hexadecimal and will never match a pattern written for LISTEN; the " +
      "harness can decode it because it knows which form it ran.\n" +
      "When no form works, that is a FACT about the asset and not a failure: the " +
      "answer names the capability that is missing, which is exactly what " +
      "parking a hypothesis needs.",
    parameters: Type.Object({
      session: Type.String({ description: "channel id from rc_sessions" }),
      intent: Type.Union(intent.INTENTS.map((i) => Type.Literal(i)), {
        description: "the question to ask",
      }),
      all: Type.Optional(Type.Boolean({
        description: "keep trying lower-quality forms after one answers",
      })),
    }),
    async execute(_id: string, params: any) {
      const c = channels.get(String(params.session));
      if (!c) return bad(`No channel '${params.session}'. Call rc_sessions first.`);
      const want = String(params.intent) as intent.Intent;
      const options = intent.resolve(want, c.capability);
      if (options.length === 0) return bad(intent.exhausted(want, c.capability));

      const facts: intent.Fact[] = [];
      const tried: string[] = [];
      for (const r of options) {
        tried.push(r.id);
        let output = "";
        try {
          output = (await ch.exec(sock(), c.session.id ?? c.id, r.command)).output;
        } catch (e) {
          tried[tried.length - 1] = `${r.id} (socket: ${(e as Error).message})`;
          continue;
        }
        const got = r.parse(output);
        if (got.length > 0) {
          facts.push(...got);
          // A resolution that answers is enough: the list is ordered by the
          // quality of the EVIDENCE, so the first answer is the best one
          // available on this channel.
          if (!params?.all) break;
        } else {
          // Absence is what the attempt establishes, and it is worth caching:
          // the next intent on this channel skips the form that is not there.
          if (dialect.detect(output) !== c.dialect || /not recognized|not found/i.test(output)) {
            const word = r.command.split(/\s+/)[0];
            if (!c.capability.absent.includes(word)) c.capability.absent.push(word);
          }
        }
      }
      if (facts.length === 0) {
        return bad(
          `${intent.exhausted(want, c.capability)}\nTried on this channel: ${tried.join(", ")}.`,
        );
      }
      // What a found binary can be made to do is a FACT ABOUT THIS ASSET, so it
      // goes in the inventory rather than waiting for the agent to remember to
      // look it up. Only for the intent that produces a binary list: a lookup per
      // result would be a network call per experiment.
      const looked: string[] = [];
      if (want === "setuid-binaries" && c.asset) {
        const names = [...new Set(facts
          .map((f) => String(f.path ?? "").split("/").pop() ?? "")
          .filter(Boolean))].slice(0, 20);
        for (const name of names) {
          const caps = await kb.capabilities(name);
          // null is UNREACHABLE and [] is "nothing known". Recording the first as
          // the second writes a false negative about the asset.
          if (caps === null) {
            looked.push("(knowledge base unreachable — these are unchecked)");
            break;
          }
          if (caps.length === 0) continue;
          const row: inv.Row = {
            asset: c.asset,
            function: `setuid ${name}: ${[...new Set(caps.map((x) => x.function))].join(", ")}`,
            evidence: `${facts[0].via}@${c.id}`,
            implies: "new access: a setuid binary with a known capability is a "
              + "privilege path, and the mechanism is in the fact table",
            kind: "observed",
            at: host.state().experiments,
          };
          inv.record(host.rundir(), row);
          inv.mirror(host.state(), row);
          looked.push(`${name}: ${caps.length} known capability(ies)`);
        }
        if (looked.length > 0) host.save();
      }

      return {
        content: [{
          type: "text" as const,
          text: [
            `${want} on ${c.id} via ${facts[0].via} (${facts.length} facts)`,
            ...facts.map((f) => `  ${JSON.stringify(f)}`),
            ...(looked.length > 0
              ? ["", "recorded in the inventory from the fact table:", ...looked.map((l) => `  ${l}`)]
              : []),
          ].join("\n"),
        }],
        details: { channel: c.id, asset: c.asset, intent: want, facts },
      };
    },
  });

  pi.registerTool({
    name: "rc_vantage",
    label: "Vantage",
    description:
      "Move the vantage to a channel, or report where it is. Every reachability " +
      "fact is recorded FROM a vantage: \"10.0.5.7:445 answered\" is a statement " +
      "about a relation — reachable from here, over this route, at this time — " +
      "and recording it as a fact about the world is what makes it silently " +
      "wrong after a pivot. Nothing is deleted when the vantage moves; what the " +
      "move requires is RE-ENUMERATION, because the newly reachable set is the " +
      "entire reason the pivot was worth making. Never blocked.",
    parameters: Type.Object({
      session: Type.Optional(Type.String({
        description: "channel id to stand on; omit to report the current vantage",
      })),
    }),
    async execute(_id: string, params: any) {
      const m = host.map();
      if (!params?.session) {
        const ours = m.ours[m.vantage];
        return text(
          `vantage ${m.vantage}` +
          (ours ? `, we are ${ours.address} on ${ours.dev} from here` : "") +
          `\n${m.reach.filter((r) => r.vantage === m.vantage).length} reachability facts ` +
          `recorded from here.`,
        );
      }
      const c = channels.get(String(params.session));
      if (!c) return bad(`No channel '${params.session}'. Call rc_sessions first.`);
      const lines = map.pivot(m, c.id);
      host.saveMap();
      return text(lines.join("\n"));
    },
  });
}
