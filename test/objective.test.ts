/** What "done" means, and the deliverable.
 *
 * The defect worth a test of its own: `access` was a substring grep of the world
 * model, so the text "no root on web01" satisfied a requirement for "root on
 * web01". The negation was inside the match.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import * as map from "../src/map.ts";
import * as objective from "../src/objective.ts";
import * as report from "../src/report.ts";
import { fresh, type State } from "../src/state.ts";

function evidence(over: Partial<objective.Evidence> = {}): objective.Evidence {
  return {
    state: fresh(), map: map.fresh(), flags: [], findings: [], reachedBy: {}, ...over,
  };
}

test("the engagement's own objective is MERGED, not discarded", () => {
  // redcat5 wrote an [objective] block into the engagement file and never merged
  // it, so the agent and the launcher's stop condition read different objectives
  // and require, require_access and min_findings were silently discarded.
  const o = objective.fromEngagement({
    objective: {
      kind: "access",
      require_access: ["root@web01"],
      min_findings: 3,
      optional: { kind: "coverage", surfaces: ["smb"] },
    },
  });
  assert.ok(o);
  assert.equal(o.kind, "access");
  assert.deepEqual(o.requireAccess, ["root@web01"]);
  assert.equal(o.minFindings, 3);
  assert.equal(o.optional?.kind, "coverage");
  // no block, no objective -- and the loop must not invent one
  assert.equal(objective.fromEngagement({}), null);
  assert.equal(objective.fromEngagement({ objective: { kind: "vibes" } }), null);
});

test("access is PROVEN, never a substring of the world model", () => {
  const o: objective.Objective = { kind: "access", requireAccess: ["root@web01"] };

  // the old defect, as a case: a sentence saying the opposite
  const st = fresh();
  st.hypotheses.H1 = { state: "live", claim: "no root on web01" } as any;
  assert.equal(objective.evaluate(o, evidence({ state: st })).met, false);

  // a CONFIRMED hypothesis naming the principal on the asset is proof, because
  // confirming one required the evidence the board refuses to take on trust
  const proven = fresh();
  proven.hypotheses.H1 = {
    state: "confirmed", claim: "sudo misconfiguration",
    gain: "root@web01", evidence: "uid=0(root)",
  } as any;
  assert.equal(objective.evaluate(o, evidence({ state: proven })).met, true);

  // ...and so is a session we hold, which the map records with its principal
  const m = map.fresh();
  m.assets.web01 = { id: "web01", ids: {}, addresses: {}, names: [], spent: 0, merged: [], at: 0 };
  map.trust(m, {
    kind: "session", from: "local", to: "web01", as: "root",
    gain: "access", cost: 0, evidence: "call_7", at: 0,
  });
  assert.equal(objective.evaluate(o, evidence({ map: m })).met, true);

  // an access objective that requires nothing is not met by default
  assert.equal(objective.evaluate({ kind: "access" }, evidence()).met, false);
});

test("flags and findings need an evidence id to count", () => {
  const flags: objective.Objective = { kind: "flags", count: 2 };
  assert.equal(objective.evaluate(flags, evidence({
    flags: [{ evidence: "call_1" }, { evidence: "" }],
  })).met, false);
  assert.equal(objective.evaluate(flags, evidence({
    flags: [{ evidence: "call_1" }, { evidence: "call_2" }],
  })).met, true);
  // named flags are checked by name
  const named: objective.Objective = { kind: "flags", require: ["root"] };
  const v = objective.evaluate(named, evidence({ flags: [{ name: "user", evidence: "c" }] }));
  assert.equal(v.met, false);
  assert.ok(v.outstanding[0].includes("root"));

  const rep: objective.Objective = { kind: "report", minFindings: 2 };
  assert.equal(objective.evaluate(rep, evidence({
    findings: [{ id: "F1", evidence: ["c1"] }, { id: "F2", evidence: [] }],
  })).met, false);
});

test("coverage is the tier-2 bar, and it is reachable", () => {
  // No profile ever set it, which is why a defensible negative could not be
  // produced at all.
  const m = map.fresh();
  const a = map.seen(m, "10.0.0.1", 0);
  const b = map.seen(m, "10.0.0.2", 0);
  const o: objective.Objective = { kind: "coverage", surfaces: ["smb", "web"] };
  const half = objective.evaluate(o, evidence({
    map: m, reachedBy: { [a]: ["smb", "web"], [b]: ["web"] },
  }));
  assert.equal(half.met, false);
  assert.ok(half.outstanding.some((x) => x.startsWith("smb:") && x.includes(b)));
  const full = objective.evaluate(o, evidence({
    map: m, reachedBy: { [a]: ["smb", "web"], [b]: ["smb", "web"] },
  }));
  assert.equal(full.met, true);
  // a coverage objective naming no surfaces says so rather than passing
  assert.equal(objective.evaluate({ kind: "coverage" }, evidence({ map: m })).met, false);
});

test("the optional objective does not blur into the first", () => {
  const o: objective.Objective = {
    kind: "flags", count: 1, optional: { kind: "report", minFindings: 1 },
  };
  const ev = evidence({ flags: [{ evidence: "c1" }] });
  const p = objective.progress(o, ev);
  assert.equal(p.primary.met, true);
  assert.equal(p.optional!.met, false);
  assert.equal(p.done, false, "the loop keeps going for the secondary goal");
});

test("a finding without an evidence id does not reach the report", () => {
  // Not a warning and not a footnote: it is listed as NOT reported, because a
  // claim nobody can check is still a claim somebody made.
  const { kept, rejected } = report.admissible([
    { id: "F1", title: "real", evidence: ["call_1"] },
    { id: "F2", title: "asserted", evidence: [] },
  ]);
  assert.deepEqual(kept.map((f) => f.id), ["F1"]);
  assert.deepEqual(rejected.map((f) => f.id), ["F2"]);
});

test("the report discloses derived scope and prints coverage as a section", () => {
  const st: State = fresh();
  st.experiments = 12;
  const m = map.fresh();
  const a = map.seen(m, "10.0.0.1", 0);
  m.assets[a].surfaces = ["web"];
  const md = report.render({
    engagement: { client: "Example Ltd", authorized_by: "jane@example.com" },
    objective: { kind: "coverage", surfaces: ["web"] },
    progress: objective.progress({ kind: "coverage", surfaces: ["web"] },
      evidence({ map: m, reachedBy: { [a]: ["web"] } })),
    state: st,
    map: m,
    findings: [{ id: "F1", title: "anonymous share", evidence: ["call_3"], asset: a }],
    entries: [{
      type: "custom", customType: "redcat_result", timestamp: new Date().toISOString(),
      data: { class: "inconclusive", reached: false, surfaces: ["smb"], asset: a, inflight: 1 },
    }],
    derivedScope: [{ range: "172.16.3.0/24", from: "web01", why: "the route table at that vantage" }],
    unreviewed: "The critic failed 3 times in a row (401).",
  });
  // the unreviewed banner goes FIRST, because a run nothing argued against is a
  // different document
  assert.ok(md.indexOf("NOT REVIEWED") < md.indexOf("## Authorization"));
  assert.ok(md.includes("172.16.3.0/24"));
  assert.ok(md.includes("DISCLOSURE"));
  assert.ok(md.includes("surface x effort x whether a verdict was reached"));
  assert.ok(md.includes("Attempted and not covered:** smb"),
    "effort with no verdict is named, because it is not a negative");
  assert.ok(md.includes("call_3"));
});
