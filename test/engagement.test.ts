/** Is the engagement record coherent, and what happens if it is not?
 *
 * The checker's value is in the WRONG category, not the BLOCKS one: the gate
 * already enforces what blocks, and what it cannot catch is a mistake that looks
 * like a decision. A scope entry that parses as nothing matches nothing, and the
 * engagement is silently narrower than it reads.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { parse as parseToml } from "smol-toml";
import { load as loadConfig } from "../src/config.ts";
import {
  LAB_CLIENT, ScaffoldRefused, blocking, check, render, scaffoldLab,
} from "../src/engagement.ts";

const ROOT = ".";
const cfg = loadConfig(ROOT);
const NOW = new Date("2026-12-23T12:00:00Z");

const ok = (over: any = {}) => ({
  client: "Acme", authorized_by: "jane@acme.com",
  window: { start: "2026-12-01T00:00:00Z", end: "2027-01-30T00:00:00Z" },
  scope: { allow: ["10.9.9.9"], deny: [] },
  ...over,
});

const find = (ps: ReturnType<typeof check>, field: string) =>
  ps.filter((p) => p.field === field);

test("a coherent record reports nothing that blocks or is wrong", () => {
  const ps = check(ok({ objective: { kind: "flags", count: 1 } }), cfg, ROOT, NOW);
  assert.equal(blocking(ps), false);
  assert.deepEqual(ps.filter((p) => p.severity === "wrong"), []);
  // ...and the renderer says what COHERENT is not
  assert.ok(render([], "x").includes("not the same as CORRECT"));
  assert.ok(render([], "x").includes("only a person can put it there"));
});

test("every missing authorization field is named, not just 'no record'", () => {
  // `authState` collapses four absences into one word. An operator fixing it
  // needs to know WHICH.
  const ps = check({ client: "Acme" } as any, cfg, ROOT, NOW);
  assert.ok(blocking(ps));
  for (const f of ["authorized_by", "window.start", "window.end"]) {
    assert.equal(find(ps, f).length, 1, f);
  }
  assert.equal(find(ps, "client").length, 0, "client is present and is not reported");
  // no file at all is its own line, with the command that fixes it
  const none = check(null, cfg, ROOT, NOW);
  assert.ok(find(none, "(file)")[0].so.includes("engagement.example.toml"));
});

test("a window that has closed is named as the line it is", () => {
  const ps = check(ok({ window: { start: "2020-01-01T00:00:00Z", end: "2020-01-02T00:00:00Z" } }),
    cfg, ROOT, NOW);
  const w = find(ps, "window.end")[0];
  assert.equal(w.severity, "blocks");
  assert.ok(w.so.includes("no longer authorised testing"));
  // not-yet and unreadable are distinct, because three of them look identical
  // from a boolean
  assert.equal(
    find(check(ok({ window: { start: "2099-01-01T00:00:00Z", end: "2099-02-01T00:00:00Z" } }),
      cfg, ROOT, NOW), "window.start")[0].severity, "blocks");
  assert.ok(find(check(ok({ window: { start: "not a date", end: "nor this" } }),
    cfg, ROOT, NOW), "window").length === 1);
});

test("a scope entry that matches nothing is WRONG, because nothing errors", () => {
  const ps = check(ok({
    scope: { allow: ["10.0.0.0/8", "web01", "not a host!", "10.0.0.0/99"], deny: [] },
  }), cfg, ROOT, NOW);
  assert.equal(blocking(ps), false, "a bad entry does not block; it narrows");
  assert.ok(find(ps, "scope.allow[1]")[0].says.includes("has no dot"));
  assert.ok(find(ps, "scope.allow[2]")[0].says.includes("neither an address"));
  assert.ok(find(ps, "scope.allow[3]")[0].says.includes("prefix length"));
  assert.ok(find(ps, "scope.allow[1]")[0].so.includes("SILENTLY NARROWER"));
  // a valid CIDR and a real hostname report nothing
  assert.deepEqual(
    check(ok({ scope: { allow: ["10.0.0.0/8", "api.client.com", "*.client.com", "localhost"], deny: [] } }),
      cfg, ROOT, NOW).filter((p) => p.field.startsWith("scope.allow[")), []);
});

test("a deny entry that matches nothing is the dangerous direction", () => {
  const ps = check(ok({ scope: { allow: ["10.9.9.9"], deny: ["prod"] } }), cfg, ROOT, NOW);
  assert.ok(find(ps, "scope.deny[0]")[0].so.includes("is not excluded"));
});

test("an allow inside a deny is dead text that reads as in scope", () => {
  const ps = check(ok({
    scope: { allow: ["10.0.0.5", "10.9.9.9"], deny: ["10.0.0.0/16"] },
  }), cfg, ROOT, NOW);
  const s = find(ps, "scope").map((p) => p.says).join(" ");
  assert.ok(s.includes('allow "10.0.0.5" is inside deny "10.0.0.0/16"'), s);
  assert.equal(s.includes("10.9.9.9"), false, "the entry outside the deny is fine");
});

test("an empty allow list blocks, because nothing can be touched", () => {
  const ps = check(ok({ scope: { allow: [], deny: [] } }), cfg, ROOT, NOW);
  assert.ok(blocking(ps));
  assert.ok(find(ps, "scope.allow")[0].so.includes("cannot touch anything"));
});

test("a scope that names the never-list is a NOTE, and says why", () => {
  // Expected on a lab against loopback; a mistake on a client. The checker cannot
  // tell which, so it states the fact and the consequence.
  const ps = check(ok({ scope: { allow: ["127.0.0.1", "169.254.169.254"], deny: [] } }),
    cfg, ROOT, NOW);
  const notes = find(ps, "scope.allow").map((p) => p.so).join(" ");
  assert.ok(notes.includes("THIS machine's credentials"), notes);
  assert.ok(notes.includes("whatever the allow list says"));
});

test("an objective that can never be met is WRONG, and the label is checked", () => {
  // `objective.surfaces = ["wbe"]` is never met and nothing says why: no result
  // will ever carry a label that is not on the whitelist.
  const ps = check(ok({ objective: { kind: "coverage", surfaces: ["web", "wbe"] } }),
    cfg, ROOT, NOW);
  assert.ok(find(ps, "objective.surfaces")[0].says.includes('"wbe"'));
  assert.ok(find(ps, "objective.surfaces")[0].so.includes("closed whitelist"));
  // a coverage objective with no surfaces cannot produce the tier-2 bar
  assert.ok(find(check(ok({ objective: { kind: "coverage" } }), cfg, ROOT, NOW),
    "objective.surfaces")[0].so.includes("defensible negative"));
  // an unknown kind DISCARDS the whole block, which is worse than wrong
  const bad = find(check(ok({ objective: { kind: "vibes" } }), cfg, ROOT, NOW),
    "objective.kind")[0];
  assert.equal(bad.severity, "blocks");
  assert.ok(bad.so.includes("DISCARDED"));
  // require_access has a shape, and a wrong one never matches a proven claim
  assert.ok(find(check(ok({ objective: { kind: "access", require_access: ["root on web01"] } }),
    cfg, ROOT, NOW), "objective.require_access")[0].says.includes("<principal>@<asset>"));
  assert.deepEqual(
    check(ok({ objective: { kind: "access", require_access: ["root@web01"] } }), cfg, ROOT, NOW)
      .filter((p) => p.field === "objective.require_access"), []);
  // no block at all is a note, not an error: the ceiling is still a stop
  assert.ok(find(check(ok(), cfg, ROOT, NOW), "objective")[0].so.includes("`--loop` refuses"));
});

test("a cloud entry that scopes nothing is named", () => {
  // A command against the wrong account looks identical to one against the right
  // account, with no error to notice afterwards.
  const ps = check(ok({
    scope: {
      allow: ["10.9.9.9"], deny: [],
      cloud: { allow: [{ provider: "amazon", account: "12345" }, { provider: "aws" }] },
    },
  }), cfg, ROOT, NOW);
  assert.ok(find(ps, "scope.cloud.allow[0].provider")[0].says.includes("amazon"));
  assert.ok(find(ps, "scope.cloud.allow[1]")[0].says.includes("neither an account nor a prefix"));
  // a 12-digit account on a valid provider is fine; a short one is not
  assert.ok(find(check(ok({
    scope: { allow: ["10.9.9.9"], deny: [], cloud: { allow: [{ provider: "aws", account: "123" }] } },
  }), cfg, ROOT, NOW), "scope.cloud.allow[0].account")[0].says.includes("12-digit"));
});

test("egress is checked against the FROZEN CONFIG, not the engagement", () => {
  const proxied = structuredClone(cfg);
  proxied.egress = { route: "redirector", via: "" };
  const ps = check(ok(), proxied, ROOT, NOW);
  assert.ok(find(ps, "egress.via (config)")[0].says.includes('route is "redirector"'));
  // direct is a NOTE and says it is a posture rather than a gap
  assert.ok(find(check(ok(), cfg, ROOT, NOW), "egress.route (config)")[0]
    .so.includes("honest posture"));
});

// ── the scaffold, which generates an AUTHORIZATION RECORD ───────────────────

test("the scaffold refuses anything but a lab", () => {
  // Generating an authorization record is, in any other context, forging one.
  assert.throws(() => scaffoldLab([{ name: "x", address: "10.0.0.1" }], { provider: "htb" }),
    (e: Error) => e instanceof ScaffoldRefused && /only defensible for a LAB/.test(e.message));
  assert.throws(
    () => scaffoldLab([{ name: "x", address: "10.0.0.1" }], { profile: "lab", provider: "htb", exists: true }),
    (e: Error) => e instanceof ScaffoldRefused && /already exists/.test(e.message));
  assert.throws(() => scaffoldLab([], { profile: "lab", provider: "htb" }),
    (e: Error) => e instanceof ScaffoldRefused && /at least one target/.test(e.message));
  // and it will not write an address that matches nothing
  assert.throws(() => scaffoldLab([{ name: "x", address: "not a host!" }], { profile: "lab", provider: "htb" }),
    (e: Error) => e instanceof ScaffoldRefused && /neither an address/.test(e.message));
  // and it refuses to invent a provider: this file does not know which lab you
  // are on, which is the platform leak the contract exists to prevent
  assert.throws(() => scaffoldLab([{ name: "x", address: "10.0.0.1" }], { profile: "lab" }),
    (e: Error) => e instanceof ScaffoldRefused && /name the provider/.test(e.message));
});

test("what it writes says what it is, in the field read first", () => {
  // The `client` line is the whole defence against the file being used as a
  // client record, because nothing here can tell the difference.
  const body = scaffoldLab(
    [{ name: "Handler", address: "10.129.1.5" }, { name: "Keeper", address: "10.129.2.9" }],
    { profile: "lab", provider: "htb", now: NOW, days: 7 },
  );
  assert.ok(body.includes(`client = "${LAB_CLIENT}"`));
  assert.ok(body.includes("MUST NOT BE USED AS ONE"));
  assert.ok(body.includes('allow = ["10.129.1.5", "10.129.2.9"]'));
  assert.ok(body.includes('start = "2026-12-23T12:00:00Z"'));
  assert.ok(body.includes('end = "2026-12-30T12:00:00Z"'));
  // both targets reach the provider block, and from the RECORD rather than a
  // dashboard
  assert.ok(body.includes('address = "10.129.2.9"'));
  assert.ok(body.includes("never from a dashboard"));

  // ...and the thing it writes passes the checker, which is the point of writing
  // it: a scaffold that produces a record the checker rejects is worse than none.
  const ps = check(parseToml(body) as any, cfg, ROOT, NOW);
  assert.equal(blocking(ps), false, render(ps, "scaffold"));
  assert.deepEqual(ps.filter((p) => p.severity === "wrong"), [], render(ps, "scaffold"));
});
