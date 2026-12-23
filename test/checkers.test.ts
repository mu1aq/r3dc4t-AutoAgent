/** The checkers.
 *
 * redcat5's suite could not see a platform leak, a provider that did not satisfy
 * its contract, or a net-reaching tool missing from the gate. THAT IS WHY ALL
 * THREE PASSED A GREEN SUITE. These tests check the SHAPE of the codebase rather
 * than the behaviour of one function, which is the only way to catch a defect
 * whose symptom is an absence.
 *
 * Each one of these can be argued with. A check cannot settle a judgement -- but
 * it can count the lists, name the file that grew one, and make the next person
 * decide on purpose rather than by not noticing.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { check, capabilities, declared, sessionId } from "../src/provider.ts";
import { htb } from "../src/providers/htb.ts";

const DEPENDENCIES = declared(".", (f) => parseToml(readFileSync(f, "utf8")));

const SRC = "src";
const EXT = "ext";

function filesUnder(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) filesUnder(p, out);
    else if (e.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

const sources = () => [...filesUnder(SRC), ...filesUnder(EXT)];
const read = (p: string) => readFileSync(p, "utf8");

/** Comments carry the reasons in this codebase, and a reason that mentions a
 * pattern is not the pattern. Every structural check strips them first. */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n").filter((l) => !/^\s*(\/\/|\*)/.test(l)).join("\n");
}

test("no module reads another platform's config", () => {
  // Four places in redcat5's generic layer read HTB's own config section or
  // name, so a NEW provider's stop-on-solve behaviour was decided by HTB's
  // settings. The contract was documented and never enforced.
  const leaks: string[] = [];
  for (const f of sources()) {
    if (f.startsWith(join(SRC, "providers"))) continue; // a provider may know itself
    const body = code(read(f));
    for (const name of ["htb", "hackthebox", "tryhackme", "vulnhub", "offsec"]) {
      const re = new RegExp(`['"\`][^'"\`]*\\b${name}\\b`, "i");
      if (re.test(body)) leaks.push(`${f}: names "${name}" in a string`);
    }
  }
  assert.deepEqual(leaks, [], leaks.join("\n"));
});

test("every provider implements every function in the contract", () => {
  // A provider that omits one is a crash at the moment it is needed; one that
  // states an absence is a fact the loop can act on.
  assert.deepEqual(check(htb({})), []);
  assert.deepEqual(check({} as any).length > 0, true);
  assert.ok(check(null).includes("targets"));
  // ...and every file in providers/ exports one that satisfies it
  for (const f of filesUnder(join(SRC, "providers"))) {
    assert.ok(/export function \w+\([^)]*\)\s*:\s*Provider/.test(read(f)),
      `${f} does not export a Provider factory`);
  }
});

