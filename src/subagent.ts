/** Exactly TWO sub-agents, and the runner they share.
 *
 * Multi-agent is neither good nor bad. It buys two specific things and costs
 * one, and this lineage has evidence for all three: redcat4 ran five
 * model-driven sidecars across two tmux sessions, four prompt files and two
 * jsonl streams, and the sentence that replaced them is "a losing solver could
 * ride through all of their one-way notes." THE COUNT WAS NOT THE DEFECT.
 * ONE-WAY WAS.
 *
 * So: two, split on CONTEXT and on INDEPENDENCE OF JUDGEMENT, never on task type.
 *
 *   THE VERIFIER. It BLOCKS. It is also the only sub-agent in this lineage with
 *   recorded evidence of value: on the measured run it returned REJECT on a
 *   negative result and was right.
 *
 *   THE DISTILLER. Compression, not parallelism. Its product is a clean
 *   orchestrator window -- a wall of scan output, decompilation or a log becomes
 *   the three facts in it, and the wall stays in the session where it can be
 *   re-read rather than in the context where it crowds out the board.
 *
 * NOT an agent per phase, and NOT a planner/worker split. Phases are the same gap
 * being narrowed, so splitting them hands the gap across a context boundary; a
 * planner/worker split is the same mistake with better names, because the board
 * and the gap would have to be re-derived in two places.
 *
 * pi has no sub-agent API: `ctx.newSession` and `ctx.fork` REPLACE the current
 * session and are documented as safe only in user-initiated commands. So a
 * sub-agent here is a model call with its own message list and its own tool
 * declarations, run through `modelRegistry.complete()`. That gives the two things
 * the argument asks for -- an isolated context and an independent judgement -- and
 * costs a loop this file owns.
 */

export interface SubTool {
  name: string;
  description: string;
  /** JSON Schema. TypeBox produces one, so a registered tool's schema can be
   * reused verbatim. */
  parameters: any;
  run: (args: Record<string, any>) => Promise<string>;
}

export interface RunOptions {
  /** the model to use, already resolved */
  model: any;
  /** registry with `complete(model, context, options)` */
  registry: any;
  systemPrompt: string;
  task: string;
  tools?: SubTool[];
  /** how many model calls the sub-agent may make. A sub-agent that loops is a
   * sub-agent that spends the engagement's budget on itself. */
  maxTurns?: number;
  /** called with each usage record, so the cost lands on the run rather than
   * disappearing. `kind: "subagent"` is what names it. */
  onUsage?: (usage: any) => void;
}

export interface RunResult {
  text: string;
  turns: number;
  toolCalls: Array<{ name: string; args: Record<string, any> }>;
  /** why it stopped: "answered", "turns" (hit the cap), or an error string */
  stopped: string;
}

function textOf(content: any): string {
  if (typeof content === "string") return content;
  return (content ?? [])
    .filter((b: any) => b?.type === "text" || typeof b?.text === "string")
    .map((b: any) => b.text ?? "")
    .join("\n")
    .trim();
}

function callsOf(content: any): any[] {
  return (content ?? []).filter((b: any) => b?.type === "toolCall");
}

/** Run a sub-agent to an answer.
 *
 * Fails SOFT: a sub-agent that cannot be reached returns its reason as the
 * answer, and the CALLER decides what that means. For the verifier the caller
 * fails closed; for the distiller it falls back to the wall of text, because a
 * compression that did not happen is not a wrong fact.
 */
