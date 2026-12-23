/** The critic, which must fail CLOSED, and the outer loop it feeds.
 *
 * The two properties: a critic that cannot be reached is not a critic that found
 * nothing, and the action that CLOSES the debate is never the one it blocks.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as critic from "../src/critic.ts";
import { outcome, surfaces } from "../src/classify.ts";
import { load as loadConfig } from "../src/config.ts";
import { decide } from "../src/decide.ts";
import * as loop from "../src/loop.ts";
import * as map from "../src/map.ts";
import * as objective from "../src/objective.ts";
import { Scope } from "../src/scope.ts";
import { fresh, type State } from "../src/state.ts";
import { ALLOW, BLOCK, clearsABrake } from "../src/verdicts.ts";

const cfg = loadConfig(".");

const result = (over: any = {}) => ({
  type: "custom" as const, customType: "redcat_result",
  timestamp: new Date().toISOString(),
  data: {
    tool: "bash", class: "inconclusive", reason: "ran-clean", reached: false,
    surfaces: ["web"], asset: "a", inflight: 1, ...over,
  },
});

test("the TIMER is what makes it fire; the signals only choose what it reads", () => {
  // A signal-based trigger only fires for a signal somebody modelled, and the way
  // this work dies is the agent not knowing it is stuck: one hypothesis took 146
  // calls while every counter looked healthy, because the commands differed.
  const st = fresh();
  const c = { every_s: 420, claim_review_every: 0 };
  st.critic.last_tick_ms = Date.now();
  assert.equal(critic.due(st, c, [], Date.now() + 1000, 0), null, "not yet");
  const t = critic.due(st, c, [], Date.now() + 421_000, 0);
  assert.equal(t?.why, "timer", "fires with no signal at all");
});

test("a quiet tick re-examines a recorded SUCCESS, which nothing else does", () => {
  // All four stuck signals measure EFFORT, so without this nothing ever asks
  // whether a recorded win was true -- which is how 282 unexamined wins reached a
  // report.
  const st = fresh();
  st.critic.tick = 2; // the next tick is the third
  const entries = [result({ class: "conclusive_success", reached: true, reason: "ran-clean" })];
  const t = critic.due(st, { every_s: 0, claim_review_every: 3 }, entries, Date.now(), 0);
  assert.equal(t?.why, "claim");
  assert.equal(t?.claim.class, "conclusive_success");
  const brief = critic.brief(st, entries, t!);
  assert.ok(brief.includes("THE CLAIM UNDER REVIEW"));
  assert.ok(brief.includes("ran-clean"));
});

test("an unreadable answer is UNREADABLE, never AGREE", () => {
  // Failing closed means a critic that did not say yes did not say yes.
  assert.equal(critic.parse("Sure, looks fine to me!").verdict, "UNREADABLE");
  const r = critic.parse(
    "VERDICT: REJECT\nBECAUSE: H2 was marked refuted and every attempt was " +
    "inconclusive.\nASK: Which attempt reached the mechanism?",
  );
  assert.equal(r.verdict, "REJECT");
  assert.ok(r.because.includes("inconclusive"));
  assert.ok(r.ask.includes("Which attempt"));
  assert.equal(critic.parse("VERDICT: AGREE\nBECAUSE: it holds.").ask, "NONE");
});

test("three consecutive failures are a RESULT, not silence", () => {
  // redcat5's critic died on a 401 and the run continued unreviewed for ~45
  // minutes; 282 unexamined wins reached the report.
  const st = fresh();
  const c = { fail_limit: 3 };
  assert.equal(critic.noteFailure(st, c, "401"), "");
  assert.equal(critic.noteFailure(st, c, "401"), "");
  const note = critic.noteFailure(st, c, "401");
  assert.ok(note.includes("3 times"));
  assert.ok(note.includes("unexamined"));
  // ...and a success clears the count
  critic.noteSuccess(st, Date.now(), { verdict: "AGREE", because: "", ask: "NONE" });
  assert.equal(st.critic.failures, 0);
  assert.equal(st.critic.consecutive_stuck, 0);
});

test("the debate BLOCKS target work and never the answer to it", () => {
  // An observer that cannot block is one a losing run walks past -- redcat4's own
  // notes: "a losing solver could ride through all of their one-way notes." And
  // the mistake of blocking the clearing action has been made twice here.
  const st = fresh();
  critic.openDebate(st, { why: "signal", detail: "surface-grinding" },
    { verdict: "PRESS", because: "no verdict on web", ask: "What answered?" });
  assert.equal(st.debate.open, true);
  assert.equal(st.debate.turn, "solver");

  const ctx = {
    cfg, state: st, scope: new Scope(["10.9.9.9"]),
    rundir: mkdtempSync(join(tmpdir(), "redcat-critic-")), root: "/repo", authorized: true,
  } as any;
  assert.equal(decide("bash", "nmap 10.9.9.9", {}, ctx)[0], BLOCK);
  // the one action that closes it
  assert.ok(clearsABrake("answer_critic", ""));
  assert.equal(decide("answer_critic", "", {}, ctx)[0], ALLOW);
  // ...and reading, so the solver can go and look before replying
  assert.equal(decide("read", "", { path: "journal.md" }, ctx)[0], ALLOW);
  critic.closeDebate(st);
  assert.equal(decide("bash", "nmap 10.9.9.9", {}, ctx)[0], ALLOW);
});

// ── the outer loop ─────────────────────────────────────────────────────────

function iteration(over: Partial<loop.Iteration> = {}): loop.Iteration {
  const st: State = fresh();
  return {
    state: st,
    progress: { primary: { met: false, detail: "", outstanding: ["x"] }, done: false },
    lastExperiments: 0,
    lastJournalFp: "",
    restartsUsed: 0,
    ...over,
  };
}

test("the loop stops on the objective, and on every wall worth naming", () => {
  // met -> stops
  assert.equal(loop.next(iteration({
    progress: { primary: { met: true, detail: "2 flags", outstanding: [] }, done: true },
  })).stop, "objective");

  // a blocker is a RESULT
  assert.equal(loop.next(iteration({ blocker: "no credential for the DC" })).stop, "blocker");

  // the operator
  const halted = iteration();
  halted.state.halted = true;
  assert.equal(loop.next(halted).stop, "halted");

  // an unreviewed run stops BEFORE the objective is considered: a run nothing
  // argued against has not met an objective, it has recorded that it did
  const unreviewed = iteration({
    progress: { primary: { met: true, detail: "", outstanding: [] }, done: true },
  });
  unreviewed.state.unreviewed = "The critic failed 3 times in a row.";
  assert.equal(loop.next(unreviewed).stop, "unreviewed");

  // every hypothesis closed or parked
  const exhausted = iteration();
  exhausted.state.hypotheses = { H1: { state: "parked" }, H2: { state: "refuted" } } as any;
  exhausted.state.hypotheses_live = [];
  exhausted.state.parked = { H1: {} };
  const e = loop.next(exhausted);
  assert.equal(e.stop, "board-exhausted");
  assert.ok(e.why.includes("H1"));

  // relaunching is not progress
  assert.equal(loop.next(iteration({ restartsUsed: 9 }), { max_restarts: 6 }).stop,
    "restart-budget");

  // ...and none of those: continue
  const live = iteration();
  live.state.hypotheses = { H1: { state: "live" } } as any;
  live.state.hypotheses_live = ["H1"];
  assert.equal(loop.next(live).stop, null);
});

test("the loop refuses to amplify a run that does not write its memory", () => {
  // An outer loop over a run that does not write its memory is a waste
  // amplifier: the generation before last restarted sixty times and remembered
  // nothing each time, which is sixty first attempts.
  const it = iteration({ lastExperiments: 10, lastJournalFp: "same" });
  it.state.experiments = 60;
  it.state.journal_fp = "same";
  it.state.journal_stall = 50;
  it.state.hypotheses = { H1: { state: "live" } } as any;
  it.state.hypotheses_live = ["H1"];
  const d = loop.next(it, { memory_stall_limit: 2 });
  assert.equal(d.stop, "no-memory");
  assert.ok(d.why.includes("sixty"));
});

test("the ceiling is the end of this budget, not a failure", () => {
  const st = fresh();
  st.experiments = Number(cfg.budget.ceiling);
  const d = loop.atCeiling(st, cfg);
  assert.equal(d?.stop, "ceiling");
  assert.ok(d!.why.includes("not a failure"));
  st.experiments = 1;
  assert.equal(loop.atCeiling(st, cfg), null);
});

test("what ends a session decides what it costs", () => {
  // Three of these must NOT end the engagement, and two of them must not spend a
  // restart either.
  assert.equal(loop.react("context-overflow", 1).costsRestart, false);
  assert.equal(loop.react("usage-limit", 1).costsRestart, false);
  assert.ok(loop.react("usage-limit", 1).why.includes("WAIT"));
  // a failed model call is a wait, because the ROUTER already moved to the
  // fallback -- retrying a model that is refusing cannot help
  const m = loop.react("model-failed", 3);
  assert.equal(m.costsRestart, false);
  assert.ok(m.backoffS > 0);
  assert.ok(loop.react("model-failed", 99).backoffS <= 300, "backoff is capped");
  // a silent session costs the ATTEMPT, not the run
  assert.equal(loop.react("silent", 1).costsRestart, true);
  assert.equal(loop.react("turn-complete", 0).backoffS, 0);
});

test("the loop's objective and the agent's are the same object", () => {
  // redcat5's agent and its launcher's stop condition read different objectives.
  const o = objective.fromEngagement({ objective: { kind: "flags", count: 1 } })!;
  const ev = {
    state: fresh(), map: map.fresh(), flags: [{ evidence: "call_1" }],
    findings: [], reachedBy: {},
  };
  const p = objective.progress(o, ev);
  assert.equal(loop.next(iteration({ progress: p })).stop, "objective");
});

test("the harness's own bookkeeping is not an experiment", () => {
  // Measured live: `answer_critic` was classified `inconclusive / ran-clean` and
  // counted against the ceiling, and landed in surface `other` -- which is
  // SUBTRACTED before complexity is scored, so recording the board shrank the
  // budget for working the target. Same defect `isResearch` fixed for a
  // knowledge-base lookup, on the other side.
  for (const tool of ["hypothesis", "gap", "inventory", "map", "answer_critic"]) {
    assert.deepEqual(outcome("anything at all", 0, ".", tool), ["noise", "local-io"], tool);
    assert.deepEqual(surfaces("", ".", tool), ["local"], tool);
  }
  // ...and a real tool is unaffected
  assert.equal(outcome("uid=0(root) gid=0(root)", 0, ".", "bash")[0], "conclusive_success");
});
