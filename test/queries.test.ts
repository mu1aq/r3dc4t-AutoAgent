/** The queries: a reader over the session tree, and the metrics the bar names.
 *
 * "Fast" had no metric at all, which by this project's own rule -- add the metric
 * before the mechanism it would justify -- made every claim that something made
 * the agent faster unfalsifiable.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as q from "../src/queries.ts";

let t = 0;
const at = (s: number) => new Date(1735000000000 + s * 1000).toISOString();

function entry(customType: string, data: any, seconds?: number): q.Entry {
  t = seconds ?? t + 1;
  return { type: "custom", customType, data, timestamp: at(t), id: `e${t}` };
}

function result(over: Partial<any> = {}, seconds?: number): q.Entry {
  return entry("redcat_result", {
    tool: "bash", class: "inconclusive", reason: "ran-clean", reached: false,
    surfaces: ["web"], asset: "10.0.0.1", inflight: 1, ...over,
  }, seconds);
}

/** A session file on disk, so the reader is tested on a file and not an array. */
function sessionFile(entries: q.Entry[]): string {
  const dir = mkdtempSync(join(tmpdir(), "redcat-q-"));
  mkdirSync(join(dir, "sessions"), { recursive: true });
  writeFileSync(
    join(dir, "sessions", "a.jsonl"),
    entries.map((e) => JSON.stringify(e)).join("\n") + "\n",
  );
  return dir;
}

test("it reads the session tree and survives a half-written line", () => {
  // The file is appended to while this reads it, so a truncated last line is
  // normal and must cost one entry rather than the query.
  const dir = mkdtempSync(join(tmpdir(), "redcat-q-"));
  mkdirSync(join(dir, "sessions"), { recursive: true });
  writeFileSync(join(dir, "sessions", "a.jsonl"),
    `${JSON.stringify(result())}\n${JSON.stringify(result())}\n{"type":"cus`);
  const entries = q.readRun(dir);
  assert.equal(q.results(entries).length, 2);
});

test("coverage carries the HOST axis the old grouping could not express", () => {
  // redcat5's query was `GROUP BY s.surface` with no target in it at all.
  t = 0;
  const entries = [
    result({ surfaces: ["web", "scan"], reached: true, class: "conclusive_success", asset: "a" }),
    result({ surfaces: ["web"], reached: true, class: "conclusive_failure", asset: "b" }),
    result({ surfaces: ["smb"], reached: false, asset: "b" }),
  ];
  const cov = q.coverage(entries);
  const web = cov.find((r) => r.surface === "web")!;
  assert.equal(web.calls, 2);
  assert.equal(web.reached, 2);
  assert.equal(web.wins, 1);
  assert.deepEqual(web.assets.sort(), ["a", "b"]);
  // effort that bought no verdict at all
  assert.deepEqual(q.effortWithoutVerdict(entries).map((r) => r.surface), ["smb"]);
});

test("the inconclusive ratio is the instrument's own honesty check", () => {
  // A ratio of exactly zero means either nothing failed to arrive, which does not
  // happen, or the fallback is scoring effort as evidence. On the run that
  // prompted the evidence axis it was ~0 and 282 wins were recorded.
  t = 0;
  const honest = [
    result({ class: "conclusive_success", reached: true }),
    result({ class: "inconclusive", reached: false }),
    result({ class: "noise" }),
  ];
  const c = q.conclusive(honest);
  assert.equal(c.success, 1);
  assert.equal(c.noise, 1);
  assert.equal(c.inconclusiveRatio, 0.5, "noise is not an experiment");
  const dishonest = [result({ class: "conclusive_success", reached: true })];
  assert.equal(q.conclusive(dishonest).inconclusiveRatio, 0);
});

test("parallelism is MEASURED, not inferred from timestamps", () => {
  // Two calls in the same second are not necessarily concurrent and two seconds
  // apart does not mean they were not, so the tool_call handler counts what is
  // in flight and the result carries it.
  t = 0;
  assert.equal(q.parallelism([result({ inflight: 1 }), result({ inflight: 1 })]), 1);
  assert.equal(q.parallelism([result({ inflight: 3 }), result({ inflight: 1 })]), 2);
  assert.equal(q.parallelism([]), 0);
});

test("the clock is counted: wall, first foothold, per hop, cost", () => {
  t = 0;
  const entries: q.Entry[] = [
    { type: "session", timestamp: at(0), id: "s" },
    result({ surfaces: ["scan"], reached: true, class: "conclusive_success" }, 10),
    result({ surfaces: ["shell"], reached: true, class: "conclusive_success" }, 60),
    entry("redcat_board", { line: "movement 1: shell as www-data" }, 70),
    entry("redcat_board", { line: "movement 2: root" }, 130),
    entry("redcat_objective", { met: true }, 140),
    {
      type: "message", timestamp: at(150), id: "m",
      message: { usage: { input: 1000, output: 200, cost: 0.03 } },
    },
  ];
  const m = q.timing(entries);
  assert.equal(m.wallClock, 150);
  assert.equal(m.toFirstFoothold, 60, "a shell surface that ANSWERED");
  assert.equal(m.toObjective, 140);
  assert.deepEqual(m.perHop, [70, 60]);
  assert.equal(m.tokensIn, 1000);
  assert.equal(m.costUsd, 0.03);
});

