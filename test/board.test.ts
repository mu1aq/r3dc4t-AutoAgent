/** The board, which until now the brakes read and nothing wrote.
 *
 * Two properties carry this file: the hard stop fires and the transition that
 * clears it is never blocked, and the harness refuses a verdict that contradicts
 * what it observed.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import * as board from "../src/board.ts";
import { load } from "../src/config.ts";
import { budget, pace } from "../src/pacing.ts";
import { fresh, type State } from "../src/state.ts";
import { BLOCK, clearsABrake } from "../src/verdicts.ts";

const cfg = load(".");
const open = (st: State, over: Partial<board.Transition> = {}) =>
  board.apply(st, { move: "open", claim: "c", test: "t", ...over });

test("a hypothesis needs the test that would kill it", () => {
  // A hypothesis you cannot falsify is a wish, so the killing test is required
  // when the claim is made and not asked for later.
  const st = fresh();
  assert.equal(board.apply(st, { move: "open", claim: "anonymous SMB read" }).ok, false);
  assert.equal(board.apply(st, { move: "open", test: "smbclient -N -L" }).ok, false);
  const r = open(st, { claim: "anonymous SMB read", test: "list the shares with -N" });
  assert.ok(r.ok);
  assert.equal(r.id, "H1");
  assert.equal(st.hypotheses.H1.state, "live");
  assert.deepEqual(st.hypotheses_live, ["H1"]);
  // the first hypothesis takes the focus, because the per-hypothesis budget is
  // keyed on it and an unfocused board spends from nothing
  assert.equal(st.current_hypothesis, "H1");
});

test("ids are assigned, so two opens never collide", () => {
  const st = fresh();
  assert.equal(open(st).id, "H1");
  assert.equal(open(st).id, "H2");
  assert.equal(open(st, { id: "H1" }).ok, false);
});

test("closing the focus moves the focus", () => {
  // Or the hard stop keeps firing on a hypothesis that is finished.
  const st = fresh();
  open(st);
  open(st);
  assert.equal(st.current_hypothesis, "H1");
  assert.ok(board.apply(st, { move: "park", id: "H1", missing: "a credential" }).ok);
  assert.equal(st.current_hypothesis, "H2");
  assert.deepEqual(st.hypotheses_live, ["H2"]);
  assert.equal(st.parked.H1 !== undefined, true);
});

test("park needs the capability that is missing", () => {
  // Parking without it is writing the hypothesis off, which is the thing parking
  // exists to avoid.
  const st = fresh();
  open(st);
  assert.equal(board.apply(st, { move: "park", id: "H1" }).ok, false);
  assert.equal(board.apply(st, { move: "confirm", id: "H1" }).ok, false);
  assert.equal(board.apply(st, { move: "refute", id: "H1" }).ok, false);
});

test("a refutation that nothing reached is REFUSED", () => {
  // The loop's most important rule, mechanised. Marking an attempt that never
  // arrived as refuted is the single most common way this work fails, and the
  // harness holds the fact the model is most likely to get wrong: `reached` is
  // written at every tool_result.
  const st = fresh();
  open(st);
  st.per_hypothesis.H1 = { spent: 6, inconclusive: 6 };
  const r = board.apply(st, { move: "refute", id: "H1", evidence: "it did not work" });
  assert.equal(r.ok, false);
  assert.ok(r.line.includes("UNTESTABLE"));
  assert.equal(st.hypotheses.H1.state, "live");
  // one attempt that DID reach the mechanism is a real negative
  st.per_hypothesis.H1 = { spent: 6, inconclusive: 5 };
  assert.ok(board.apply(st, { move: "refute", id: "H1", evidence: "STATUS_LOGON_FAILURE" }).ok);
  assert.equal(st.hypotheses.H1.state, "refuted");
});

test("the hard stop fires, and the transition clearing it is never blocked", () => {
  // Observed as a live deadlock the first time the stop fired: it blocked the
  // board transition that would clear it, so the solver rewrote the projection
  // file instead and carried on believing it had re-focused. The board is a TOOL
  // now, so the exemption has to be on the tool name.
  const st = fresh();
  open(st);
  open(st);
  const [, hard] = budget(cfg, st);
  st.per_hypothesis.H1 = { spent: hard, inconclusive: 0 };
  assert.equal(pace("bash", "nmap 10.9.9.9", cfg, st, cfg.guard, cfg.safety)[0], BLOCK);
  assert.ok(clearsABrake("hypothesis", ""));
  assert.notEqual(pace("hypothesis", "", cfg, st, cfg.guard, cfg.safety)[0], BLOCK);
  // ...and doing what it asks clears it: moving the focus changes the key the
  // budget is counted under, so `spent` starts again at zero.
  assert.ok(board.apply(st, { move: "focus", id: "H2" }).ok);
  assert.notEqual(pace("bash", "nmap 10.9.9.9", cfg, st, cfg.guard, cfg.safety)[0], BLOCK);
});

test("the gap is an object, so 'did it shrink' is computable", () => {
  // The prompt asked the agent to judge it, which is exactly the shape of the
  // agent counting its own spend -- and that number drifted 24x from the enforced
  // one.
  const st = fresh();
  assert.equal(board.setGap(st, { position: "external" }).ok, false);
  assert.ok(board.setGap(st, {
    position: "unauthenticated, external",
    objective: "domain admin",
    hops: ["a foothold", "a domain credential", "a privilege path"],
  }).ok);
  assert.equal(st.gap.hops.length, 3);
  const r = board.setGap(st, { hops: ["a domain credential", "a privilege path"] });
  assert.ok(r.line.includes("3 hops -> 2"));
  const wider = board.setGap(st, { hops: ["a", "b", "c", "d"] });
  assert.ok(wider.line.includes("WIDER"));
});

test("verified movement is the harness's word, not the model's", () => {
  // A command that exited 0 is not a hop. A run that solved nothing once reported
  // 282 wins and every one of them was that fallback.
  const st = fresh();
  assert.equal(board.movement(st, "got a shell").ok, false);
  assert.equal(st.gap.movement, 0);
  st.conclusive.success = 1;
  st.experiments = 12;
  assert.ok(board.movement(st, "shell as www-data via the upload").ok);
  assert.equal(st.gap.movement, 1);
  assert.equal(board.stagnation(st), 0);
  // ...and a second hop needs a second success, not a second claim
  st.experiments = 40;
  assert.equal(board.movement(st, "root").ok, false);
  assert.equal(board.stagnation(st), 28);
});

test("the projection says it is generated and shows the spend", () => {
  // hypotheses.md is a PROJECTION. It was the other way round once, and a rename
  // restarted the budget while the model's own figure drifted 24x.
  const st = fresh();
  open(st, { claim: "anonymous SMB read", test: "list shares with -N" });
  st.per_hypothesis.H1 = { spent: 4, inconclusive: 1 };
  board.setGap(st, { position: "external", objective: "domain admin", hops: ["foothold"] });
  const md = board.render(st);
  assert.ok(md.includes("GENERATED"));
  assert.ok(md.includes("anonymous SMB read"));
  assert.ok(md.includes("killed by: list shares with -N"));
  assert.ok(md.includes("4 spent, 1 inconclusive"));
  assert.ok(md.includes("external -> domain admin"));
});
