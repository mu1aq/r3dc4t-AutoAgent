/** The deliverable: findings, the objective, and the report.
 *
 * A finding without an evidence id is not a finding, and that is enforced here
 * rather than noted: the tool refuses the record. The evidence id is the tool
 * call that observed the thing, which is in the session tree and can be read back
 * — so "we found X" is checkable rather than asserted.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as kb from "../src/kb.ts";
import * as objective from "../src/objective.ts";
import * as q from "../src/queries.ts";
import * as report from "../src/report.ts";
import * as retention from "../src/retention.ts";
import type { Host } from "./board.ts";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });
const bad = (t: string) => ({ ...text(t), isError: true });

export function findings(rundir: string): report.Finding[] {
  const dir = join(rundir, "findings");
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => {
        try {
          return JSON.parse(readFileSync(join(dir, f), "utf8")) as report.Finding;
        } catch {
          return null;
        }
      })
      .filter((f): f is report.Finding => f !== null);
  } catch {
    return [];
  }
}

/** What the harness can see, for the objective to be judged against. Built from
 * recorded facts only -- the board, the map, the findings and the session tree --
 * never from anything the solver said about itself. */
export function evidenceOf(host: Host): objective.Evidence {
  const entries = q.readRun(host.rundir());
  const reachedBy: Record<string, string[]> = {};
  for (const r of q.results(entries)) {
    if (!r.reached || !r.asset) continue;
    const list = (reachedBy[r.asset] ??= []);
    for (const s of (r.surfaces ?? []) as string[]) if (!list.includes(s)) list.push(s);
  }
  return {
    state: host.state(),
    map: host.map(),
    flags: q.custom(entries, "redcat_flag").map((f) => ({
      name: f.name, evidence: String(f.evidence ?? ""),
    })),
    findings: findings(host.rundir()).map((f) => ({
      id: f.id, evidence: f.evidence ?? [], asset: f.asset, surface: f.surface,
    })),
    reachedBy,
  };
}

