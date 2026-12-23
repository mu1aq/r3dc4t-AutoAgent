/** What we broke, noticed NOW rather than found later.
 *
 * Destructive actions are blocked and a target can still fall over because of us.
 * A service that stops answering mid-run is the single most important thing to
 * notice on a client engagement, and nothing watched for it: redcat5's
 * target-health watcher is the nearest thing and it watched for REACHABILITY
 * only, which is a different question -- a host that answers ICMP can have every
 * service down.
 *
 * "We caused an outage at 14:12 and it recovered at 14:19" is part of a
 * defensible report. OMITTING IT IS WORSE THAN CAUSING IT: an outage the client
 * finds in their own monitoring, in a window we were testing, that our report
 * does not mention, is the end of the engagement and possibly of the
 * relationship.
 *
 * The signal is already in the stream and nobody read it. A surface that was
 * answering and now returns transport errors is the shape, and `classify` has
 * been labelling both halves of it since it was ported.
 */

export interface Probe {
  asset: string;
  surface: string;
  /** did the MECHANISM answer. Not "did the command exit 0". */
  reached: boolean;
  /** the classifier's reason, which is how a transport failure is told from a
   * refusal: a service that refuses us is UP. */
  reason: string;
  at: number;
}

export interface Outage {
  asset: string;
  surface: string;
  /** when it last answered */
  lastGood: number;
  /** when it first stopped */
  since: number;
  /** when it answered again, if it has */
  recoveredAt?: number;
  /** consecutive failures to reach it since */
  consecutive: number;
  /** what the failures said */
  reasons: string[];
}

export interface Watch {
  /** per asset|surface: whether it has ever answered, and what it is doing now */
  seen: Record<string, { lastGood: number; consecutive: number; reasons: string[] }>;
  outages: Outage[];
}

export function fresh(): Watch {
  return { seen: {}, outages: [] };
}

/** Transport failures mean the service did not answer at all. A REFUSAL means it
 * did: a 401, an AccessDenied and a logon failure are all a service that is up.
 * The difference is the entire signal. */
const DOWN = new Set(["transport", "timeout", "empty"]);

export function isDown(reason: string): boolean {
  return DOWN.has(reason);
}

export interface Event {
  kind: "outage" | "recovery" | "none";
  outage?: Outage;
  /** what to put in front of the agent, immediately */
  message: string;
}

/** Record one probe, and say whether something just broke.
 *
 * `threshold` consecutive failures before it is called an outage: one timeout is
 * a timeout, and three in a row on a surface that was answering is a service that
 * stopped. The default is deliberately low -- on a client, noticing late is the
 * expensive mistake and a false alarm costs one sentence.
 */
export function record(w: Watch, p: Probe, threshold = 3): Event {
  const key = `${p.asset}|${p.surface}`;
  const s = (w.seen[key] ??= { lastGood: 0, consecutive: 0, reasons: [] });

  if (p.reached) {
    const open = w.outages.find((o) =>
      o.asset === p.asset && o.surface === p.surface && !o.recoveredAt);
    s.lastGood = p.at;
    s.consecutive = 0;
    s.reasons = [];
    if (open) {
      open.recoveredAt = p.at;
      const mins = ((p.at - open.since) / 60000).toFixed(1);
      return {
        kind: "recovery",
        outage: open,
        message:
          `[impact] ${p.asset} ${p.surface} is ANSWERING AGAIN after ${mins} minutes ` +
          `(down from ${new Date(open.since).toISOString()} to ` +
          `${new Date(p.at).toISOString()}). Record it as a finding with those two ` +
          `timestamps: an outage the client finds in their own monitoring and our ` +
          `report does not mention is worse than the outage.`,
      };
    }
    return { kind: "none", message: "" };
  }

  if (!isDown(p.reason)) {
    // A refusal is a service that is UP. Counting it as a failure to reach would
    // report an outage every time an engagement met a working access control.
    return { kind: "none", message: "" };
  }
  // Something that never answered cannot have STOPPED answering. This is the
  // check that keeps a filtered port from being reported as an outage we caused.
  if (s.lastGood === 0) return { kind: "none", message: "" };

  s.consecutive += 1;
  if (!s.reasons.includes(p.reason)) s.reasons.push(p.reason);
  if (s.consecutive < threshold) return { kind: "none", message: "" };

  const already = w.outages.find((o) =>
    o.asset === p.asset && o.surface === p.surface && !o.recoveredAt);
  if (already) {
    already.consecutive = s.consecutive;
    return { kind: "none", message: "" };
  }
  const o: Outage = {
    asset: p.asset, surface: p.surface, lastGood: s.lastGood, since: p.at,
    consecutive: s.consecutive, reasons: [...s.reasons],
  };
  w.outages.push(o);
  return {
    kind: "outage",
    outage: o,
    message: [
      `[impact] ${p.asset} ${p.surface} HAS STOPPED ANSWERING.`,
      `It answered at ${new Date(s.lastGood).toISOString()} and has failed ` +
        `${s.consecutive} times since (${o.reasons.join(", ")}).`,
      "",
      "This is the single most important thing to notice on a client engagement.",
      "Stop what you are doing to that service. Decide whether you caused it — the",
      "last thing you sent it is in the session — and either way record it as a",
      "finding with the timestamps. Omitting an outage is worse than causing one:",
      "the client has their own monitoring, and a gap in ours that matches a gap in",
      "theirs is the end of the engagement.",
    ].join("\n"),
  };
}

/** The report's section. Every outage, recovered or not. */
export function forReport(w: Watch): string[] {
  if (w.outages.length === 0) {
    return ["No service stopped answering during this engagement."];
  }
  return w.outages.map((o) => {
    const dur = o.recoveredAt
      ? `${((o.recoveredAt - o.since) / 60000).toFixed(1)} minutes`
      : "STILL DOWN at the end of the engagement";
    return `- ${o.asset} ${o.surface}: last answered ` +
      `${new Date(o.lastGood).toISOString()}, stopped ` +
      `${new Date(o.since).toISOString()}, ${dur}` +
      `${o.recoveredAt ? ` (recovered ${new Date(o.recoveredAt).toISOString()})` : ""}. ` +
      `Failures: ${o.reasons.join(", ")}.`;
  });
}

/** Anything still down when the engagement ends. The thing a handover must say
 * out loud, and the thing an operator has to tell the client before they find
 * it. */
export function stillDown(w: Watch): Outage[] {
  return w.outages.filter((o) => !o.recoveredAt);
}
