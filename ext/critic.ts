/** The critic, in-process.
 *
 * redcat4 ran its reviewers as tmux sidecars reading two jsonl streams; redcat5
 * ran one as a subprocess. Neither needed to: `ctx.modelRegistry.complete()`
 * makes a model call from inside the agent process, on the same pinned model, and
 * `appendUsage` records what it cost against the run rather than losing it.
 *
 * The debate it opens is BLOCKING. `decide()` has enforced `state.debate` since
 * it was ported -- reads, memory writes and board transitions stay allowed and
 * nothing else runs -- and until this file there was nothing on the other end of
 * it. An observer that cannot block is one a losing run walks past, and redcat4's
 * own notes say so: "a losing solver could ride through all of their one-way
 * notes."
 *
 * The solver clears it by answering. The harness decides whether the answer is an
 * answer: anything that reads or writes memory is allowed through while the
 * debate is open, so the solver can go and look before it replies.
 */
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as critic from "../src/critic.ts";
import * as board from "../src/board.ts";
import * as q from "../src/queries.ts";
import { HARNESS_TOOLS } from "../src/verdicts.ts";
import type { Host } from "./board.ts";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });

export default function (pi: ExtensionAPI, host: Host) {
  /** The critic runs on the same pinned model as the solver. A split generation
   * between a solver and its critic is exactly what a pin exists to prevent. */
  const askCritic = async (ctx: any, brief: string): Promise<string> => {
    const m = host.cfg().model ?? {};
    const model = ctx.modelRegistry?.find(m.provider ?? "claude-code", m.primary) ??
      ctx.modelRegistry?.find(m.provider ?? "claude-code", m.fallback);
    if (!model) throw new Error(`no model: ${m.provider}/${m.primary}`);
    const answer = await ctx.modelRegistry.complete(model, {
      systemPrompt: critic.SYSTEM,
      messages: [{ role: "user", content: brief }],
    });
    const content = answer?.content;
    const out = typeof content === "string"
      ? content
      : (content ?? []).map((b: any) => (typeof b?.text === "string" ? b.text : "")).join("\n");
    if (answer?.usage) {
      // Recorded against the run, with its source named, or the critic's cost
      // disappears from the engagement's figure entirely.
      pi.appendUsage?.({ ...answer.usage, kind: "critic", note: "review" } as any);
    }
    return out;
  };

  /** One review. Returns the line to show, and leaves the debate open on
   * anything but AGREE. */
  const review = async (ctx: any, trigger: critic.Trigger): Promise<string> => {
    const st = host.state();
    const cfg = host.cfg().critic ?? {};
    const entries = q.readRun(host.rundir());
    const brief = critic.brief(st, entries, trigger);
    let answer: string;
    try {
      answer = await askCritic(ctx, brief);
    } catch (e) {
      const note = critic.noteFailure(st, cfg, (e as Error).message);
      host.save();
      if (note) {
        st.unreviewed = note;
        // Fail CLOSED. On a client engagement an unreviewed claim becomes a
        // sentence in a document, so the strict reading is the right one -- and
        // the operator chose which.
        if (cfg.halt_on_fail ?? false) st.halted = true;
        host.save();
        pi.appendEntry("redcat_critic", { failed: true, note, halted: st.halted });
        return `[critic] ${note}${st.halted ? " The run is HALTED." : ""}`;
      }
      return `[critic] call failed (${(e as Error).message}); ` +
        `${Number(st.critic?.failures ?? 0)} in a row.`;
    }

    const r = critic.parse(answer);
    critic.noteSuccess(st, Date.now(), r);
    if (r.verdict !== "AGREE") critic.openDebate(st, trigger, r);
    host.save();
    pi.appendEntry("redcat_critic", {
      trigger: trigger.why, verdict: r.verdict, because: r.because, ask: r.ask,
    });
    if (r.verdict === "AGREE") {
      return `[critic] AGREE — ${r.because}`;
    }
    return [
      `[critic] ${r.verdict} (round ${st.debate.round})`,
      r.because,
      "",
      r.ask,
      "",
      "Target actions are blocked until you answer. Reading, searching and writing",
      "memory are not: go and look before you reply if that is what it takes.",
    ].join("\n");
  };

  // The TIMER, checked on every tool result. Not a background thread: the agent
  // process is the only writer of state, and a second writer would bring back the
  // file lock this project removed with the watcher processes that needed it.
  pi.on("tool_result", async (event, ctx) => {
    const st = host.state();
    if (st.debate?.open || st.halted) return undefined;
    // Never tick on the harness's own bookkeeping. Measured live: answering the
    // critic immediately triggered the next review, because the answer is itself
    // a tool result. A review of the act of answering a review is a loop.
    if (HARNESS_TOOLS.has(event.toolName.toLowerCase())) return undefined;
    const cfg = host.cfg().critic ?? {};
    if ((cfg.enabled ?? true) === false) return undefined;
    const entries = q.readRun(host.rundir());
    const trigger = critic.due(st, cfg, entries, Date.now(), board.stagnation(st));
    if (!trigger) return undefined;
    const line = await review(ctx, trigger);
    return { content: [{ type: "text" as const, text: line }] } as any;
  });

  pi.registerTool({
    name: "answer_critic",
    label: "Answer the critic",
    description:
      "Close an open debate by answering it. Give the evidence, or say what you " +
      "are changing. The critic may be wrong and an evidence-backed rebuttal is a " +
      "legitimate answer — but 'I disagree' without evidence is not, and the " +
      "debate stays open. Never blocked.",
    parameters: Type.Object({
      answer: Type.String({ description: "the evidence, or what you are changing and why" }),
      evidence: Type.Optional(Type.Array(Type.String(), {
        description: "tool call ids that support it",
      })),
    }),
    async execute(_id: string, params: any) {
      const st = host.state();
      if (!st.debate?.open) return text("No debate is open.");
      const answer = String(params.answer ?? "").trim();
      if (answer.length < 20) {
        return {
          ...text(
            "That is not an answer. The debate stays open. Name the evidence you " +
            "read, or say what you are changing about the position.",
          ),
          isError: true,
        };
      }
      critic.closeDebate(st);
      host.save();
      pi.appendEntry("redcat_debate_closed", {
        answer, evidence: params.evidence ?? [],
      });
      return text(
        `Debate closed.${(params.evidence ?? []).length === 0
          ? " No evidence ids given, which is recorded: an answer nobody can check" +
            " is still an answer somebody made."
          : ""}`,
      );
    },
  });

  pi.registerCommand?.("critic", {
    description: "run the critic now, whatever the timer says",
    handler: async (_args: string, ctx: any) => {
      const line = await review(ctx, { why: "timer", detail: "Asked for by the operator." });
      ctx.ui?.notify?.(line, "info");
    },
  });
}
