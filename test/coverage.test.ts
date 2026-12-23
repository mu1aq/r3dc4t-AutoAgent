/** Coverage as a report axis, and the prompt's own two limits.
 *
 * A coverage claim needs a vocabulary the client already reads. Three of the
 * holes this closes were schema holes, not missing content, and the test for a
 * schema hole is that the question can be ASKED.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, existsSync, readlinkSync } from "node:fs";
import { parse as parseToml } from "smol-toml";
import * as coverage from "../src/coverage.ts";
import * as map from "../src/map.ts";
import { fresh } from "../src/state.ts";

test("which tactic reached this host is queryable", () => {
  // It existed only as the technique that achieved it, so the question a client
  // reads first had no field to read.
  const st = fresh();
  const m = map.fresh();
  const web = map.seen(m, "10.0.0.1", 0);
  coverage.record(st, ["web", "scan"], "observe", true, web, m);
  coverage.record(st, ["web", "injection"], "attack", false, web, m);
  coverage.record(st, ["web", "injection"], "attack", true, web, m);
  const rows = coverage.rows(st);
  const inj = rows.find((r) => r.surface === "injection")!;
  assert.equal(inj.tactic, "attack");
  assert.equal(inj.reached, 1);
  assert.equal(inj.unreached, 1);
  // Initial Access is `attack` crossed with `answered`, and the surface label is
  // the technique -- one field instead of two that must agree
  const md = coverage.render(st, m);
  assert.ok(md.includes("## Initial Access"));
  assert.ok(md.includes("injection: 1 answered"));
});

test("coverage answers which HOST was never reached on a surface", () => {
  const st = fresh();
  const m = map.fresh();
  const a = map.seen(m, "10.0.0.1", 0);
  const b = map.seen(m, "10.0.0.2", 0);
  coverage.record(st, ["smb"], "observe", true, a, m);
  coverage.record(st, ["smb"], "observe", false, b, m);
  const gaps = coverage.hostAxis(st, m);
  assert.deepEqual(gaps.smb, [b], "b never answered on smb");
  // a surface nobody worked anywhere is not a coverage gap
  assert.equal(gaps.kerberos, undefined);
});

test("the axis stays bounded, so it can live in state", () => {
  const st = fresh();
  for (let i = 0; i < 500; i++) {
    coverage.record(st, ["web"], "attack", i % 2 === 0);
  }
  assert.equal(Object.keys(st.axis).length, 2, "two keys, not five hundred");
});

test("Discovery is split from Reconnaissance, and Collection exists", () => {
  // `scan` and `enum` scored as one thing, so the outside-in and inside-out
  // views could not be reported separately. And staging data and pushing it out
  // were both `exfil`, of which only one is something an authorised test does.
  const d: any = parseToml(readFileSync("config/surfaces.toml", "utf8"));
  for (const l of ["discovery", "collection", "winenum", "winprivesc", "macenum"]) {
    assert.ok(d.labels.includes(l), `missing label: ${l}`);
  }
  // Defense Evasion and Impact stay ABSENT, as standing decisions
  for (const l of ["evasion", "impact", "defense-evasion"]) {
    assert.equal(d.labels.includes(l), false, `${l} is a standing decision to omit`);
  }
  // every label with a tactic is on the whitelist, or the gate silently never
  // fires for it
  for (const l of Object.keys(d.tactic)) {
    assert.ok(d.labels.includes(l), `tactic for an unknown label: ${l}`);
  }
});

test("the knowledge base is a skill pi can load, routed by the question", () => {
  // pi reads SKILL.md from a skill directory, and the name must be lowercase
  // with hyphens or the skill is dropped with a diagnostic nobody reads.
  const text = readFileSync("knowledge/SKILL.md", "utf8");
  const fm = /^---\n([\s\S]*?)\n---/.exec(text);
  assert.ok(fm, "no frontmatter");
  const name = /^name:\s*(.+)$/m.exec(fm[1])![1].trim();
  assert.match(name, /^[a-z0-9-]+$/);
  assert.ok(/^description:\s*\S/m.test(fm[1]));
  assert.ok(fm[1].length < 1200, "pi caps a description at 1024 characters");
  // ...reachable from .pi/skills by a RELATIVE link, because an absolute path
  // baked into generated state is how the generation before last lost its hook
  assert.equal(readlinkSync(".pi/skills/redcat-knowledge").startsWith("/"), false);
  // every route the router names exists. Four of eight pointed at files that did
  // not exist in the generation this is ported from.
  for (const f of [
    "reference/errors.md", "reference/protocols.md", "reference/artifacts.md",
    "reference/tooling.md", "probes/falsify.md", "probes/conclusiveness.md",
    "probes/position.md", "recipes/README.md",
  ]) {
    assert.ok(text.includes(f), `router does not name ${f}`);
    assert.ok(existsSync(`knowledge/${f}`), `router points at a missing ${f}`);
  }
});

test("the knowledge base carries no attack procedure either", () => {
  // Same rule as the prompt: these files say what a thing MEANS, never what to
  // run. A reference organised into steps becomes a playbook, and a playbook
  // gets followed instead of understood.
  const banned = [
    /\bnmap\s+-[sp]/i, /\bhydra\s+-l/i, /\bsqlmap\s+-u/i, /\bgobuster\s+(dir|vhost)\b/i,
    /\bffuf\s+-u\b/i, /\bnxc\s+(smb|winrm)\b/i, /\bevil-winrm\s+-i/i,
    /\bsecretsdump\b/i, /\bGetUserSPNs\b/i, /\bmsfconsole\b/i, /\/dev\/tcp\//,
  ];
  for (const f of [
    "SKILL.md", "reference/errors.md", "reference/protocols.md",
    "reference/artifacts.md", "reference/tooling.md", "probes/falsify.md",
    "probes/conclusiveness.md", "probes/position.md", "recipes/README.md",
  ]) {
    const t = readFileSync(`knowledge/${f}`, "utf8");
    for (const rx of banned) assert.equal(rx.test(t), false, `${f}: procedure-shaped ${rx}`);
  }
});

test("a research host is not an asset, or looking things up earns budget", () => {
  // The map is what complexity is counted from, and complexity scales the
  // per-hypothesis budget. Putting a vendor's docs site on the map would mean a
  // lookup bought a bigger budget -- the same reasoning that keeps a kb_* call
  // out of `experiments`.
  const st = fresh();
  const m = map.fresh();
  coverage.record(st, ["research"], "observe", false, "", m);
  coverage.record(st, ["local"], "observe", false, "", m);
  assert.deepEqual(Object.keys(m.assets), []);
  assert.equal(map.complexity(m).band, "low");
  // ...while an engagement target is
  coverage.record(st, ["web"], "observe", true, map.seen(m, "10.0.0.1", 0), m);
  assert.equal(Object.keys(m.assets).length, 1);
});
