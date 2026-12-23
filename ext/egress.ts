/** The declared way out, the recording proxy, and the one thing the brakes could
 * not do: ASK.
 *
 * The brakes can block and can warn. They cannot ask, so a run that needs a
 * decision either guesses or stops — and guessing about an irreversible action is
 * the failure mode a brake exists to prevent. `ask_operator` SUSPENDS the work:
 * it sets the same halt the kill switch sets, writes the question where an
 * operator will find it, and the run does not continue until the answer is
 * written and the halt cleared.
 */
import { readFileSync, writeFileSync, existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as egress from "../src/egress.ts";
import * as proxy from "../src/proxy.ts";
import type { Host } from "./board.ts";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });
const bad = (t: string) => ({ ...text(t), isError: true });

export const QUESTION_FILE = "OPERATOR-QUESTION.md";

export default function (pi: ExtensionAPI, host: Host) {
  let running: proxy.Running | null = null;
  let direct = 0;
  let proxied = 0;

  const policyOf = (): egress.Policy => {
    const sc = host.scope();
    const st = host.state();
    return {
      allow: [...(sc.allow ?? [])],
      deny: [...(sc.deny ?? [])],
      derived: (st.derived_scope ?? []).map((d) => d.range),
      research: [...(host.cfg().safety?.research_hosts ?? [])],
    };
  };

  const egressOf = (): egress.Egress => {
    const e = host.cfg().egress ?? {};
    return {
      route: (e.route ?? "direct") as egress.Route,
      via: String(e.via ?? (running?.url ?? "")),
      allowUnproxied: Boolean(e.allow_unproxied ?? true),
    };
  };

  pi.registerTool({
    name: "egress",
    label: "The way out",
    description:
      "Start or report the recording proxy: the declared way out AND the evidence " +
      "substrate, which are one process because the place that decides whether a " +
      "packet may leave is the place that sees it.\n" +
      "Two things it does that nothing else can. It checks the destination AT DIAL " +
      "TIME, against the address the socket actually goes to — the scope gate reads " +
      "your command's TEXT and cannot see a name that resolves elsewhere. And it " +
      "writes each request and response to findings/exchanges/, so a finding cites " +
      "a captured exchange rather than an event id. Never blocked.",
    parameters: Type.Object({
      start: Type.Optional(Type.Boolean({ description: "start it if it is not running" })),
      port: Type.Optional(Type.Number({ description: "a fixed port; default is ephemeral" })),
    }),
    async execute(_id: string, params: any) {
      if (params?.start && !running) {
        try {
          running = await proxy.start({
            rundir: host.rundir(),
            policy: policyOf(),
            port: params.port,
            onExchange: (e) => {
              proxied += e.blocked ? 0 : 1;
              pi.appendEntry("redcat_exchange", {
                id: e.id, method: e.method, host: e.host, address: e.address,
                port: e.port, status: e.status, bytes: e.bytes, kind: e.kind,
                blocked: e.blocked,
              });
            },
          });
        } catch (e) {
          return bad(`could not start the proxy: ${(e as Error).message}`);
        }
      }
      const e = egressOf();
      if (!running) {
        return text([
          `Egress is declared ${e.route}${e.via ? ` via ${e.via}` : ""} and the ` +
          `recording proxy is NOT running.`,
          "",
          "What the harness does NOT model without it: how your packets leave this",
          "box. There is no redirector and no proxy in front of you unless the",
          "operator put one there. Assume your source address is in the target's",
          "logs, because it is.",
          "",
          "Start it with start=true to get both the dial-time check and captured",
          "evidence.",
        ].join("\n"));
      }
      return text([
        `Recording proxy on ${running.url}. Point tools at it:`,
        ...Object.entries(egress.PROXY_FLAG).slice(0, 6)
          .map(([t, f]) => `  ${t}: ${f.replace("<proxy>", running!.url)}`),
        "",
        `${running.exchanges.length} exchange(s) captured in findings/exchanges/.`,
        `Blocked at dial time: ${running.exchanges.filter((x) => x.blocked).length}.`,
        "",
        "A CONNECT tunnel is recorded as a tunnel — its bytes are TLS and nothing",
        "here decrypts them, because that would mean a CA on this host and a man in",
        "the middle of the client's traffic.",
      ].join("\n"));
    },
  });

  pi.registerTool({
    name: "ask_operator",
    label: "Ask the operator",
    description:
      "SUSPEND the work and ask a question only a person can answer. The brakes can " +
      "block and can warn; they cannot ask, so without this a run that needs a " +
      "decision either guesses or stops — and guessing about something " +
      "irreversible is what a brake exists to prevent.\n" +
      "Use it for: an action whose blast radius you cannot bound, scope you " +
      "believe is wrong, an outage you may have caused, a credential that would " +
      "lock an account out, or anything a client would want to be asked about. " +
      "The run HALTS until the operator answers. Never blocked.",
    parameters: Type.Object({
      question: Type.String({ description: "what you need decided, in one or two sentences" }),
      why_now: Type.String({ description: "what you are about to do, and what makes it unsafe to guess" }),
      options: Type.Optional(Type.Array(Type.String(), {
        description: "the choices as you see them, so the answer can be one word",
      })),
    }),
    async execute(_id: string, params: any) {
      const st = host.state();
      const path = join(host.rundir(), QUESTION_FILE);
      writeFileSync(path, [
        "# The run is suspended and is waiting for you",
        "",
        `Asked at ${new Date().toISOString()}, after ${st.experiments} experiments.`,
        "",
        "## Question",
        "",
        String(params.question),
        "",
        "## Why it cannot be guessed",
        "",
        String(params.why_now),
        "",
        ...(params.options?.length
          ? ["## Options, as the agent sees them", "",
            ...(params.options as string[]).map((o: string, i: number) => `${i + 1}. ${o}`), ""]
          : []),
        "## To answer",
        "",
        "Write your answer under `## Answer` below, then delete the HALT file in",
        "this directory. The run reads this file when it resumes.",
        "",
        "## Answer",
        "",
      ].join("\n"));
      // The same halt the kill switch uses: one mechanism, one place to look.
      writeFileSync(join(host.rundir(), String(host.cfg().safety?.halt_file ?? "HALT")),
        `waiting for an operator answer: ${QUESTION_FILE}\n`);
      st.halted = true;
      host.save();
      pi.appendEntry("redcat_question", { question: params.question, why: params.why_now });
      return text([
        "The run is SUSPENDED. The question is in " + QUESTION_FILE + " and the HALT",
        "file is set, so no tool call runs until an operator clears it.",
        "",
        "Write the journal entry now — what you were about to do and why you stopped —",
        "because that is what the person reading the question needs in order to",
        "answer it.",
      ].join("\n"));
    },
  });

  /** An answer the operator left. Read on resume, so the run continues from the
   * decision rather than from the question. */
  pi.on("session_start", async (_e, ctx) => {
    const path = join(host.rundir(), QUESTION_FILE);
    if (!existsSync(path)) return undefined;
    const body = readFileSync(path, "utf8");
    const answer = /##\s*Answer\s*\n([\s\S]*)$/.exec(body)?.[1]?.trim();
    if (!answer) {
      ctx.ui?.notify?.(
        `redcat: ${QUESTION_FILE} is open and unanswered. The run is waiting.`, "warn");
      return undefined;
    }
    pi.appendEntry("redcat_answer", { answer });
    ctx.ui?.notify?.(`redcat: the operator answered — ${answer.slice(0, 200)}`, "info");
    // Keep the question with its answer, and get it out of the way so the next
    // one is not mistaken for this one.
    writeFileSync(join(host.rundir(), `answered-${Date.now()}-${QUESTION_FILE}`), body);
    unlinkSync(path);
    return undefined;
  });

  // Every command that reaches the network is checked against the declared way
  // out. BLOCK and not a warning: an OPSEC failure cannot be undone after the
  // packet, and there is no version of "more careful next time" that removes the
  // source address from the client's logs.
  pi.on("tool_call", async (event) => {
    const e = egressOf();
    if (e.route === "direct") return undefined;
    const t = event.toolName.toLowerCase();
    if (t !== "bash" && t !== "bg_start") return undefined;
    const cmd = String((event.input as any)?.command ?? "");
    if (!cmd) return undefined;
    const r = egress.checkCommand(e, cmd);
    if (r.ok) {
      if (!/proxychains|--prox|-x\s|ProxyCommand/.test(cmd)) direct += 1;
      return undefined;
    }
    pi.appendEntry("redcat_egress_block", { command: cmd, why: r.why });
    return {
      block: true,
      reason: [r.why, r.how ? `\n${r.how}` : ""].filter(Boolean).join("\n"),
    };
  });

  /** For the report. The client can check the path against their own logs, which
   * is worth more than a path we assert. */
  (host as any).egressReport = () => egress.forReport(egressOf(), direct, proxied);
}