test("no tool that reaches the network is outside decide()", () => {
  // The previous generation named the four tools it DID check, so every MCP tool
  // skipped the scope, exfil and destructive checks. The inversion is the fix;
  // this is the check that the inversion is still in place.
  // On the CODE, not the comments: the comment explaining the inversion names
  // the thing it replaced, which is the whole point of the comment.
  const verdicts = code(read(join(SRC, "verdicts.ts")));
  assert.ok(/LOCAL_TOOLS/.test(verdicts), "the list must name what is LOCAL");
  assert.equal(/TARGET_TOOLS/.test(verdicts), false,
    "an allow list of target tools is the hole, not the fix");
  assert.ok(/return !LOCAL_TOOLS\.has/.test(verdicts),
    "reachesNetwork must be the NEGATION of a local list");

  // Every tool registered anywhere either reaches the network and is therefore
  // checked, or is named as bookkeeping. A new tool that is neither is the
  // defect this catches.
  const registered: string[] = [];
  for (const f of filesUnder(EXT)) {
    for (const m of read(f).matchAll(/name:\s*"([a-z0-9_]+)"/g)) registered.push(m[1]);
  }
  assert.ok(registered.length > 15, `only ${registered.length} tools found`);
  const harness = [...(verdicts.match(/HARNESS_TOOLS = new Set\(\[([\s\S]*?)\]\)/)?.[1] ?? "")
    .matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
  // `bg_start` must NOT be exempt: it runs a command that reaches the target.
  assert.equal(harness.includes("bg_start"), false,
    "bg_start reaches the target and must be gated like bash");
  assert.ok(harness.includes("bg_poll"), "a poll is bookkeeping and must not trip a brake");
  // and the gate reads bg_start's command the way it reads bash's
  assert.ok(/t === "bash" \|\| t === "bg_start"/.test(read(join(EXT, "redcat.ts"))),
    "commandOf must read bg_start's command, or a background shell is outside the gate");
});

test("no absolute path is baked into generated state", () => {
  // The generation before last wrote an absolute hook path into every run's
  // settings, and when the home directory changed every hook died SILENTLY,
  // taking logging and the guard with it.
  //
  // The previous version of this check stripped every string literal before
  // grepping -- and a path is ALWAYS a string literal, which is the one thing the
  // rule exists to catch. So this one looks INSIDE literals, and exempts the
  // places an absolute path is a fact about the system rather than generated
  // state.
  const allowed = [
    /\/dev\//, /\/proc\//, /\/etc\/(passwd|shadow|os-release|sudoers|crontab)/,
    /\/bin\/(sh|bash)/, /\/usr\/(bin|sbin)\//, /\/var\/(run|log|www)\//,
    /\/System\/Volumes/, /\/Library\//, /\/tmp\b/, /\/run\/engagement/,
    /\/\.penelope/, /\/\.ssh\//, /\/root\b/, /\/home\b/, /\/mnt\b/, /\/opt\b/,
    /^\/$/,
  ];
  const bad: string[] = [];
  for (const f of sources()) {
    const body = code(read(f));
    for (const m of body.matchAll(/["'`](\/[A-Za-z][\w./-]*)["'`]/g)) {
      const p = m[1];
      if (allowed.some((a) => a.test(p))) continue;
      // A URL ROUTE is not a filesystem path, and the shape tells them apart: a
      // single segment with no extension (`/search`, `/doc`) is a route, and a
      // baked filesystem path has depth or a suffix (`/home/kali/x`,
      // `/opt/x.json`). Treating routes as baked paths would make this check cry
      // wolf about the one thing it has to be believed about.
      if (/^\/[A-Za-z][\w-]*$/.test(p)) continue;
      bad.push(`${f}: ${p}`);
    }
  }
  assert.deepEqual(bad, [], `an absolute path in a literal:\n${bad.join("\n")}`);
});

test("every knob in the config has a reader", () => {
  // The previous generation shipped 302 lines of knobs and several had no
  // reader. A knob nothing reads is a wish.
  const cfg: any = parseToml(read("config/defaults.toml"));
  const body = sources().map(read).join("\n") + read("bin/redcat.ts");
  const missing: string[] = [];
  const walk = (obj: any, path: string[] = []) => {
    for (const [k, v] of Object.entries(obj)) {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        walk(v, [...path, k]);
        continue;
      }
      // Read by its own name, or by the section it is in when the section is
      // destructured. Both forms are how these are actually read.
      const re = new RegExp(`\\b${k}\\b`);
      if (!re.test(body)) missing.push([...path, k].join("."));
    }
  };
  walk(cfg);
  // meta.* is documentation about the config itself and is read by the release
  // workflow rather than by the harness.
  const real = missing.filter((m) => !m.startsWith("meta."));
  assert.deepEqual(real, [], `a knob nothing reads:\n${real.join("\n")}`);
});

test("the goal's four forbidden shapes are counted, not assumed", () => {
  // The goal forbids four shapes and nothing could see them: a rule naming a
  // PRODUCT rather than a class, an enumerated LIST where a class would do, a
  // COMMAND where an intent would do, and a PLAYBOOK. Three of the four have
  // each been written here and replaced.
  //
  // A check cannot settle the judgement. It can count the lists and name the
  // file that grew one, which is what makes the next person decide on purpose.
  const sets: Array<{ file: string; name: string; size: number }> = [];
  for (const f of sources()) {
    const body = code(read(f));
    for (const m of body.matchAll(/(?:const|export const)\s+([A-Z_][A-Z0-9_]*)\s*(?::[^=]+)?=\s*(new Set\(\[|\[)([\s\S]*?)\]/g)) {
      const items = (m[3].match(/["'`]/g)?.length ?? 0) / 2;
      sets.push({ file: f, name: m[1], size: Math.round(items) });
    }
  }
  // The known large ones are deliberate and each has its reason in the file:
  // NET_TOOLS is what counts as reaching the network (breadth is the point),
  // the surface labels are a closed whitelist, and the intent vocabulary is
  // keyed by question.
  const deliberate = new Set([
    "NET_TOOLS", "LOCAL_TOOLS", "DEBATE_SAFE", "HARNESS_TOOLS", "CLASSES",
    "STAGES", "MOVES", "INTENTS", "TACTICS", "DIALECTS", "USERLANDS", "KINDS",
    "CATEGORIES", "STRONG", "CORROBORATING", "CLOUD_IDENTIFIERS", "PROVIDERS",
    "REQUIRED", "ROLES", "DIRS", "NEVER", "PRIVATE", "DEPENDENCIES", "PROBES",
    "BILLED", "ASSUME", "UNPROXYABLE", "DETECT", "DOWN", "RESEARCH_PREFIXES",
    "PROSE_FLAGS", "RECORD_CMDS", "WRITERS", "CONTROL_DIRS", "OFFSITE",
    "DEFAULT_TTL", "TRAIL", "PROXY_FLAG", "GAIN", "KEYS", "TRANSIENT",
    // Command GRAMMAR, which is a list by nature: "a token is a host only where
    // the grammar puts one", and the grammar of a flag is not derivable from a
    // class. src/scope.ts states the reason for each of these next to it, and
    // `test/scope.test.ts` carries a case for every one that cost a run.
    "TARGET_FILE_FLAGS", "HOST_FLAGS", "SKIP_VALUE_FLAGS", "PER_TOOL_HOST_FLAGS",
    "CLOUD_SCOPE_KEYS", "BLOCK_TAGS", "ASSUME_VERBS",
  ]);
  const grown = sets.filter((s) => s.size >= 8 && !deliberate.has(s.name));
  assert.deepEqual(grown, [],
    `a list of ${grown.map((g) => `${g.size} in ${g.name} (${g.file})`).join(", ")} ` +
    `— decide whether it is a CLASS, and if it is a list on purpose, say so in ` +
    `the file and add it to this test's exemptions.`);
});

test("a tmux session id survives tmux", () => {
  // `rc_10.9.9.9_main` made tmux read the first dot as `session.window`, so
  // `kill-session` answered `can't find window: rc_10` and the sessions could not
  // be killed at all -- a fresh run then inherited the previous run's scrollback.
  const id = sessionId("htb", { id: "10.9.9.9", name: "Box", addresses: [] });
  assert.equal(/[.:\s]/.test(id), false, id);
  assert.ok(id.startsWith("rc-htb-"));
  assert.ok(id.length <= 60);
});

test("the capability inventory is generated, never a hand-written list", () => {
  // A tool that is LISTED and missing is worse than one that is unlisted: the
  // first is a promise the run breaks at the moment it matters. And it is never
  // probed by RUNNING the tool -- `penelope --help` with a pipe on stdin raises a
  // termios error from module level and reports the tool absent while it works.
  assert.ok(DEPENDENCIES.length > 5, "config/toolchain.toml declares the toolchain");
  const cap = capabilities([...DEPENDENCIES], (n) => n === "nmap");
  assert.deepEqual(cap.present, ["nmap"]);
  assert.ok(cap.absent.length > 5);
  for (const a of cap.absent) {
    assert.ok(a.without.length > 10, `${a.name} does not say what its absence costs`);
    assert.equal(/required/i.test(a.without), false,
      `${a.name}: nothing here is "required" — a run that refuses to start over ` +
      `one missing tool has refused the engagement`);
  }
  // the provider resolves names on PATH and does not execute them
  const htbSrc = read(join(SRC, "providers", "htb.ts"));
  assert.ok(/command -v/.test(htbSrc), "a dependency is resolved on PATH");
  assert.equal(/--help|--version/.test(code(htbSrc)), false,
    "never probe a tool by running it");
});

test("docs claims are checked against the tree, not quoted from memory", () => {
  // The docs in this repository quote counts, and a count quoted from memory
  // drifts from the thing it counts.
  const readme = read("README.md");
  // every src/ and ext/ file the README's table names must exist
  for (const m of readme.matchAll(/\| `((?:src|ext|bin|config|knowledge)\/[\w./-]*)`/g)) {
    const p = m[1].replace(/\/$/, "");
    assert.doesNotThrow(() => statSync(p), `README names ${p} and it does not exist`);
  }
  // and every module with a decision in it is named somewhere in docs/
  const docs = readdirSync("docs").map((f) => read(join("docs", f))).join("\n") + readme;
  const unnamed = filesUnder(SRC)
    .filter((f) => !docs.includes(f))
    .filter((f) => statSync(f).size > 2000);
  assert.deepEqual(unnamed, [],
    `a module of substance that no document mentions:\n${unnamed.join("\n")}`);
});
