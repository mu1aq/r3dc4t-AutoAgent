/** The three things a firm is answerable for that one operator could ignore:
 * what we hold, what we broke, and whose data we touched.
 *
 * All three are observational -- they read what the harness already classifies --
 * and all three put their answer in front of the agent at the moment it matters
 * rather than in a file somebody reads afterwards. An outage found later, a
 * credential that expired an hour ago and a table nobody needed are each the
 * same shape of failure: the information existed and nothing said it out loud.
 */
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as creds from "../src/credentials.ts";
import * as impact from "../src/impact.ts";
import * as privacy from "../src/privacy.ts";
import type { Host } from "./board.ts";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });
const bad = (t: string) => ({ ...text(t), isError: true });

export default function (pi: ExtensionAPI, host: Host) {
  let store: creds.Store | null = null;
  const watch: impact.Watch = impact.fresh();

  const credentials = (): creds.Store => (store ??= creds.load(host.rundir()));
  const saveCreds = () => creds.save(host.rundir(), credentials());

  pi.registerTool({
    name: "credential",
    label: "Credential",
    description:
      "Record a credential as an object with a LIFETIME. The store keeps a " +
      "FINGERPRINT and never the secret — a store that holds the plaintext leaks " +
      "it into every transcript that quotes the store — and the secret itself goes " +
      "to loot/, which per-client deletion covers.\n" +
      "Why it matters: a Kerberos ticket expires, an STS token defaults to an " +
      "hour, a session dies. When one does, a failure with it says NOTHING about " +
      "the target, and reading it as the target refusing you writes a false fact " +
      "into the world model. Never blocked.",
    parameters: Type.Object({
      kind: Type.Union(creds.KINDS.map((k) => Type.Literal(k)), {
        description: creds.KINDS.join(" | "),
      }),
      principal: Type.String({ description: "who it authenticates AS" }),
      secret: Type.String({ description: "the credential itself; fingerprinted, then stashed in loot/" }),
      evidence: Type.String({ description: "the tool call id that obtained it" }),
      ttl_seconds: Type.Optional(Type.Number({
        description: "when you know better than the protocol default",
      })),
      proves: Type.Optional(Type.Array(Type.String(), {
        description: "asset ids it has been PROVEN to authenticate to",
      })),
    }),
    async execute(_id: string, params: any) {
      if (!String(params.evidence ?? "").trim()) {
        return bad("No evidence id: where a credential came from is half of what it is.");
      }
      const s = credentials();
      const c = creds.add(s, {
        kind: params.kind, principal: String(params.principal),
        evidence: String(params.evidence), secret: String(params.secret),
        ttlSeconds: params.ttl_seconds,
      });
      for (const a of (params.proves ?? []) as string[]) {
        if (!c.proves.includes(a)) c.proves.push(a);
      }
      const where = creds.stash(host.rundir(), c, String(params.secret));
      saveCreds();
      pi.appendEntry("redcat_credential", {
        id: c.id, kind: c.kind, principal: c.principal, evidence: c.evidence,
        expiresAt: c.expiresAt, fingerprint: c.fingerprint,
      });
      const f = creds.freshness(c);
      return text([
        `${c.id} recorded (sha256:${c.fingerprint}); the secret is in ${where}.`,
        c.expiresAt
          ? `It expires ${new Date(c.expiresAt).toISOString()} (${f}).`
          : "It has no clock lifetime, so its freshness is UNKNOWN rather than live: " +
            "a failure with it is genuinely ambiguous.",
      ].join("\n"));
    },
  });

  pi.registerTool({
    name: "credentials",
    label: "What we hold",
    description:
      "What this engagement holds, what it authenticates to, and WHEN IT EXPIRES. " +
      "Read it before spending an attempt: the map's trust edges cannot go stale " +
      "on their own, so the agent will otherwise walk a path that stopped " +
      "existing. Also shows failed authentications PER PRINCIPAL, which is how a " +
      "lockout policy counts. Never blocked.",
    parameters: Type.Object({
      principal: Type.Optional(Type.String({ description: "only this principal" })),
    }),
    async execute(_id: string, params: any) {
      const s = credentials();
      const all = Object.values(s.creds)
        .filter((c) => !params.principal || c.principal === params.principal);
      if (all.length === 0) return text("Nothing recorded.");
      const lines = all.map((c) => {
        const warn = creds.staleWarning(c);
        return `${c.id}\n    ${creds.freshness(c)}` +
          `${c.proves.length > 0 ? `, authenticates to ${c.proves.join(", ")}` : ""}` +
          `, ${c.attempts} attempt(s), ${c.failures} failed` +
          (warn ? `\n    ${warn}` : "");
      });
      const risky = Object.entries(s.perPrincipal)
        .filter(([, p]) => p.failures > 0)
        .map(([k, p]) => `  ${k}: ${p.failures} failed of ${p.attempts}`);
      return text([
        ...lines,
        ...(risky.length > 0
          ? ["", "failed authentications per PRINCIPAL (how a lockout policy counts):",
            ...risky]
          : []),
      ].join("\n"));
    },
  });

  // ── the three observers, on every result ─────────────────────────────────
  pi.on("tool_result", async (event) => {
    const st = host.state();
    const notes: string[] = [];
    const cfg = host.cfg();

    // What a result's text contains. Categories only: putting the matching text
    // anywhere is the mistake, because it would travel into a transcript, a
    // summary and a log -- three more copies of the thing nobody wanted copied.
    const body = typeof event.content === "string"
      ? event.content
      : (event.content as any[] ?? [])
        .map((c: any) => (typeof c?.text === "string" ? c.text : "")).join("\n");
    if (body.length > 0) {
      const scan = privacy.scan(body);
      const hoard = privacy.hoarding(scan, body.length, {
        maxRows: cfg.privacy?.max_rows, maxBytes: cfg.privacy?.max_bytes,
      });
      if (hoard) notes.push(hoard);
      if (scan.categories.length > 0) {
        (st.data_touched ??= []).push({
          categories: scan.categories, evidence: event.toolCallId,
        });
        pi.appendEntry("redcat_data", {
          categories: scan.categories, rows: scan.rows, evidence: event.toolCallId,
        });
        host.save();
      }
    }

    // Did something STOP answering? The signal has been in the stream since the
    // classifier was ported and nothing read it.
    const last = (pi as any).__redcatLastResult;
    if (last?.asset && last?.surfaces?.length) {
      const ev = impact.record(watch, {
        asset: last.asset, surface: last.surfaces[0], reached: Boolean(last.reached),
        reason: String(last.reason ?? ""), at: Date.now(),
      }, Number(cfg.impact?.outage_after ?? 3));
      if (ev.kind !== "none") {
        notes.push(ev.message);
        pi.appendEntry("redcat_impact", { kind: ev.kind, outage: ev.outage });
      }
    }

    return notes.length > 0
      ? { content: [{ type: "text" as const, text: notes.join("\n\n") }] } as any
      : undefined;
  });

  pi.registerTool({
    name: "impact",
    label: "What we broke",
    description:
      "Every service that stopped answering during this engagement, recovered or " +
      "not. \"We caused an outage at 14:12 and it recovered at 14:19\" is part of " +
      "a defensible report, and OMITTING IT IS WORSE THAN CAUSING IT: the client " +
      "has their own monitoring, and a gap in ours that matches a gap in theirs " +
      "ends the engagement. Never blocked.",
    parameters: Type.Object({}),
    async execute() {
      const down = impact.stillDown(watch);
      return text([
        ...impact.forReport(watch),
        ...(down.length > 0
          ? ["", `STILL DOWN at this moment: ${down.map((o) => `${o.asset} ${o.surface}`).join(", ")}. ` +
            `An operator has to tell the client before they find it.`]
          : []),
      ].join("\n"));
    },
  });

  /** Called by the report builder. Exported through the host so `ext/deliver.ts`
   * does not have to own three more modules. */
  (host as any).care = {
    credentials: () => creds.forReport(credentials()),
    impact: () => impact.forReport(watch),
    stillDown: () => impact.stillDown(watch),
    data: () => privacy.forReport((host.state().data_touched ?? []) as any),
    lockoutRisk: (principal: string) => creds.lockoutRisk(
      credentials(), principal,
      {
        limit: host.cfg().credentials?.lockout_limit,
        windowSeconds: host.cfg().credentials?.lockout_window_s,
      },
    ),
    attempt: (principal: string, failed: boolean) => {
      creds.attempt(credentials(), principal, failed);
      saveCreds();
    },
  };
}
