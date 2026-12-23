/** The three things a firm is answerable for that one operator could ignore:
 * what we hold, what we broke, and whose data we touched.
 *
 * Each one is the same shape of failure -- the information existed and nothing
 * said it out loud -- and each would be found later, by someone else, in a
 * conversation nobody wants to have.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clockSource, windowRemaining } from "../src/config.ts";
import * as creds from "../src/credentials.ts";
import * as impact from "../src/impact.ts";
import * as privacy from "../src/privacy.ts";
import * as retention from "../src/retention.ts";

const HOUR = 3600_000;

test("a credential has a LIFETIME, and a dead one is not the target refusing us", () => {
  // The map's trust edges cannot go stale on their own, so the agent walks a path
  // that stopped existing and reads the failure as the target refusing it -- a
  // false fact about the client's posture, which every later decision reads.
  const s = creds.fresh();
  const t0 = Date.now();
  const ticket = creds.add(s, {
    kind: "ticket", principal: "svc_sql@CORP", secret: "blob", evidence: "call_4", now: t0,
  });
  assert.equal(ticket.expiresAt, t0 + 10 * HOUR, "a Kerberos TGT's default lifetime");
  assert.equal(creds.freshness(ticket, t0), "live");
  assert.equal(creds.freshness(ticket, t0 + 11 * HOUR), "expired");
  const warn = creds.staleWarning(ticket, t0 + 11 * HOUR);
  assert.ok(warn.includes("says nothing about the target"));
  // ...and a password has no clock lifetime, so its freshness is UNKNOWN rather
  // than live: a failure with it is genuinely ambiguous, and saying so is the
  // honest answer
  const pw = creds.add(s, {
    kind: "password", principal: "alice", secret: "Summer2024!", evidence: "call_5", now: t0,
  });
  assert.equal(pw.expiresAt, undefined);
  assert.equal(creds.freshness(pw, t0 + 100 * HOUR), "unknown");
  assert.equal(creds.staleWarning(pw, t0 + 100 * HOUR), "");
});

test("a lockout counts per PRINCIPAL, which the burst counter cannot", () => {
  // One password sprayed across twenty hosts is twenty attempts on ONE account,
  // and the per-asset burst counter sees twenty hosts with one each. A lockout
  // changes the client's environment and is an INCIDENT, not a result.
  const s = creds.fresh();
  creds.add(s, { kind: "password", principal: "svc_backup", secret: "x", evidence: "c" });
  for (let i = 0; i < 2; i++) creds.attempt(s, "svc_backup", true);
  assert.equal(creds.lockoutRisk(s, "svc_backup", { limit: 3 }), "");
  creds.attempt(s, "svc_backup", true);
  const risk = creds.lockoutRisk(s, "svc_backup", { limit: 3 });
  assert.ok(risk.includes("PER PRINCIPAL"));
  assert.ok(risk.includes("INCIDENT"));
  // a different principal is a different account
  assert.equal(creds.lockoutRisk(s, "alice", { limit: 3 }), "");
  // and a success does not count toward a lockout
  const ok = creds.fresh();
  for (let i = 0; i < 9; i++) creds.attempt(ok, "alice", false);
  assert.equal(creds.lockoutRisk(ok, "alice", { limit: 3 }), "");
});

test("the store keeps a fingerprint and the report names which, never what", () => {
  // A report that printed them would hand a client's credentials to everyone the
  // report is sent to. The fingerprint is enough to prove the same credential was
  // used twice.
  const dir = mkdtempSync(join(tmpdir(), "redcat-cr-"));
  const s = creds.fresh();
  const c = creds.add(s, {
    kind: "nthash", principal: "CORP\\svc", secret: "aad3b435b51404eeaad3b435b51404ee",
    evidence: "call_9",
  });
  assert.equal(JSON.stringify(s).includes("aad3b435b51404ee"), false,
    "the secret is not in the store");
  const where = creds.stash(dir, c, "aad3b435b51404eeaad3b435b51404ee");
  assert.ok(where.startsWith("loot/"), "and it IS in loot/, which deletion covers");
  assert.ok(readFileSync(join(dir, where), "utf8").includes("aad3b435b51404ee"));
  const line = creds.forReport(s)[0];
  assert.ok(line.includes("sha256:"));
  assert.equal(line.includes("aad3b435b51404eeaad3b435b51404ee"), false);
  creds.save(dir, s);
  assert.equal(Object.keys(creds.load(dir).creds).length, 1);
});

test("a service that STOPPED answering is noticed, and a refusal is not an outage", () => {
  // A service that refuses us is UP. Counting a refusal as a failure to reach
  // would report an outage every time an engagement met a working access control.
  const w = impact.fresh();
  const t = Date.now();
  assert.equal(impact.record(w, {
    asset: "web01", surface: "web", reached: true, reason: "service-enumerated", at: t,
  }).kind, "none");
  // a refusal: the mechanism answered
  assert.equal(impact.record(w, {
    asset: "web01", surface: "web", reached: true, reason: "refused-by-mechanism", at: t + 1000,
  }).kind, "none");
  // two timeouts is not yet an outage
  for (let i = 1; i <= 2; i++) {
    assert.equal(impact.record(w, {
      asset: "web01", surface: "web", reached: false, reason: "timeout", at: t + 1000 * i + 2000,
    }).kind, "none");
  }
  const ev = impact.record(w, {
    asset: "web01", surface: "web", reached: false, reason: "transport", at: t + 10_000,
  });
  assert.equal(ev.kind, "outage");
  assert.ok(ev.message.includes("HAS STOPPED ANSWERING"));
  assert.ok(ev.message.includes("Omitting an outage is worse than causing one"));
  // ...and the recovery carries both timestamps, which is what the report needs
  const rec = impact.record(w, {
    asset: "web01", surface: "web", reached: true, reason: "service-enumerated", at: t + 70_000,
  });
  assert.equal(rec.kind, "recovery");
  assert.ok(rec.message.includes("ANSWERING AGAIN"));
  assert.equal(impact.stillDown(w).length, 0);
  assert.ok(impact.forReport(w)[0].includes("recovered"));
});

test("something that never answered cannot have STOPPED answering", () => {
  // A filtered port is not an outage we caused, and reporting one would make
  // every scan of a firewalled host an incident.
  const w = impact.fresh();
  const t = Date.now();
  for (let i = 0; i < 6; i++) {
    assert.equal(impact.record(w, {
      asset: "fw01", surface: "smb", reached: false, reason: "timeout", at: t + i * 1000,
    }).kind, "none");
  }
  assert.deepEqual(w.outages, []);
  assert.ok(impact.forReport(w)[0].includes("No service stopped answering"));
});

test("personal data is recorded as CATEGORIES, never as contents", () => {
  // Putting the matching text in a return value would travel into a transcript, a
  // summary and a log: three more copies of the thing nobody wanted copied.
  const dump = [
    "id,first_name,email,phone,password_hash",
    "1,Alice,alice@client.com,010-1234-5678,$2b$12$abcdefghijklmnop",
    "2,Bob,bob@client.com,010-8765-4321,$2b$12$ponmlkjihgfedcba",
  ].join("\n");
  const s = privacy.scan(dump);
  assert.ok(s.categories.includes("email"));
  assert.ok(s.categories.includes("credential"));
  assert.ok(s.categories.includes("name"));
  assert.equal(JSON.stringify(s).includes("alice@client.com"), false,
    "the scan must not carry the matches");
  const md = privacy.forReport([{ asset: "db01", categories: s.categories, evidence: "call_7" }]);
  assert.equal(md.join("\n").includes("alice@client.com"), false);
  assert.ok(md.join("\n").includes("db01"));
});

test("demonstrate, do not HOARD", () => {
  // The evidence for a finding is the smallest thing that proves it. One row
  // proves the injection; the table proves the same thing and makes the run a
  // data breach of its own.
  const rows = Array.from({ length: 400 }, (_, i) =>
    `${i},user${i},user${i}@client.com,010-0000-0000,hash`).join("\n");
  const s = privacy.scan(rows);
  const warn = privacy.hoarding(s, rows.length, { maxRows: 50 });
  assert.ok(warn.includes("Demonstrate, do not HOARD"));
  assert.ok(warn.includes("LIMIT"));
  assert.ok(warn.includes("A transcript is not"),
    "deleting the run directory does not delete the transcript");
  // a small, clean result says nothing
  assert.equal(privacy.hoarding(privacy.scan("22/tcp open ssh"), 20, {}), "");
});

test("the window closing MID-RUN is a state, and the clock is recorded", () => {
  // Past the window the gate blocks every target action, which is correct and is
  // also the worst way to find out: one tool call at a time, with no chance to
  // write the report from what is already recorded.
  const eng = {
    client: "x", authorized_by: "y",
    window: { start: "2020-01-01T00:00:00Z", end: "2020-01-02T00:00:00Z" },
  };
  assert.equal(windowRemaining(eng as any), null, "an expired window has no remaining");
  const now = new Date();
  const soon = {
    client: "x", authorized_by: "y",
    window: {
      start: new Date(now.getTime() - HOUR).toISOString(),
      end: new Date(now.getTime() + 10 * 60_000).toISOString(),
    },
  };
  const left = windowRemaining(soon as any, now);
  assert.ok(left !== null && left <= 10 && left >= 9, String(left));

  // The clock the window is enforced against. Nothing here can fix a wrong one;
  // recording what the run TRUSTED is what a later dispute can read.
  const c = clockSource(() => "yes yes");
  assert.ok(c.now.includes("T"));
  assert.ok(c.synchronised.length > 0);
  const none = clockSource(() => { throw new Error("not installed"); });
  assert.ok(none.synchronised.startsWith("unknown"),
    "a host that cannot say is not a host with a wrong clock");
});

test("retention never removes what a finding references", () => {
  // The generation before last kept every byte forever: 2.5 GB, one run at 1.1 GB,
  // ten timestamped copies. And the obvious fix is worse -- a prune that removes
  // the oldest files takes the evidence a finding cites, and a finding whose
  // evidence is gone is a claim nobody can check.
  const dir = mkdtempSync(join(tmpdir(), "redcat-ret-"));
  for (const d of ["findings", "findings/exchanges", "loot", "tmp", "logs", "recon"]) {
    mkdirSync(join(dir, d), { recursive: true });
  }
  writeFileSync(join(dir, "findings", "F1.json"), JSON.stringify({
    id: "F1", title: "anonymous share", evidence: ["call_7"],
  }));
  writeFileSync(join(dir, "findings", "exchanges", "call_7.txt"), "the captured exchange");
  writeFileSync(join(dir, "loot", "dump.sql"), "x".repeat(2000));
  writeFileSync(join(dir, "tmp", "scratch.txt"), "y".repeat(500));
  writeFileSync(join(dir, "journal.md"), "what happened");

  // make the prunable ones old
  const old = new Date(Date.now() - 200 * 86_400_000);
  for (const f of ["loot/dump.sql", "tmp/scratch.txt", "findings/exchanges/call_7.txt"]) {
    utimesSync(join(dir, f), old, old);
  }

  const pl = retention.plan(dir, { keepDays: 90 });
  assert.ok(pl.protectedPaths.includes(join("findings", "exchanges", "call_7.txt")),
    "the evidence an id names is protected without the finding knowing where it is");
  const removable = pl.removable.map((r) => r.path);
  assert.ok(removable.includes(join("loot", "dump.sql")));
  assert.ok(removable.includes(join("tmp", "scratch.txt")));
  assert.equal(removable.includes(join("findings", "exchanges", "call_7.txt")), false,
    "a prune must not take the evidence a finding cites");
  // the memory is never pruned by age, whatever its mtime
  assert.ok(pl.kept.some((k) => k.path === "journal.md" && k.why.includes("memory")));

  // deciding and deleting are two calls, because deleting a client's engagement
  // data is irreversible
  assert.ok(existsSync(join(dir, "loot", "dump.sql")), "plan() removes nothing");
  const r = retention.apply(dir, pl);
  assert.equal(r.removed, 2);
  assert.equal(existsSync(join(dir, "loot", "dump.sql")), false);
  assert.ok(existsSync(join(dir, "findings", "exchanges", "call_7.txt")));
  assert.ok(retention.handover(dir).includes("rm -rf"));
  assert.ok(retention.handover(dir).includes("which is not"),
    "it says what deletion does NOT cover");
});