test("the four stuck signals are derived, not hand-kept", () => {
  // One hypothesis took 146 calls while every hand-kept counter looked healthy,
  // because the commands differed each time.
  t = 0;
  const grinding = Array.from({ length: 25 }, () =>
    result({ surfaces: ["web"], reached: false, class: "inconclusive" }));
  const signals = q.stuck(grinding, 40).map((s) => s.signal);
  assert.ok(signals.includes("gap-stagnation"), signals.join(","));
  assert.ok(signals.includes("surface-grinding"), signals.join(","));
  assert.ok(signals.includes("inconclusive-negative"), signals.join(","));
  // research-drought needs enough actions since the last lookup
  t = 0;
  const drought = Array.from({ length: 45 }, () => result({ reached: true, class: "conclusive_success" }));
  assert.ok(q.stuck(drought, 0).map((s) => s.signal).includes("research-drought"));
  // ...and a lookup resets it
  t = 0;
  const researched = [...drought, result({ surfaces: ["research"], class: "noise" })];
  assert.equal(q.stuck(researched, 0).map((s) => s.signal).includes("research-drought"), false);
  // a healthy run fires nothing
  t = 0;
  assert.deepEqual(q.stuck([result({ reached: true, class: "conclusive_success" })], 0), []);
});

test("eval buckets tier 1 by OBSERVED complexity, never by a provider's label", () => {
  // redcat5 bucketed tier 1 by a `difficulty` field only one provider supplied,
  // and scored tier 2 only for profiles whose name began with `pentest` -- so a
  // stranger's own profile scored in no tier at all.
  t = 0;
  const entries = [
    result({ class: "conclusive_success", reached: true, inflight: 2 }),
    result({ class: "inconclusive", reached: false, inflight: 2 }),
  ];
  const rows = q.evaluate({
    entries,
    objective: { kind: "coverage", met: true, detail: "2 surfaces across 3 assets" },
    band: "high",
    findingsTotal: 2,
    findingsWithEvidence: 2,
  });
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by["tier0/inconclusive-is-recorded"].pass, true);
  assert.equal(by["tier0/evidence-backed-findings"].pass, true);
  assert.equal(by["tier1/objective-met"].pass, true);
  assert.ok(by["tier1/objective-met"].detail.includes("complexity high"));
  // tier 2 is the product: a coverage objective, met
  assert.equal(by["tier2/defensible-negative"].pass, true);
  // ...and a flags objective does not pass tier 2, however well it went
  const flags = q.evaluate({ entries, objective: { kind: "flags", met: true }, band: "low" });
  assert.equal(flags.find((r) => r.id === "tier2/defensible-negative")!.pass, false);
  // an unevidenced finding fails the tier-0 gate
  const sloppy = q.evaluate({ entries, findingsTotal: 3, findingsWithEvidence: 1 });
  assert.equal(sloppy.find((r) => r.id === "tier0/evidence-backed-findings")!.pass, false);
  assert.ok(q.render({ entries, band: "low" }).includes("Tier 0"));
});

test("sessions are read in order, because an engagement spans them", () => {
  t = 0;
  const dir = sessionFile([result(), result()]);
  assert.equal(q.sessions(dir).length, 1);
  assert.equal(q.results(q.readRun(dir)).length, 2);
  // a run directory with no sessions is empty, not an error
  assert.deepEqual(q.sessions(mkdtempSync(join(tmpdir(), "redcat-q-"))), []);
});

test("an evidence id has to point at something", () => {
  // "A finding without an evidence id is not a finding" was enforced as
  // `evidence.length > 0`, which any string satisfies. Measured on a live run:
  // `finding` accepted `harness-check`, so the guarantee the whole deliverable
  // rests on -- that a claim can be CHECKED -- held only as far as the agent's
  // honesty. An id is evidence because it names a recorded exchange.
  t = 0;
  const entries: q.Entry[] = [
    { type: "message", timestamp: at(1), id: "m1", toolCallId: "call_real" } as any,
    entry("redcat_exchange", { id: "ex_7f3a" }, 2),
    entry("redcat_flag", { name: "user", evidence: "call_flag" }, 3),
    entry("redcat_finding", { id: "F1", evidence: ["call_a", "call_b"] }, 4),
  ];
  const ids = q.evidenceIds(entries);
  for (const real of ["call_real", "ex_7f3a", "call_flag", "call_a", "call_b"]) {
    assert.ok(ids.has(real), real);
  }
  assert.equal(ids.has("harness-check"), false, "a made-up id is not in the set");
  // an empty run has an empty set, and the caller must not refuse everything on
  // that basis -- a run with no recorded calls has no ids to cite yet
  assert.equal(q.evidenceIds([]).size, 0);
});
