/** State is the one coordination object, so what it loses is lost everywhere. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fresh, load, pathFor, resetTransient, save } from "../src/state.ts";

test("a round trip keeps nested counters", () => {
  // stringify's replacer ARRAY filters keys at every depth, so sorting with it
  // wrote `"conclusive": {}` to disk and the evidence counts vanished.
  const dir = mkdtempSync(join(tmpdir(), "redcat-state-"));
  const st = fresh();
  st.conclusive.success = 3;
  st.critic.tick = 7;
  st.per_hypothesis.H1 = { spent: 5, inconclusive: 2 };
  save(dir, st);
  const raw = JSON.parse(readFileSync(pathFor(dir), "utf8"));
  assert.equal(raw.conclusive.success, 3);
  assert.equal(raw.critic.tick, 7);
  assert.deepEqual(raw.per_hypothesis.H1, { spent: 5, inconclusive: 2 });
  assert.equal(load(dir).conclusive.success, 3);
});

test("defaults are rebuilt per call, never shared", () => {
  // A shallow copy of a module constant let the first write poison it and every
  // later reset.
  const a = fresh();
  a.per_hypothesis.H1 = { spent: 1, inconclusive: 0 };
  assert.deepEqual(fresh().per_hypothesis, {});
});

test("transient coordination does not survive a relaunch, memory does", () => {
  const dir = mkdtempSync(join(tmpdir(), "redcat-state-"));
  const st = fresh();
  st.halted = true;
  st.debate.open = true;
  st.burst = { count: 50 };
  st.experiments = 42;
  st.hypotheses.H1 = { state: "live" };
  save(dir, st);
  const after = resetTransient(dir);
  assert.equal(after.halted, false);
  assert.equal(after.debate.open, false);
  assert.deepEqual(after.burst, {});
  assert.equal(after.experiments, 42);
  assert.deepEqual(after.hypotheses.H1, { state: "live" });
});
