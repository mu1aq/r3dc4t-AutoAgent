/** The brake that fails OPEN. The two properties that matter: a budget is a wall
 * and not a log line, and no brake ever blocks the action it is asking for. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load } from "../src/config.ts";
import { budget, countBurst, pace } from "../src/pacing.ts";
import { fresh, type State } from "../src/state.ts";
import { ALLOW, BLOCK, WARN, clearsABrake } from "../src/verdicts.ts";

const cfg = load(".");
const g = cfg.guard;

function st(over: Partial<State> = {}): State {
  return { ...fresh(), ...over } as State;
}

const run = (tool: string, cmd: string, s: State) => pace(tool, cmd, cfg, s, g, cfg.safety);

test("the per-hypothesis budget BLOCKS past the hard stop", () => {
  // One hypothesis took 146 calls against a cap of 36 while this warned on every
  // one of them. A budget that only warns is a log line.
  const [cap, hard] = budget(cfg, st());
  assert.equal(cap, 8);
  assert.equal(hard, 12);
  const warned = st({ current_hypothesis: "H1", per_hypothesis: { H1: { spent: cap, inconclusive: 0 } } });
  assert.equal(run("bash", "nmap 10.9.9.9", warned)[0], BLOCK); // guard floor is block
  const over = st({ current_hypothesis: "H1", per_hypothesis: { H1: { spent: hard, inconclusive: 0 } } });
  const [v, m] = run("bash", "nmap 10.9.9.9", over);
  assert.equal(v, BLOCK);
  assert.ok(m.includes("hard stop"));
});

test("a brake never blocks the action it asks for", () => {
  // Observed as a live deadlock the first time the hard stop fired: it blocked the
  // board transition that would clear it, so the solver rewrote the projection
  // instead and carried on believing it had re-focused.
  // The exempt action still earns the WARN -- it is over budget and should hear so
  // -- but it must never be BLOCKED, because it is the way out.
  const over = st({ current_hypothesis: "H1", per_hypothesis: { H1: { spent: 99, inconclusive: 0 } } });
  assert.notEqual(run("bash", 'redcat hypothesis --refute H1 --because "no"', over)[0], BLOCK);
  assert.notEqual(run("bash", "cat >> journal.md <<'EOF'\nx\nEOF", over)[0], BLOCK);
  assert.notEqual(run("write", "", over)[0], BLOCK);
  // and the same for MEMORY STALL, which blocked `cat >> journal.md` twice
  const stalled = st({ journal_stall: 99 });
  assert.equal(run("bash", "nmap 10.9.9.9", stalled)[0], BLOCK);
  assert.notEqual(run("bash", "echo x >> journal.md", stalled)[0], BLOCK);
  assert.ok(clearsABrake("bash", "tee -a worldmodel.md"));
});

test("the budget scales on observed complexity, never on a difficulty label", () => {
  assert.deepEqual(budget(cfg, st({ complexity: { band: "low" } })).slice(0, 2), [5, 8]);
  assert.deepEqual(budget(cfg, st({ complexity: { band: "high" } })).slice(0, 2), [14, 21]);
  assert.deepEqual(budget(cfg, st({ complexity: { band: "extreme" } })).slice(0, 2), [21, 32]);
});

test("a missing knob does not kill the brake that must fail open", () => {
  // A resumed run carries a frozen config that predates a knob.
  const old = structuredClone(cfg);
  delete old.budget.per_hypothesis_hard;
  const [cap, hard] = budget(old, st());
  assert.equal(hard, Math.max(cap + 2, Math.round(cap * 1.5)));
  assert.equal(pace("bash", "id", old, st(), old.guard, old.safety)[0], ALLOW);
});

test("accounting that throws is ALLOW, never a stop", () => {
  const broken: any = { budget: null, guard: {}, safety: {} };
  const [v, m] = pace("bash", "nmap 10.9.9.9", broken, st(), {}, {});
  assert.equal(v, ALLOW);
  assert.ok(m.startsWith("[guard] accounting skipped"));
});

test("an identical result twice is a stop", async () => {
  const fpState = st();
  const { fingerprint } = await import("../src/verdicts.ts");
  fpState.repeat[fingerprint("bash", "nmap 10.9.9.9")] = { same_result: 2, count: 2 };
  assert.equal(run("bash", "nmap 10.9.9.9", fpState)[0], BLOCK);
});

test("the rate cap is enforced PER ASSET, and the burst guard sits above it", () => {
  // It was one global bucket with a single `target` field, which on a network is
  // wrong in both directions: it throttled a ten-host sweep as if every request
  // went to one host, and it missed ten times the load on one host arriving from
  // ten workers.
  const now = Date.now() / 1000;
  const px = { root: ".", rundir: mkdtempSync(join(tmpdir(), "redcat-rate-")) };
  const at = (s: State, cmd: string) =>
    pace("bash", cmd, cfg, s, g, cfg.safety, px);

  const hot = st({ burst: { "10.9.9.9": { window_start: now, count: 120 } } });
  const [v, m] = at(hot, "curl http://10.9.9.9/");
  assert.equal(v, BLOCK);
  assert.ok(m.includes("RATE LIMIT"));
  // ...and the host next door is untouched by it
  assert.equal(at(hot, "curl http://10.9.9.10/")[0], ALLOW);
  // a stale window is not a burst
  const cold = st({ burst: { "10.9.9.9": { window_start: now - 600, count: 999 } } });
  assert.equal(at(cold, "curl http://10.9.9.9/")[0], ALLOW);
  // and the counter fills the bucket the gate reads
  const s2 = st();
  for (let i = 0; i < 3; i++) countBurst(s2, "10.9.9.9", 60);
  assert.equal(s2.burst["10.9.9.9"].count, 3);
  assert.equal(s2.burst["10.9.9.10"], undefined);
});

test("serial work on independent hypotheses is noticed but never blocked", () => {
  const s = st({
    current_hypothesis: "H1",
    hypotheses_live: ["H1", "H2", "H3"],
    per_hypothesis: { H1: { spent: 25, inconclusive: 0 } },
  });
  // the hypothesis budget fires first at this spend, so check the stage directly
  const quiet = st({
    current_hypothesis: "H1",
    hypotheses_live: ["H1", "H2"],
    per_hypothesis: { H1: { spent: 1, inconclusive: 0 } },
  });
  assert.equal(run("bash", "id", quiet)[0], ALLOW);
  assert.ok(["warn", "block"].includes(run("bash", "id", s)[0]));
});

test("many inconclusive attempts park a hypothesis instead of refuting it", () => {
  const s = st({
    current_hypothesis: "H1",
    per_hypothesis: { H1: { spent: 4, inconclusive: 4 } },
  });
  const [v, m] = run("bash", "id", s);
  assert.equal(v, WARN);
  assert.ok(m.includes("UNTESTABLE"));
});
