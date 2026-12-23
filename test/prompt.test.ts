/** The prompt has exactly two limits, and they are the only two.
 *
 * An earlier generation enforced a tighter size rule than its own test and the
 * prompt lost its strategic reasoning for it -- ranking by expected value,
 * enumerating maximally before committing, re-classifying a surface after a thin
 * result. Reasoning obligations belong here however long they run; only
 * procedures are banned.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readlinkSync, statSync } from "node:fs";

const PROMPT = "prompt/system.md";
const text = readFileSync(PROMPT, "utf8");
// Whitespace-normalised, because these assertions are about CONTENT and the
// prompt is hard-wrapped: "the smallest\nthing that proves it" is the same
// sentence as "the smallest thing that proves it".
const flat = text.replace(/\s+/g, " ");

test("it stays under 20 KB", () => {
  const bytes = Buffer.byteLength(text, "utf8");
  assert.ok(bytes < 20480, `${bytes} bytes`);
});

test("it carries no attack procedure", () => {
  // A procedure is a command to run against a target. The prompt may name a
  // harness tool and may quote a classification string; it may not hand over a
  // step to execute.
  const banned = [
    /\bnmap\s+-/i, /\bhydra\s+-/i, /\bsqlmap\s+-/i, /\bmsfconsole\b/i,
    /\bgobuster\s+(dir|vhost|dns)\b/i, /\bffuf\s+-u\b/i, /\bnxc\s+(smb|winrm|ldap)\b/i,
    /\bimpacket-\w+/i, /\bevil-winrm\s+-/i, /\bcrackmapexec\b/i,
    /\bGetUserSPNs\b/i, /\bsecretsdump\b/i, /\bkerbrute\b/i,
    /\bchisel\s+(client|server)\b/i, /\bligolo-\w+\s+-/i,
    /\bpayload\s*=\s*/i, /\bbash\s+-i\s+>&/i, /\/dev\/tcp\//,
  ];
  for (const rx of banned) {
    assert.equal(rx.test(flat), false, `procedure-shaped: ${rx}`);
  }
});

test("it says the things the measured run proved it needs to say", () => {
  // Each of these is a lesson a live engagement paid for. Losing one in an edit
  // should be loud.
  for (const needle of [
    "Did the mechanism speak?",            // the evidence axis, in prose
    "ran-clean",                           // and the name of the fallback
    "A hypothesis you cannot falsify",     // falsifiability
    "Premature commitment",                // why a solvable target stalls
    "re-classify the surface",             // a thin result is a finding
    "literal IP or FQDN",                  // why the scope gate can read a command
    "audit trail",                         // destroying the deliverable
    "smallest thing that proves it",       // do not hoard
    'not always "get root"',               // the objective is not a constant
  ]) {
    assert.ok(flat.includes(needle), `missing: ${needle}`);
  }
});

test("pi loads it, through a relative symlink", () => {
  // `.pi/SYSTEM.md` replaces pi's own system prompt for the project. The link is
  // relative, because an absolute path baked into generated state is how the
  // generation before last lost its hook silently.
  const target = readlinkSync(".pi/SYSTEM.md");
  assert.equal(target.startsWith("/"), false, `absolute: ${target}`);
  assert.ok(statSync(".pi/SYSTEM.md").isFile());
  assert.equal(readFileSync(".pi/SYSTEM.md", "utf8"), text);
});

test("it claims no seniority", () => {
  // Experience buys confidence, and over-confidence is what this work dies of:
  // a command that exited zero read as a win, a test that never arrived read as
  // a refutation. The role is stated; the years are not.
  assert.equal(/\b\d+\s*(years?|yr)\b/i.test(flat), false);
  assert.equal(/\b(veteran|senior|expert|seasoned|world-class|elite)\b/i.test(flat), false);
  assert.ok(flat.includes("autonomous red-team operator"));
});

test("the operational supplement has its own limit, and is a separate file on purpose", () => {
  // `prompt/system.md` is at its decided 20 KB limit, and that limit has a
  // reason: an earlier, TIGHTER rule cost the prompt its strategic reasoning.
  // What is answerable-for is a different kind of rule from how to think, so it
  // is a different file with its own cap rather than a quiet raise of this one.
  //
  // pi appends `.pi/APPEND_SYSTEM.md` to the system prompt. Because
  // `.pi/SYSTEM.md` already REPLACED pi's coding-assistant preamble, appending
  // here reintroduces nothing -- which is the only reason this mechanism is
  // acceptable at all.
  const ops = readFileSync("prompt/operations.md", "utf8");
  const bytes = Buffer.byteLength(ops, "utf8");
  assert.ok(bytes < 8192, `${bytes} bytes: the supplement has a limit too`);
  const target = readlinkSync(".pi/APPEND_SYSTEM.md");
  assert.equal(target.startsWith("/"), false, `absolute: ${target}`);
  assert.equal(readFileSync(".pi/APPEND_SYSTEM.md", "utf8"), ops);

  // It carries no attack procedure either. Same rule, same reason.
  const flatOps = ops.replace(/\s+/g, " ");
  for (const rx of [
    /\bnmap\s+-[sp]/i, /\bhydra\s+-l/i, /\bsqlmap\s+-u/i, /\bgobuster\s+(dir|vhost)\b/i,
    /\bffuf\s+-u\b/i, /\bevil-winrm\s+-i/i, /\bsecretsdump\b/i, /\/dev\/tcp\//,
  ]) assert.equal(rx.test(flatOps), false, `procedure-shaped: ${rx}`);

  // Each of these is a thing a firm is answerable for and one operator could
  // ignore. Losing one in an edit should be loud.
  for (const needle of [
    "ask_operator",                       // the brakes can block and warn, not ask
    "Demonstrate, do not HOARD",          // the smallest thing that proves it
    "Omitting it is worse than causing it", // an outage
    "PER PRINCIPAL",                      // how a lockout counts
    "never traverses a proxy",            // why a raw-socket scan is refused
    "UNSUPPORTED — never CONFIRMED",      // the verifier
  ]) assert.ok(flatOps.includes(needle), `missing: ${needle}`);

  // ...and the two files do not contradict each other about the core limit
  assert.ok(ops.includes("20 KB"), "the supplement states why it exists");
});