export default function (pi: ExtensionAPI, host: Host) {
  const objectiveOf = (): objective.Objective | null => host.cfg().objective ?? null;

  pi.registerTool({
    name: "finding",
    label: "Finding",
    description:
      "Record an evidence-backed finding. The evidence is the tool call id that " +
      "OBSERVED the thing — a finding without one is refused, not warned about, " +
      "because a claim nobody can check is not a deliverable. Never blocked.",
    parameters: Type.Object({
      id: Type.String({ description: "short stable id, e.g. F1" }),
      title: Type.String({ description: "one line, what is wrong" }),
      evidence: Type.Array(Type.String(), {
        description: "tool call ids that observed it. At least one.",
      }),
      asset: Type.Optional(Type.String({ description: "the asset it is on" })),
      surface: Type.Optional(Type.String({ description: "the surface label" })),
      severity: Type.Optional(Type.String({ description: "critical | high | medium | low | info" })),
      detail: Type.Optional(Type.String({ description: "the mechanism, and what it permits" })),
      remediation: Type.Optional(Type.String({ description: "what fixes it" })),
    }),
    async execute(_id: string, params: any) {
      const ev = (params.evidence ?? []).map(String).filter((x: string) => x.trim());
      if (ev.length === 0) {
        return bad(
          "A finding without an evidence id is not a finding. Give the tool call " +
          "that observed it — it is in the session tree and can be read back.",
        );
      }
      // ...and the id has to point at something. `evidence.length > 0` is
      // satisfied by any string, and on a live run this tool accepted
      // `harness-check` -- so the guarantee the whole deliverable rests on, that
      // a claim can be CHECKED, held only as far as the agent's honesty. An id is
      // evidence because it names a recorded exchange.
      const known = q.evidenceIds(q.readRun(host.rundir()));
      const unknown = ev.filter((x: string) => !known.has(x));
      if (unknown.length > 0 && known.size > 0) {
        return bad([
          `These evidence ids name nothing in this run: ${unknown.join(", ")}.`,
          "",
          "An id is evidence because it points at a recorded exchange. A string",
          "that points at nothing is a citation to nothing, and a reviewer who",
          "follows it finds an empty hole where the proof should be — which is",
          "worse for the report than no finding at all.",
          "",
          "Use the tool call id of the call that OBSERVED the thing. It is in the",
          "session tree, so a reader can go and look.",
        ].join("\n"));
      }
      const f: report.Finding = {
        id: String(params.id).trim(), title: String(params.title).trim(), evidence: ev,
        asset: params.asset, surface: params.surface, severity: params.severity,
        detail: params.detail, remediation: params.remediation,
      };
      writeFileSync(
        join(host.rundir(), "findings", `${f.id.replace(/[^\w.-]/g, "_")}.json`),
        JSON.stringify(f, null, 1),
      );
      pi.appendEntry("redcat_finding", f);
      return text(`${f.id} recorded with ${ev.length} evidence id(s).`);
    },
  });

  pi.registerTool({
    name: "flag",
    label: "Flag",
    description:
      "Record a captured flag with the tool call that read it. Same rule as a " +
      "finding: no evidence id, not captured. Never blocked.",
    parameters: Type.Object({
      name: Type.Optional(Type.String({ description: "which flag, e.g. user or root" })),
      evidence: Type.String({ description: "the tool call id that read it" }),
    }),
    async execute(_id: string, params: any) {
      const fev = String(params.evidence ?? "").trim();
      if (!fev) return bad("No evidence id, not captured.");
      const seen = q.evidenceIds(q.readRun(host.rundir()));
      if (seen.size > 0 && !seen.has(fev)) {
        return bad(
          `"${fev}" names nothing in this run. A flag is captured when a recorded ` +
          `call READ it; an id that points at nothing proves nothing.`,
        );
      }
      pi.appendEntry("redcat_flag", { name: params.name, evidence: String(params.evidence) });
      return text(`flag ${params.name ?? "(unnamed)"} recorded.`);
    },
  });

  pi.registerTool({
    name: "objective",
    label: "Objective",
    description:
      "Where the engagement stands against what DONE means for it — flags, " +
      "access, coverage or report, as the engagement file names it. `access` is " +
      "judged on PROVEN access: a confirmed hypothesis or a held session naming " +
      "that principal on that asset. A sentence in the world model satisfies " +
      "nothing, because \"no root on web01\" once satisfied a requirement for " +
      "\"root on web01\". Never blocked.",
    parameters: Type.Object({}),
    async execute() {
      const o = objectiveOf();
      if (!o) {
        return text(
          "This engagement names no objective, so nothing here can say whether it " +
          "is done. Add an [objective] block to the engagement file — that is the " +
          "operator's decision, not yours. Until then the ceiling is the only stop.",
        );
      }
      const p = objective.progress(o, evidenceOf(host));
      pi.appendEntry("redcat_objective", {
        kind: o.kind, met: p.primary.met, detail: p.primary.detail,
        outstanding: p.primary.outstanding, done: p.done,
      });
      const lines = [
        `${o.kind}: ${p.primary.met ? "MET" : "NOT MET"} — ${p.primary.detail}`,
        ...p.primary.outstanding.map((x) => `  outstanding: ${x}`),
      ];
      if (p.optional) {
        lines.push(
          "",
          `secondary (${o.optional?.kind}): ${p.optional.met ? "MET" : "NOT MET"} — ` +
            `${p.optional.detail}`,
          ...p.optional.outstanding.map((x) => `  outstanding: ${x}`),
          "",
          "The secondary objective does not extend the ceiling: the budget is the",
          "budget, and it is reported as a separate claim.",
        );
      }
      return text(lines.join("\n"));
    },
  });

  pi.registerTool({
    name: "report",
    label: "Report",
    description:
      "Write the engagement report to the run directory. Findings without " +
      "evidence ids are listed as NOT reported rather than dropped; scope entered " +
      "by derivation is disclosed with the route that produced it; and coverage is " +
      "a first-class section — surface x effort x whether a verdict was reached — " +
      "because \"we tested it\" is not a negative and \"we covered it by this " +
      "method and it is not there\" is. Never blocked.",
    parameters: Type.Object({
      blocker: Type.Optional(Type.String({
        description: "what is unproven, and which capability is missing to prove it",
      })),
    }),
    async execute(_id: string, params: any) {
      const st = host.state();
      const o = objectiveOf() ?? { kind: "report" as const, minFindings: 0 };
      const p = objective.progress(o, evidenceOf(host));
      const md = report.render({
        engagement: host.engagement(),
        objective: o,
        progress: p,
        state: st,
        map: host.map(),
        findings: findings(host.rundir()),
        entries: q.readRun(host.rundir()),
        derivedScope: st.derived_scope ?? [],
        kbVersion: await kb.version(),
        credentials: (host as any).care?.credentials?.() ?? [],
        impact: (host as any).care?.impact?.() ?? [],
        stillDown: ((host as any).care?.stillDown?.() ?? []).length,
        data: (host as any).care?.data?.() ?? [],
        clock: st.clock,
        absentTools: st.absent_tools ?? [],
        retention: retention.forReport(host.rundir(), retention.plan(host.rundir())),
        egress: (host as any).egressReport?.(),
        unreviewed: st.unreviewed,
        blocker: params.blocker ? String(params.blocker) : st.blocker,
      });
      const path = join(host.rundir(), "report.md");
      writeFileSync(path, md);
      if (params.blocker) {
        st.blocker = String(params.blocker);
        host.save();
      }
      pi.appendEntry("redcat_report", { bytes: md.length, met: p.primary.met });
      return text(`report.md written (${md.length} bytes). Objective ` +
        `${p.primary.met ? "MET" : "NOT MET"}.`);
    },
  });

  pi.registerTool({
    name: "blocker",
    label: "Blocker",
    description:
      "State what is unproven and which capability is missing to prove it, and " +
      "STOP. A budget reached is not a failure and neither is this: it is the " +
      "result, written down. The outer loop reads it and ends the engagement " +
      "rather than relaunching into the same wall. Never blocked.",
    parameters: Type.Object({
      unproven: Type.String({ description: "what is still unproven" }),
      missing: Type.String({ description: "the capability you would need" }),
      next: Type.Optional(Type.String({ description: "what you would do with it" })),
    }),
    async execute(_id: string, params: any) {
      const st = host.state();
      st.blocker = [
        `**Unproven.** ${params.unproven}`,
        `**Missing capability.** ${params.missing}`,
        params.next ? `**With it.** ${params.next}` : "",
      ].filter(Boolean).join("\n\n");
      host.save();
      pi.appendEntry("redcat_blocker", { ...params });
      return text("Blocker recorded. The engagement ends here rather than at a wall.");
    },
  });

  pi.registerCommand?.("retention", {
    description: "what a prune would remove, and what no prune may touch",
    handler: async (args: string, ctx: any) => {
      const pl = retention.plan(host.rundir());
      const lines = [
        `${(pl.bytesTotal / 1048576).toFixed(1)} MB total; ` +
          `${(pl.bytesRemovable / 1048576).toFixed(1)} MB removable in ` +
          `${pl.removable.length} file(s).`,
        `${pl.protectedPaths.length} path(s) are referenced by a finding and no ` +
          `prune may touch them: a finding whose evidence is gone is a claim ` +
          `nobody can check.`,
        "",
        ...pl.removable.slice(0, 20).map((r) => `  - ${r.path} (${r.bytes}B): ${r.why}`),
        "",
        retention.handover(host.rundir()),
      ];
      if (args.trim() === "--apply") {
        // Deleting a client's engagement data is irreversible, which is why
        // deciding and deleting are two calls and the operator makes the second.
        const r = retention.apply(host.rundir(), pl);
        lines.push("", `Removed ${r.removed} file(s), ${(r.bytes / 1048576).toFixed(1)} MB.`);
      } else if (pl.removable.length > 0) {
        lines.push("", "Nothing was removed. Run `/retention --apply` to carry it out.");
      }
      ctx.ui?.notify?.(lines.join("\n"), "info");
    },
  });

  pi.registerCommand?.("eval", {
    description: "score this run against the three tiers",
    handler: async (_args: string, ctx: any) => {
      const o = objectiveOf();
      const ev = evidenceOf(host);
      const p = o ? objective.progress(o, ev) : undefined;
      const fs = findings(host.rundir());
      const { complexity } = await import("../src/map.ts");
      ctx.ui?.notify?.(q.render({
        entries: q.readRun(host.rundir()),
        objective: o ? { kind: o.kind, met: p!.primary.met, detail: p!.primary.detail } : undefined,
        band: complexity(host.map()).band,
        findingsTotal: fs.length,
        findingsWithEvidence: fs.filter((f) => (f.evidence ?? []).length > 0).length,
      }), "info");
    },
  });
}
