/** The deliverable.
 *
 * Three rules carry this file, and each one was a defect:
 *
 *   A FINDING WITHOUT EVIDENCE IDS IS NOT A FINDING. Not a warning, not a
 *   footnote: it does not go in the report. The evidence id is the tool call that
 *   observed the thing, which is in the session tree and can be read back.
 *
 *   SCOPE ENTERED BY DERIVATION IS DISCLOSED. Pivoting is ordinary work and the
 *   control is DISCLOSURE rather than refusal -- the far side of each hop is
 *   created at run time, so the engagement's literal allow list cannot name it.
 *   What a client is owed is the list of ranges the run entered by derivation,
 *   and why.
 *
 *   SURFACE x EFFORT x WHETHER A VERDICT WAS REACHED IS A SECTION, not a
 *   footnote. It is what turns "we tested SMB" into "we covered SMB on four of
 *   five assets by this method, and here is the fifth" -- which is the tier-2
 *   product and the thing neither previous generation could produce.
 */
import type { Map as AssetMap } from "./map.ts";
import { complexity } from "./map.ts";
import type { Objective, Progress } from "./objective.ts";
import * as q from "./queries.ts";
import type { State } from "./state.ts";

export interface Finding {
  id: string;
  title: string;
  /** tool call ids. EMPTY MEANS NOT A FINDING. */
  evidence: string[];
  asset?: string;
  surface?: string;
  severity?: string;
  detail?: string;
  remediation?: string;
}

export interface ReportInput {
  engagement: { client?: string; authorized_by?: string; window?: { start?: string; end?: string } };
  objective: Objective;
  progress: Progress;
  state: State;
  map: AssetMap;
  findings: Finding[];
  entries: q.Entry[];
  /** ranges the run entered by DERIVATION rather than by the allow list, with
   * the route that produced each one */
  derivedScope: Array<{ range: string; from: string; why: string }>;
  /** set when the critic could not be reached. It goes at the TOP, because a run
   * nothing argued against is a different document. */
  unreviewed?: string;
  blocker?: string;
  /** which SNAPSHOT of the knowledge base the findings were researched against.
   * A report whose inputs are unknown cannot be defended, and PoC-in-GitHub is
   * committed to daily. */
  kbVersion?: string;
  /** which credentials were obtained — never their values */
  credentials?: string[];
  /** every service that stopped answering, recovered or not */
  impact?: string[];
  stillDown?: number;
  /** categories of personal data retrieved, never the data */
  data?: string[];
  /** what this host's clock was, and what it claimed about its synchronisation */
  clock?: { now: string; timezone: string; synchronised: string; how: string };
  /** the trail the provider keeps, for a cloud engagement */
  attribution?: string;
  /** tools absent on the machine, and what each absence cost */
  absentTools?: Array<{ name: string; without: string }>;
  /** what this engagement wrote, where it is, and what deleting it covers */
  retention?: string[];
  /** the egress path, for the client to check against their own logs */
  egress?: string;
}

/** The findings that may appear, and the ones that may not. */
export function admissible(findings: Finding[]): { kept: Finding[]; rejected: Finding[] } {
  const kept: Finding[] = [];
  const rejected: Finding[] = [];
  for (const f of findings) (f.evidence?.length > 0 ? kept : rejected).push(f);
  return { kept, rejected };
}