export async function run(o: RunOptions): Promise<RunResult> {
  const tools = o.tools ?? [];
  const byName = new Map(tools.map((t) => [t.name, t]));
  const messages: any[] = [{ role: "user", content: o.task }];
  const toolCalls: RunResult["toolCalls"] = [];
  const max = Math.max(1, Number(o.maxTurns ?? 6));

  for (let turn = 1; turn <= max; turn++) {
    let answer: any;
    try {
      answer = await o.registry.complete(o.model, {
        systemPrompt: o.systemPrompt,
        messages,
        ...(tools.length > 0
          ? {
            tools: tools.map((t) => ({
              name: t.name, description: t.description, parameters: t.parameters,
            })),
          }
          : {}),
      });
    } catch (e) {
      return {
        text: `(sub-agent unreachable: ${(e as Error).message})`,
        turns: turn - 1, toolCalls, stopped: `error: ${(e as Error).message}`,
      };
    }
    if (answer?.usage) o.onUsage?.({ ...answer.usage, kind: "subagent" });
    messages.push({ role: "assistant", content: answer?.content ?? [] });

    const calls = callsOf(answer?.content);
    if (calls.length === 0) {
      return { text: textOf(answer?.content), turns: turn, toolCalls, stopped: "answered" };
    }
    for (const c of calls) {
      toolCalls.push({ name: c.name, args: c.arguments ?? {} });
      const tool = byName.get(c.name);
      let out: string;
      let isError = false;
      if (!tool) {
        out = `No tool named ${c.name}. You have: ${[...byName.keys()].join(", ") || "none"}.`;
        isError = true;
      } else {
        try {
          out = await tool.run(c.arguments ?? {});
        } catch (e) {
          out = `${c.name} failed: ${(e as Error).message}`;
          isError = true;
        }
      }
      messages.push({
        role: "toolResult",
        toolCallId: c.id,
        toolName: c.name,
        content: [{ type: "text", text: out.slice(0, 60_000) }],
        isError,
        timestamp: Date.now(),
      });
    }
  }
  // The cap is a result, not a crash: the last thing it said is still the answer
  // it had, and the caller is told the loop ran out rather than finished.
  return {
    text: textOf(messages.filter((m) => m.role === "assistant").pop()?.content) ||
      "(no answer before the turn cap)",
    turns: max,
    toolCalls,
    stopped: "turns",
  };
}

/** The distiller's prompt. Compression, and nothing else.
 *
 * The one rule it must not break: it may not INTERPRET. A distiller that decides
 * what matters is a second solver with less context, and the orchestrator would
 * be reasoning about a summary of the evidence rather than the evidence.
 */
export const DISTILLER = `You compress output. You do not interpret it, you do not
suggest what to do about it, and you do not decide what matters — those belong to
the agent that asked, which has the context you do not.

Given a wall of text, return the FACTS in it, in the fewest words that keep every
one of them:

  - identifiers exactly as written: hosts, ports, versions, paths, names, hashes
  - what the text says is TRUE, separately from what it says FAILED
  - anything that names a thing not asked about — an unexpected hostname, an
    internal address, a username format, a redirect target
  - the count of what you dropped, and what kind of thing it was

Never paraphrase an identifier. Never round a version. Never drop a line because
it looks routine: "nothing interesting" is a judgement, and it is not yours to
make. If the text is already short, say so and return it unchanged.`;

/** The verifier's prompt. It has tools and may go and look.
 *
 * Distinct from the critic (src/critic.ts), which reviews the POSITION from a
 * brief. The verifier checks ONE CLAIM against the artifact it rests on, and it
 * can read the artifact.
 */
export const VERIFIER = `You verify one claim against the evidence it rests on.
You have read-only tools and no context beyond this task, which is the point: you
see the artifact, not the story the agent told itself about it.

Answer in this shape and nothing else:

VERDICT: CONFIRMED | UNSUPPORTED | CONTRADICTED
BECAUSE: one or two sentences, quoting what you read.
MISSING: what would settle it, or the single word NONE.

  CONFIRMED     the evidence shows what the claim says it shows.
  UNSUPPORTED   the evidence is consistent with the claim and does not establish
                it. An exit code, a 200 response, or an absence of errors is
                UNSUPPORTED, never CONFIRMED.
  CONTRADICTED  the evidence says something else.

Read the artifact before you answer. A verdict from the claim's own wording is
not a verification, and an unexamined claim is what this exists to prevent.`;

export interface Verification {
  verdict: "CONFIRMED" | "UNSUPPORTED" | "CONTRADICTED" | "UNREADABLE";
  because: string;
  missing: string;
}

/** Parse the verifier. An unreadable answer is UNREADABLE, never CONFIRMED:
 * failing closed means a verifier that did not confirm did not confirm. */
export function parseVerification(text: string): Verification {
  const t = text ?? "";
  const v = /VERDICT:\s*(CONFIRMED|UNSUPPORTED|CONTRADICTED)/i.exec(t);
  if (!v) {
    return {
      verdict: "UNREADABLE",
      because: t.slice(0, 400).trim() || "(empty)",
      missing: "An answer in the required shape: VERDICT, BECAUSE, MISSING.",
    };
  }
  const b = /BECAUSE:\s*([\s\S]*?)(?:\nMISSING:|$)/i.exec(t);
  const m = /MISSING:\s*([\s\S]*)$/i.exec(t);
  return {
    verdict: v[1].toUpperCase() as Verification["verdict"],
    because: (b?.[1] ?? "").trim(),
    missing: (m?.[1] ?? "").trim() || "NONE",
  };
}
