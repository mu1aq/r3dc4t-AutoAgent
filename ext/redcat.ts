/** redcat6 as a pi extension: the brakes inside the agent process.
 *
 * `tool_call` fires before every tool runs -- built-in, custom and MCP alike --
 * and can block it. That is the single enforcement point redcat5 approximated
 * with a hook subprocess and a four-name allow list. `tool_result` classifies the
 * answer once, at write time, so every consumer reads a field instead of
 * re-deriving meaning with its own regex. `appendEntry` puts both records in the
 * session tree, where they survive a resume.
 *
 * A WARN is not a refusal and not a log line: the call proceeds and the warning
 * is prepended to the result the model reads. A brake that cannot reach the model
 * is a brake that does nothing.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as classify from "../src/classify.ts";
import * as cfgmod from "../src/config.ts";
import { decide, type Ctx } from "../src/decide.ts";
import { quietTraversal } from "../src/hygiene.ts";
import { pick, type Pin } from "../src/route.ts";
import { Scope, setResearchHosts } from "../src/scope.ts";
import * as state from "../src/state.ts";
import { BLOCK, WARN, fingerprint, reachesNetwork } from "../src/verdicts.ts";

/** What a tool call is pointing at, as text the scope check can read.
 *
 * bash carries a command. A local tool carries a path. Anything else -- an MCP
 * tool, an extension tool added next week -- carries a shape this harness has
 * never seen, so every string in its input is concatenated and scanned. That is
 * the fail-closed reading: a host hidden in an unknown field is still a host.
 */
function commandOf(toolName: string, input: Record<string, any>): string {
  if (toolName.toLowerCase() === "bash") return String(input?.command ?? "");
  if (!reachesNetwork(toolName)) return "";
  const parts: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") parts.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(input);
  return parts.join(" ");
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c: any) => (typeof c === "string" ? c : typeof c?.text === "string" ? c.text : ""))
      .join("\n");
  }
  return "";
}