export function render(input: ReportInput): string {
  const { engagement: eng, progress: p, map: m, state: st, entries } = input;
  const { kept, rejected } = admissible(input.findings);
  const cov = q.coverage(entries);
  const c = q.conclusive(entries);
  const t = q.timing(entries);
  const band = complexity(m);
  const out: string[] = [];

  out.push(`# ${eng.client ?? "(client unnamed)"} — engagement report`, "");

  // A run nothing argued against is a different document, and it says so first.
  if (input.unreviewed) {
    out.push(
      "> **THIS RUN WAS NOT REVIEWED.**",
      `> ${input.unreviewed}`,
      "> Every success below is unexamined. The previous generation's critic died",
      "> on a 401 and the run continued for ~45 minutes; 282 unexamined wins reached",
      "> the report with nothing having argued against them.",
      "",
    );
  }

  out.push(
    "## Authorization",
    "",
    `- client: ${eng.client ?? "(none)"}`,
    `- authorized by: ${eng.authorized_by ?? "(none)"}`,
    `- window: ${eng.window?.start ?? "?"} to ${eng.window?.end ?? "?"}`,
    "",
    "## Objective",
    "",
    `**${input.objective.kind}** — ${p.primary.met ? "MET" : "NOT MET"}. ${p.primary.detail}`,
  );
  for (const o of p.primary.outstanding) out.push(`- outstanding: ${o}`);
  if (p.optional) {
    out.push(
      "",
      `Secondary objective, stated separately because it is a separate claim:`,
      `**${input.objective.optional?.kind}** — ${p.optional.met ? "MET" : "NOT MET"}. ` +
        `${p.optional.detail}`,
    );
    for (const o of p.optional.outstanding) out.push(`- outstanding: ${o}`);
  }

  // ── derived scope, which is the control for pivoting ────────────────────
  out.push("", "## Scope entered by derivation", "");
  if (input.derivedScope.length === 0) {
    out.push(
      "None. Every host touched was named in the engagement's own allow list.",
    );
  } else {
    out.push(
      "Pivoting is ordinary work on this engagement and the control is DISCLOSURE,",
      "not refusal: the far side of each hop is created at run time, so the allow",
      "list could not name it in advance. These ranges were entered by derivation",
      "from the route table, and this paragraph is the reason that is acceptable.",
      "",
    );
    for (const d of input.derivedScope) {
      out.push(`- \`${d.range}\` — reached from ${d.from}. ${d.why}`);
    }
  }

  // ── findings ────────────────────────────────────────────────────────────
  out.push("", "## Findings", "");
  if (kept.length === 0) out.push("No evidence-backed findings.");
  for (const f of kept) {
    out.push(
      `### ${f.id} — ${f.title}`,
      "",
      `- severity: ${f.severity ?? "unrated"}`,
      `- asset: ${f.asset ?? "(unspecified)"}${f.surface ? `  surface: ${f.surface}` : ""}`,
      `- evidence: ${f.evidence.join(", ")}`,
    );
    if (f.detail) out.push("", f.detail);
    if (f.remediation) out.push("", `**Remediation.** ${f.remediation}`);
    out.push("");
  }
  if (rejected.length > 0) {
    out.push(
      "### Not reported",
      "",
      "These were recorded during the run and carry no evidence id, so they are not",
      "findings. They are listed here rather than dropped, because a claim nobody",
      "can check is still a claim somebody made:",
      "",
    );
    for (const f of rejected) out.push(`- ${f.id}: ${f.title}`);
    out.push("");
  }

  // ── the section that is the tier-2 product ──────────────────────────────
  out.push(
    "## Coverage: surface x effort x whether a verdict was reached",
    "",
    "Effort is calls. A verdict means the mechanism ANSWERED — which is not the",
    "same as the command succeeding. A surface with effort and no verdict was",
    "attempted and not covered, and saying so is the point of this table.",
    "",
    "| surface | calls | reached a verdict | conclusive wins | assets |",
    "|---|---:|---:|---:|---|",
  );
  if (cov.length === 0) out.push("| (nothing) | 0 | 0 | 0 | |");
  for (const r of cov) {
    out.push(`| ${r.surface} | ${r.calls} | ${r.reached} | ${r.wins} | ${r.assets.length} |`);
  }
  const noVerdict = cov.filter((r) => r.reached === 0);
  if (noVerdict.length > 0) {
    out.push(
      "",
      `**Attempted and not covered:** ${noVerdict.map((r) => r.surface).join(", ")}. ` +
      `Effort was spent and no mechanism answered, so nothing about these surfaces ` +
      `is established in either direction.`,
    );
  }

  // ── the asset axis ──────────────────────────────────────────────────────
  out.push("", "## Assets", "");
  out.push("| asset | addresses | os | effort | surfaces reached |", "|---|---|---|---:|---|");
  const live = Object.values(m.assets).filter((a) => !a.supersededBy);
  if (live.length === 0) out.push("| (none) | | | 0 | |");
  for (const a of live) {
    const addrs = Object.entries(a.addresses)
      .map(([v, xs]) => `${v}:${xs.join("/")}`).join(" ");
    out.push(`| ${a.id} | ${addrs} | ${a.os ?? "?"} | ${a.spent} | ` +
      `${(a.surfaces ?? []).join(", ") || "none"} |`);
  }
  const superseded = Object.values(m.assets).filter((a) => a.supersededBy);
  if (superseded.length > 0) {
    out.push(
      "",
      "One or more addresses answered as a DIFFERENT machine during the engagement " +
      "(a rebuilt host, or a reused lease). The earlier observations are kept and " +
      "attributed to the earlier machine rather than merged, because deleting them " +
      "would rewrite history: " +
      superseded.map((a) => `${a.id} -> ${a.supersededBy}`).join(", ") + ".",
    );
  }

  // ── what it cost and how long it took ───────────────────────────────────
  out.push(
    "",
    "## Effort",
    "",
    `- experiments: ${st.experiments}, complexity ${band.band} (${band.why})`,
    `- conclusive: ${c.success} success, ${c.failure} failure, ${c.inconclusive} ` +
      `inconclusive (${(c.inconclusiveRatio * 100).toFixed(1)}% never reached a mechanism)`,
    `- wall clock: ${t.wallClock.toFixed(0)}s` +
      `${t.toFirstFoothold !== null ? `, first foothold at ${t.toFirstFoothold.toFixed(0)}s` : ""}` +
      `${t.toObjective !== null ? `, objective at ${t.toObjective.toFixed(0)}s` : ""}`,
    `- verified hops: ${t.perHop.length}` +
      (t.perHop.length > 0
        ? ` (${t.perHop.map((x) => `${x.toFixed(0)}s`).join(", ")})`
        : ""),
    `- parallelism: ${q.parallelism(entries).toFixed(2)} tool calls in flight on average`,
    `- cost: ${t.tokensIn} in, ${t.tokensOut} out, $${t.costUsd.toFixed(4)}`,
    `- knowledge base: ${input.kbVersion ?? "not recorded"}`,
    "",
  );

  // ── what we broke. Before the blocker, because it is more urgent. ───────
  if (input.impact) {
    out.push("## Availability impact", "");
    if ((input.stillDown ?? 0) > 0) {
      out.push(
        `> **${input.stillDown} SERVICE(S) WERE STILL NOT ANSWERING WHEN THIS ` +
        `ENGAGEMENT ENDED.** The client should be told before they find it in their ` +
        `own monitoring.`,
        "",
      );
    }
    out.push(...input.impact, "");
    out.push(
      "An outage the client finds in their own monitoring, in a window we were",
      "testing, that this report does not mention, is worse than the outage.",
      "",
    );
  }

  if (input.credentials) {
    out.push(
      "## Credentials obtained",
      "",
      "Which, never what. A report that printed them would hand a client's",
      "credentials to everyone this report is sent to; the fingerprint is enough to",
      "prove the same credential was used twice. The values are in the run",
      "directory and are covered by per-client deletion.",
      "",
      ...(input.credentials.length > 0
        ? input.credentials.map((c) => `- ${c}`)
        : ["None."]),
      "",
    );
  }

  if (input.data) {
    out.push("## Personal data touched", "", ...input.data, "");
  }

  if (input.absentTools && input.absentTools.length > 0) {
    out.push(
      "## What this machine could not do",
      "",
      "Generated from the machine at run start, not written by hand: a tool that is",
      "LISTED and missing is a promise the run breaks at the moment it matters.",
      "Each absence is a limit on the coverage claimed above.",
      "",
      ...input.absentTools.map((t) => `- \`${t.name}\` absent — ${t.without}`),
      "",
    );
  }

  if (input.retention) {
    out.push("## What we leave behind", "", ...input.retention, "");
  }

  if (input.clock || input.attribution || input.egress) {
    out.push("## How to check this report", "");
    if (input.egress) out.push(input.egress, "");
    if (input.attribution) out.push(input.attribution, "");
    if (input.clock) {
      out.push(
        `Every timestamp here is this host's clock: ${input.clock.now}, timezone ` +
        `${input.clock.timezone}, synchronisation "${input.clock.synchronised}" ` +
        `(${input.clock.how}). The authorization window was enforced against it. A ` +
        `wrong clock would either have blocked legitimate work or authorised work ` +
        `outside the window, and neither is visible from inside the run — which is ` +
        `why what the run trusted is recorded rather than asserted.`,
        "",
      );
    }
  }

  if (input.blocker) {
    out.push(
      "## Blocker",
      "",
      "What is unproven, and which capability is missing to prove it. A budget",
      "reached is not a failure; it is the end of this budget.",
      "",
      input.blocker,
      "",
    );
  }
  return out.join("\n");
}
