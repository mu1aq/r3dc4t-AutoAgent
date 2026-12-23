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
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { parse as parseToml } from "smol-toml";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import registerBoard from "./board.ts";
import registerChannel, { CHANNEL_TOOLS, addressOf, channels } from "./channel.ts";
import registerCritic from "./critic.ts";
import registerDeliver from "./deliver.ts";
import registerAgents from "./agents.ts";
import registerCare from "./care.ts";
import registerEgress from "./egress.ts";
import * as classify from "../src/classify.ts";
import * as cloud from "../src/cloud.ts";
import * as coverage from "../src/coverage.ts";
import * as dialect from "../src/dialect.ts";
import * as cfgmod from "../src/config.ts";
import { decide, type Ctx } from "../src/decide.ts";
import { quietTraversal } from "../src/hygiene.ts";
import * as inv from "../src/inventory.ts";
import * as mapmod from "../src/map.ts";
import * as objectivemod from "../src/objective.ts";
import { capabilities, declared } from "../src/provider.ts";
import { countBurst } from "../src/pacing.ts";
import { pick, type Pin } from "../src/route.ts";
import * as rundir from "../src/rundir.ts";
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
  // `bg_start` runs a command that reaches the target exactly as `bash` does, so
  // the gate reads it the same way. A background shell outside the gate would be
  // the TARGET_TOOLS hole again, reopened by a new tool.
  const t = toolName.toLowerCase();
  if (t === "bash" || t === "bg_start") return String(input?.command ?? "");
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

/** What the SCOPE gate reads.
 *
 * For a channel tool the destination is the channel, not the command string: a
 * command run on a foothold reaches the foothold and whatever it can see, and
 * the command text says nothing about either. The channel's own address is put
 * in front of the gate as a literal, because that is how the gate already works
 * -- it reads a command for the hosts it names -- and because penelope bound that
 * address AT CONNECTION TIME rather than parsing it out of a prompt.
 */