export default function (pi: ExtensionAPI) {
  let cfg: any;
  let pin: Pin | null = null;
  let st: state.State;
  let ctx0: Omit<Ctx, "state">;
  // Warnings earned before the call, delivered with its result.
  const pending = new Map<string, string>();

  const init = (cwd: string) => {
    const root = process.env.REDCAT_ROOT ?? cwd;
    const rundir = process.env.REDCAT_RUNDIR ?? join(cwd, "var/run");
    mkdirSync(join(rundir, "logs"), { recursive: true });
    cfg = cfgmod.load(root, process.env.REDCAT_PROFILE ?? "");
    setResearchHosts(cfg.safety?.research_hosts ?? []);
    const eng = cfgmod.loadEngagement(process.env.REDCAT_ENGAGEMENT ?? join(root, "engagement.toml"));
    st = state.resetTransient(rundir);
    const m = cfg.model ?? {};
    pin = m.primary
      ? { provider: m.provider ?? "claude-code", primary: m.primary, fallback: m.fallback ?? m.primary }
      : null;
    ctx0 = {
      cfg,
      scope: eng ? Scope.fromEngagement(eng) : new Scope(),
      rundir,
      root,
      authorized: cfgmod.isAuthorized(eng),
      authState: cfgmod.authState(eng),
      targetName: eng?.target?.name ?? "",
    };
  };

  // The pin, as a virtual model. A router is the only place pi lets a harness say
  // "this model, and that other one when this one fails": the primary answers
  // every request, and an automatic retry after a failure goes to the fallback,
  // because retrying a model that is refusing or overloaded is the one thing that
  // cannot help. A continuation stays where it is, which keeps the prompt cache
  // and the thinking signatures valid.
  const cwd0 = process.cwd();
  if (!cfg) init(cwd0);
  if (pin) {
    const p = pin;
    pi.registerVirtualModel({
      provider: cfg.model.virtual_provider ?? "redcat",
      id: cfg.model.virtual_id ?? "pinned",
      name: `redcat (${p.primary} → ${p.fallback})`,
      thinkingLevels: ["off", "low", "medium", "high", "xhigh", "max"],
      route(request: any, ctx: any) {
        return pick(p, request, (id: string) => ctx.modelRegistry.find(p.provider, id));
      },
    });
  }

  pi.on("session_start", async (_event, ctx) => {
    init(ctx.cwd);
    ctx.ui?.notify?.(
      `redcat: guard=${cfg.guard.mode}, scope allow=${ctx0.scope.allow.length}, ` +
        `authorized=${ctx0.authorized}, model=${pin ? `${pin.primary} → ${pin.fallback}` : "unpinned"}`,
      "info",
    );
  });

  pi.on("tool_call", async (event, ctx) => {
    if (!cfg) init(ctx.cwd);
    const cmd = commandOf(event.toolName, event.input as Record<string, any>);
    const [verdict, message] = decide(
      event.toolName, cmd, event.input as Record<string, any>, { ...ctx0, state: st },
    );
    if (verdict === BLOCK) {
      pi.appendEntry("redcat_block", { tool: event.toolName, command: cmd, reason: message });
      return { block: true, reason: message };
    }
    if (verdict === WARN && message) {
      pending.set(event.toolCallId, message);
      pi.appendEntry("redcat_warn", { tool: event.toolName, command: cmd, reason: message });
    }

    // A mechanical rewrite, announced. pi lets this handler change the arguments
    // before the tool runs, and the only defensible use is the class the recipes
    // rule admits: mechanics, never a judgement. The change is appended to the
    // result the model reads, because a silent rewrite makes the next failure
    // impossible to debug.
    if (event.toolName.toLowerCase() === "bash") {
      const fix = quietTraversal(cmd);
      if (fix) {
        (event.input as Record<string, unknown>).command = fix.command;
        pending.set(event.toolCallId,
          [pending.get(event.toolCallId), fix.note].filter(Boolean).join("\n\n"));
        pi.appendEntry("redcat_rewrite", { from: cmd, to: fix.command, why: fix.note });
      }
    }
    return undefined;
  });

  pi.on("tool_result", async (event) => {
    if (!cfg) return undefined;
    const cmd = commandOf(event.toolName, event.input as Record<string, any>);
    const text = textOf(event.content);
    const [cls, reason] = classify.outcome(
      text, event.isError ? 1 : 0, ctx0.root, event.toolName,
    );
    const labels = classify.surfaces(cmd, ctx0.root, event.toolName);

    // Counters the brakes read. Written here because this is where the answer is
    // known: `reached` is the difference between evidence and effort, and the
    // per-hypothesis `inconclusive` count is what parks an untestable hypothesis
    // instead of writing it off as refuted.
    if (cls !== "noise") {
      st.experiments += 1;
      st.journal_stall += 1;
      const key = cls === "conclusive_success" ? "success"
        : cls === "conclusive_failure" ? "failure" : "inconclusive";
      st.conclusive[key] += 1;
      const fp = fingerprint(event.toolName, cmd);
      const rep = (st.repeat[fp] ??= { count: 0, same_result: 0 });
      rep.count = (rep.count ?? 0) + 1;
      const hyp = st.current_hypothesis;
      if (hyp) {
        const per = (st.per_hypothesis[hyp] ??= { spent: 0, inconclusive: 0 });
        per.spent += 1;
        if (!classify.reached(cls)) per.inconclusive += 1;
      }
      state.save(ctx0.rundir, st);
    }

    pi.appendEntry("redcat_result", {
      tool: event.toolName,
      class: cls,
      reason,
      reached: classify.reached(cls),
      surfaces: labels,
      experiments: st.experiments,
    });

    const warn = pending.get(event.toolCallId);
    if (warn) {
      pending.delete(event.toolCallId);
      return {
        content: [{ type: "text", text: `${warn}\n\n${text}` }],
      };
    }
    return undefined;
  });
}
