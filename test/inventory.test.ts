/** The inventory gate: know the asset before you attack it.
 *
 * Driven by a synthetic event stream, because the property is temporal: facts
 * still arriving -> braked; facts stopped -> open; thin target -> open early; the
 * clearing action -> never blocked.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as classify from "../src/classify.ts";
import { load } from "../src/config.ts";
import * as inv from "../src/inventory.ts";
import { pace } from "../src/pacing.ts";
import { fresh, type State } from "../src/state.ts";
import { ALLOW, BLOCK, WARN, clearsABrake } from "../src/verdicts.ts";

const ROOT = ".";
const cfg = load(ROOT);
const WINDOW = Number(cfg.budget.saturation_window);
const tmp = () => mkdtempSync(join(tmpdir(), "redcat-inv-"));

/** One classified result, as the tool_result handler would record it. */
function result(st: State, cmd: string, reached: boolean): boolean {
  const labels = classify.surfaces(cmd, ROOT, "bash");
  const fresh_ = inv.newFact(st, labels, classify.targetKey(cmd), reached);
  inv.observe(st, fresh_, WINDOW);
  st.experiments += 1;
  return fresh_;
}

const run = (st: State, cmd: string, dir: string, tool = "bash") =>
  pace(tool, cmd, cfg, st, cfg.guard, cfg.safety, { root: ROOT, rundir: dir });

test("the tactic says whether an action is an attack or an observation", () => {
  // Initial Access existed only as the TECHNIQUE that achieved it -- injection,
  // traversal, upload, auth -- so "is this an attack?" had no field to read.
  const t = (cmd: string) => classify.tactic(classify.surfaces(cmd, ROOT, "bash"), ROOT);
  assert.equal(t("nmap -sV 10.9.9.9"), "observe");
  assert.equal(t("gobuster dir -u http://10.9.9.9"), "observe");
  assert.equal(t("sqlmap -u http://10.9.9.9/?id=1"), "attack");
  assert.equal(t("curl http://10.9.9.9/../../etc/passwd"), "attack");
  assert.equal(t("hydra -l admin 10.9.9.9 ssh"), "attack");
  // post-exploitation is not Initial Access, and a service label is a dimension
  // of the action rather than a stage of it
  assert.equal(t("sudo -l"), "post");
  assert.equal(t("smbclient -N -L //10.9.9.9"), "observe");
  // Windows enumeration is an observation, and it is LABELLED now -- it used to
  // land in `other`, which is subtracted before complexity is scored, so a
  // Windows phase scored LOW and got the smallest per-hypothesis budget
  assert.equal(t("Get-ChildItem C:\\"), "observe");
  assert.equal(t("whoami /priv"), "post");
  // an action whose labels name no tactic is an observation -- the fail-open
  // reading, and the only safe one for a rule that can be wrong
  assert.equal(t("frobnicate --widget"), "observe");
});

test("while new facts arrive, an attack is braked and the brake names what is left", () => {
  const dir = tmp();
  const st = fresh();
  result(st, "nmap -sV 10.9.9.9", true);
  result(st, "gobuster dir -u http://10.9.9.9", true);
  assert.equal(inv.saturated(st, WINDOW), false);
  const [v, m] = run(st, "sqlmap -u http://10.9.9.9/?id=1", dir);
  assert.equal(v, BLOCK); // the guard floor is block
  assert.ok(m.includes("ENUMERATION HAS NOT SATURATED"));
  assert.ok(m.includes("inventory tool"));
  // ...and an observation is never braked by it, whatever the window says
  assert.equal(run(st, "nmap -p- 10.9.9.9", dir)[0], ALLOW);
});

test("when the facts stop arriving, the gate opens", () => {
  const dir = tmp();
  const st = fresh();
  result(st, "nmap -sV 10.9.9.9", true);
  // the same ground, re-covered: nothing new, whatever it returns
  for (let i = 0; i < WINDOW; i++) result(st, "nmap -sV 10.9.9.9", true);
  assert.ok(inv.saturated(st, WINDOW));
  assert.equal(run(st, "sqlmap -u http://10.9.9.9/?id=1", dir)[0], ALLOW);
});

test("a thin surface opens the gate EARLY rather than stalling it", () => {
  // On a target that genuinely yields little the facts stop arriving at once, so
  // the window fills with zeros as fast as it can. That is correct, not a
  // loophole: the gate measures silence, and silence is what a thin target gives.
  const dir = tmp();
  const thin = fresh();
  // one discovery -- the web surface itself -- and then nothing
  for (let i = 0; i <= WINDOW; i++) result(thin, "curl http://10.9.9.9/", false);
  assert.ok(inv.saturated(thin, WINDOW));
  assert.equal(run(thin, "curl 'http://10.9.9.9/?f=../../etc/passwd'", dir)[0], ALLOW);

  // ...while a target still answering at the same experiment count is not open,
  // which is the comparison the word EARLY is making
  const rich = fresh();
  for (const c of [
    "nmap -sV 10.9.9.9", "gobuster dir -u http://10.9.9.9", "smbclient -N -L //10.9.9.9",
    "ldapsearch -x -H ldap://10.9.9.9", "redis-cli -h 10.9.9.9 INFO",
    "showmount -e 10.9.9.9", "snmpwalk -v2c -c public 10.9.9.9",
  ]) result(rich, c, true);
  assert.equal(rich.experiments, thin.experiments);
  assert.equal(inv.saturated(rich, WINDOW), false);
  assert.equal(run(rich, "sqlmap -u http://10.9.9.9/?id=1", dir)[0], BLOCK);
});