function scoped(toolName: string, input: Record<string, any>): string {
  const cmd = commandOf(toolName, input);
  if (!CHANNEL_TOOLS.has(toolName.toLowerCase())) return cmd;
  const addr = addressOf(String(input?.session ?? ""));
  return addr ? `${addr} ${cmd}` : cmd;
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
  let gmap: mapmod.Map;
  let eng0: any = {};
  let ctx0: Omit<Ctx, "state">;
  // Warnings earned before the call, delivered with its result.
  const pending = new Map<string, string>();
  // Tool calls in flight. Parallelism is the cheapest wall clock there is to
  // recover and nothing measured it: on the run that prompted the serial nudge
  // the tunnel was idle 86% of the time. Counted rather than inferred from
  // timestamps, because two calls in the same second are not necessarily
  // concurrent and two seconds apart does not mean they were not.
  const inflight = new Set<string>();

  const init = (cwd: string) => {
    const root = process.env.REDCAT_ROOT ?? cwd;
    cfg = cfgmod.load(root, process.env.REDCAT_PROFILE ?? "");
    setResearchHosts(cfg.safety?.research_hosts ?? []);
    const eng = cfgmod.loadEngagement(
      process.env.REDCAT_ENGAGEMENT ?? join(root, "engagement.toml"),
    );
    // ONE directory per run, named from the ENGAGEMENT and never per target: one
    // board, one budget and one map serve the whole network. Created before
    // anything else happens, because everything else writes into it.
    const dir = process.env.REDCAT_RUNDIR ??
      rundir.pathOf(root, eng?.client || eng?.target?.name || "unnamed");
    for (const d of rundir.DIRS) mkdirSync(join(dir, d), { recursive: true });
    rundir.useTmp(dir);
    st = state.resetTransient(dir);
    // What this host's clock was. The window is enforced against it, and a wrong
    // clock either blocks a legitimate run or authorises an illegitimate one --
    // both of which look like a correct run from inside. Nothing here can fix
    // one; recording what the run TRUSTED is what a later dispute can read.
    try {
      st.clock = cfgmod.clockSource((c, a) => execFileSync(c, a, {
        encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"],
      }));
    } catch {
      st.clock = { now: new Date().toISOString(), timezone: "unknown", synchronised: "unknown", how: "none" };
    }
    // The capability inventory, GENERATED from the machine. Never by running the
    // tools -- `penelope --help` with a pipe on stdin raises a termios error from
    // module level and reports the tool absent while it works perfectly.
    const cap = capabilities(
      declared(root, (f) => parseToml(readFileSync(f, "utf8"))),
      // Resolved on PATH, never executed: `penelope --help` with a pipe on stdin
      // raises a termios error from module level and reports the tool absent
      // while it works perfectly.
      (name) => {
        try {
          execFileSync("sh", ["-lc", `command -v ${JSON.stringify(name)}`], {
            stdio: ["ignore", "ignore", "ignore"], timeout: 4000,
          });
          return true;
        } catch {
          return false;
        }
      },
    );
    st.absent_tools = cap.absent;
    gmap = mapmod.load(dir);
    const m = cfg.model ?? {};
    pin = m.primary
      ? { provider: m.provider ?? "claude-code", primary: m.primary, fallback: m.fallback ?? m.primary }
      : null;
    // The engagement's own objective, MERGED into the frozen config. redcat5
    // wrote an [objective] block into the engagement file and never merged it,
    // so the agent and the launcher's stop condition read different objectives
    // and `require`, `require_access` and `min_findings` were silently discarded.
    cfg.objective = objectivemod.fromEngagement(eng);
    eng0 = eng ?? {};
    ctx0 = {
      cfg,
      scope: eng ? Scope.fromEngagement(eng) : new Scope(),
      cloudScope: cloud.CloudScope.fromEngagement(eng),
      rundir: dir,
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

  // The board, the gap and the inventory. Registered here, with the harness's own
  // state object passed in: two writers to one state file is the lock this
  // project removed with the watcher processes that needed it.
  const host = {
    rundir: () => ctx0.rundir,
    cfg: () => cfg,
    engagement: () => eng0,
    scope: () => ({ allow: [...ctx0.scope.allow], deny: [...ctx0.scope.deny] }),
    channelHome: () => rundir.channelHome(ctx0.rundir),
    state: () => st,
    map: () => gmap,
    save: () => state.save(ctx0.rundir, st),
    saveMap: () => mapmod.save(ctx0.rundir, gmap),
  };
  registerBoard(pi, host);
  registerChannel(pi, host);
  registerCritic(pi, host);
  registerDeliver(pi, host);
  registerAgents(pi, host);
  registerCare(pi, host);
  registerEgress(pi, host);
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
    const left = cfgmod.windowRemaining(eng0);
    ctx.ui?.notify?.(
      `redcat: guard=${cfg.guard.mode}, scope allow=${ctx0.scope.allow.length}, ` +
        `authorized=${ctx0.authorized}, model=${pin ? `${pin.primary} → ${pin.fallback}` : "unpinned"}` +
        (left !== null ? `, window closes in ${left} min` : ""),
      "info",
    );
  });

  pi.on("tool_call", async (event, ctx) => {
    if (!cfg) init(ctx.cwd);
    const cmd = scoped(event.toolName, event.input as Record<string, any>);
    const [verdict, message] = decide(
      event.toolName, cmd, event.input as Record<string, any>, { ...ctx0, state: st },
    );
    if (verdict === BLOCK) {
      pi.appendEntry("redcat_block", { tool: event.toolName, command: cmd, reason: message });
      return { block: true, reason: message };
    }
    inflight.add(event.toolCallId);
    // The window closing MID-RUN is a state, not a crash. Past it `decide()`
    // blocks every target action, which is correct and is also the worst way to
    // find out -- one tool call at a time, with no chance to write the report
    // from what is already recorded. This is how the run finds out early.
    const left = cfgmod.windowRemaining(eng0);
    if (left !== null && left <= Number(cfg.safety?.window_warn_min ?? 30)) {
      pending.set(event.toolCallId, [
        pending.get(event.toolCallId),
        `[authorization] THE ENGAGEMENT WINDOW CLOSES IN ${left} MINUTES. Past it ` +
        `every target action is blocked, and it is not negotiable: past the window ` +
        `it is no longer authorised testing. Finish what is in flight, write the ` +
        `journal, and call \`report\` — the deliverable is written from what is ` +
        `already recorded, not from what you were about to do.`,
      ].filter(Boolean).join("\n\n"));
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
    // The dialect of the channel this ran on. A classify rule that fires in the
    // wrong dialect produces a wrong NUMBER, which is worse than no number --
    // and `unknown` means every rule is tried, which is the breadth reading.
    const chan = channels.get(String((event.input as any)?.session ?? ""));
    const dial = chan?.dialect ?? dialect.ATTACK_HOST.dialect;
    const text = textOf(event.content);
    const [cls, reason] = classify.outcome(
      text, event.isError ? 1 : 0, ctx0.root, event.toolName, dial,
    );
    const labels = classify.surfaces(cmd, ctx0.root, event.toolName);

    const tactic = classify.tactic(labels, ctx0.root);
    // For a channel tool the asset is the channel's, not whatever the command
    // text mentions: a command run ON a foothold reaches that foothold.
    const target = chan?.session.ip || classify.targetKey(cmd);
    const got = classify.reached(cls);

    // Counters the brakes read. Written here because this is where the answer is
    // known: `reached` is the difference between evidence and effort, and the
    // per-hypothesis `inconclusive` count is what parks an untestable hypothesis
    // instead of writing it off as refuted.
    let fresh = false;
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
        if (!got) per.inconclusive += 1;
      }
      countBurst(st, target, Number(cfg.guard?.burst_window_s ?? 60));
      // What this run has BILLED the client. The burst counter measures requests
      // and a log scan is billed per byte, so they are different numbers.
      const billed = cloud.cost(cmd).weight;
      if (billed > 0) st.cloud_spend = Number(st.cloud_spend ?? 0) + billed;
      // A research host is NOT an asset. Reading a vendor's advisory would
      // otherwise put docs.example.com on the map, and the map is what
      // complexity is counted from -- so looking something up would have earned
      // a bigger attempt budget. Same reasoning as `isResearch` keeping a
      // lookup out of `experiments`.
      const engagement = !labels.includes("research") && !labels.includes("local");
      const assetId = engagement && target ? mapmod.seen(gmap, target, st.experiments) : "";
      coverage.record(st, labels, tactic, got, assetId, gmap);
      // Per-asset effort. A run can spend its whole budget on one host of twenty
      // and no counter notices -- and a MERGE moves this with it, or the next
      // decision is made on a number wrong by a factor of two.
      if (assetId) {
        gmap.assets[assetId].spent += 1;
        // OBSERVED complexity, which `pacing.budget()` has scaled on since it was
        // ported while nothing wrote it -- so every budget has scaled at `medium`,
        // on a single web host and a five-host two-domain forest alike.
        st.complexity = { band: mapmod.complexity(gmap).band };
        mapmod.save(ctx0.rundir, gmap);
      }
      // Saturation, which is what the inventory gate reads instead of a count.
      fresh = inv.newFact(st, labels, target, got);
      inv.observe(st, fresh, Number(cfg.budget?.saturation_window ?? 6));
      // An OBSERVED row, projected from the log. The evidence id is the tool call,
      // which is what the session tree stores it under. It carries no
      // `unexplored`: only the agent knows what it has not tried, which is why
      // that column is the one the gate waits for.
      if (got && target) {
        const row: inv.Row = {
          asset: target,
          function: `${reason} (${labels.join(", ")})`,
          evidence: event.toolCallId,
          kind: "observed",
          at: st.experiments,
        };
        inv.record(ctx0.rundir, row);
        inv.mirror(st, row);
      }
      state.save(ctx0.rundir, st);
    }

    // The last classified result, for the observers in ext/care.ts: the outage
    // signal is `reached` plus the classifier's reason, and both are decided here.
    (pi as any).__redcatLastResult = {
      asset: target, surfaces: labels, reached: got, reason, class: cls,
    };

    pi.appendEntry("redcat_result", {
      tool: event.toolName,
      class: cls,
      reason,
      reached: got,
      dialect: dial,
      asset: target,
      // The field the inventory gate reads: is this an observation or an attack?
      // Initial Access existed only as the TECHNIQUE that achieved it, so the
      // question had nothing to read.
      tactic,
      surfaces: labels,
      new_fact: fresh,
      experiments: st.experiments,
      inflight: inflight.size,
    });
    inflight.delete(event.toolCallId);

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