test("re-classifying a surface counts as progress", () => {
  // An empty scan does not mean the target is dead; it means the surface you
  // assumed is not the surface that is there. A label never seen before is a
  // fact even when nothing was reached.
  const st = fresh();
  assert.equal(result(st, "nmap -sV 10.9.9.9", true), true);
  assert.equal(result(st, "nmap -sV 10.9.9.9", true), false);
  assert.equal(result(st, "redis-cli -h 10.9.9.9 INFO", false), true);
  // ...but an unlabelled surface is not a discovery, whatever else it is
  const other = fresh();
  assert.deepEqual(classify.surfaces("frobnicate --widget", ROOT, "bash"), ["other"]);
  assert.equal(result(other, "frobnicate --widget", true), false);
});

test("recording the inventory row opens the gate for that asset", () => {
  // Cleared by doing what it asks. The gate waits for `unexplored`, because an
  // inventory that only lists what was found cannot say whether enumeration is
  // finished -- which is the whole point.
  const dir = tmp();
  const st = fresh();
  result(st, "nmap -sV 10.9.9.9", true);
  result(st, "gobuster dir -u http://10.9.9.9", true);
  assert.equal(run(st, "sqlmap -u http://10.9.9.9/?id=1", dir)[0], BLOCK);

  const observed: inv.Row = {
    asset: "10.9.9.9", function: "80/tcp open http", evidence: "call_1",
    kind: "observed", at: 2,
  };
  inv.record(dir, observed);
  inv.mirror(st, observed);
  // an OBSERVED row says what was found and so cannot open the gate
  assert.equal(run(st, "sqlmap -u http://10.9.9.9/?id=1", dir)[0], BLOCK);
  assert.ok(run(st, "sqlmap -u http://10.9.9.9/?id=1", dir)[1].includes("80/tcp open http"));

  const recorded: inv.Row = {
    asset: "10.9.9.9",
    function: "a login form that answers differently for a known user",
    evidence: "call_2",
    implies: "new credential",
    unexplored: "the /api routes the JS bundle names, and the cookie's signature",
    kind: "recorded",
    at: 2,
  };
  inv.record(dir, recorded);
  inv.mirror(st, recorded);
  assert.ok(inv.explored(st, "10.9.9.9"));
  assert.equal(run(st, "sqlmap -u http://10.9.9.9/?id=1", dir)[0], ALLOW);
  assert.deepEqual(inv.rows(dir, "10.9.9.9").map((r) => r.evidence), ["call_1", "call_2"]);
});

test("the clearing action is never blocked, and the gate fails open", () => {
  const dir = tmp();
  const st = fresh();
  result(st, "nmap -sV 10.9.9.9", true);
  // the tools that record the answer
  for (const tool of ["inventory", "hypothesis", "gap", "write", "read"]) {
    assert.ok(clearsABrake(tool, ""), tool);
    assert.notEqual(run(st, "", dir, tool)[0], BLOCK, tool);
  }
  // no run context -> the gate cannot read the surface rules, so it stays open
  assert.notEqual(
    pace("bash", "sqlmap -u http://10.9.9.9/?id=1", cfg, st, cfg.guard, cfg.safety)[0],
    BLOCK,
  );
  // and the operator can turn it off without touching the code
  const off = structuredClone(cfg);
  off.budget.inventory_gate = false;
  assert.notEqual(
    pace("bash", "sqlmap -u http://10.9.9.9/?id=1", off, st, off.guard, off.safety,
      { root: ROOT, rundir: dir })[0],
    BLOCK,
  );
});

test("under guard warn it warns instead of blocking", () => {
  // The verdict follows the operator's floor, like every other pacing stage.
  const dir = tmp();
  const st = fresh();
  result(st, "nmap -sV 10.9.9.9", true);
  const warn = structuredClone(cfg);
  warn.guard.mode = "warn";
  const [v] = pace("bash", "sqlmap -u http://10.9.9.9/?id=1", warn, st, warn.guard,
    warn.safety, { root: ROOT, rundir: dir });
  assert.equal(v, WARN);
});

test("the held-information half is a row too", () => {
  // The half that makes a chain visible, and the half that gets skipped: for each
  // credential, token, name, path or leaked string, what it PROVES.
  const dir = tmp();
  const st = fresh();
  const row: inv.Row = {
    asset: inv.HELD,
    function: "svc_backup:Summer2024 proves the password policy allows a season+year",
    evidence: "call_9",
    implies: "new credential: spray it across the other accounts",
    kind: "recorded",
    at: 4,
  };
  inv.record(dir, row);
  inv.mirror(st, row);
  const md = inv.render(dir, st);
  assert.ok(md.includes("held information"));
  assert.ok(md.includes("call_9"));
  assert.ok(md.includes("GENERATED"));
});
