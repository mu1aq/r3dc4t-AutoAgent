/** One directory per run, and every byte that run writes lives inside it.
 *
 * The containment is a contractual property -- an operator tars one path and has
 * the whole engagement, deleting that path leaves nothing behind -- so it is
 * tested rather than documented. redcat5 had the SHAPE and never enforced it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import * as board from "../src/board.ts";
import * as inv from "../src/inventory.ts";
import {
  DIRS, create, inside, pathOf, realish, slug, useTmp, writeTargets,
} from "../src/rundir.ts";
import { fresh, save } from "../src/state.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "redcat-run-"));

test("the layout is created before anything else happens", () => {
  const root = tmp();
  const dir = create(root, "Example Ltd");
  assert.equal(dir, join(root, "var/runs/Example-Ltd"));
  for (const d of DIRS) assert.ok(statSync(join(dir, d)).isDirectory(), d);
  // idempotent, because a resumed run calls it too
  assert.equal(create(root, "Example Ltd"), dir);
});

test("the directory is engagement-scoped, never per target", () => {
  // redcat5 kept state, board and budget under targets/<target>/, which is the
  // single-host assumption in directory form. One board, one budget and one map
  // serve the whole network.
  const root = tmp();
  assert.equal(pathOf(root, "acme"), pathOf(root, "acme"));
  assert.ok(!pathOf(root, "acme").includes("targets"));
});

test("a run name carries no dot, because tmux reads one as a window", () => {
  // `rc_10.9.9.9_main` made `kill-session` answer "can't find window: rc_10", so
  // the sessions could not be killed at all -- a fresh run then inherited the
  // previous run's scrollback and a session whose directory had been deleted
  // served commands that failed with getcwd().
  assert.equal(slug("10.9.9.9"), "10-9-9-9");
  assert.equal(slug("client/../etc"), "client-etc");
  assert.equal(slug("  "), "unnamed");
  assert.equal(/[.\/]/.test(slug("a.b/c")), false);
});

test("containment resolves the path, because the literal one is decorative", () => {
  const root = tmp();
  const dir = create(root, "acme");
  assert.ok(inside(dir, join(dir, "loot/creds.txt")));
  assert.ok(inside(dir, "loot/creds.txt")); // relative: the run's cwd IS the run
  assert.ok(!inside(dir, "/etc/cron.d/x"));
  assert.ok(!inside(dir, join(homedir(), ".bashrc")));
  assert.ok(!inside(dir, "~/.ssh/authorized_keys"));
  assert.ok(!inside(dir, join(dir, "tmp/../../../out")));
  // a symlink out of the run is a write out of the run. This is the case the
  // launcher creates on purpose: <rundir>/.pi points at the repository, so a
  // write through it is blocked like any other write outside the run.
  const away = join(root, "outside");
  mkdirSync(away, { recursive: true });
  symlinkSync(away, join(dir, "link"), "dir");
  assert.ok(!inside(dir, join(dir, "link/x")));
  // ...and the run directory itself may be reached through a symlink
  assert.equal(realish(join(dir, "link/x")), join(realish(away), "x"));
});

test("a redirection is a write the path fields never see", () => {
  assert.deepEqual(writeTargets("id > /tmp/who"), ["/tmp/who"]);
  assert.deepEqual(writeTargets("nmap -oA scan 10.9.9.9 >> out.txt"), ["out.txt"]);
  assert.deepEqual(writeTargets("id | tee -a /root/log"), ["/root/log"]);
  assert.deepEqual(writeTargets("dd if=/dev/zero of=/mnt/x bs=1M"), ["/mnt/x"]);
  assert.deepEqual(writeTargets("curl http://10.9.9.9/ -o /var/www/x"), ["/var/www/x"]);
  // A device is not the filesystem: 2>/dev/null is the hygiene rewrite this
  // harness makes itself, and blocking it would block the brake's own fix.
  assert.deepEqual(writeTargets("find / -perm -4000 2>/dev/null"), []);
  // `>&2` and `2>&1` duplicate a descriptor and `>(...)` is a process, so none
  // of them carries a path -- but `&>file` sends BOTH streams to a file.
  assert.deepEqual(writeTargets("echo x >&2"), []);
  assert.deepEqual(writeTargets("nmap 10.9.9.9 2>&1"), []);
  assert.deepEqual(writeTargets("linpeas.sh &> /tmp/peas"), ["/tmp/peas"]);
  assert.deepEqual(writeTargets("diff <(id) >(cat)"), []);
  // and prose about a redirection is not one -- a heredoc body is data
  assert.deepEqual(writeTargets("cat >> journal.md <<'EOF'\nran id > /etc/shadow\nEOF"), [
    "journal.md",
  ]);
});

test("TMPDIR is the run's own, so a tool's scratch file lands in it", () => {
  const dir = create(tmp(), "acme");
  const before = process.env.TMPDIR;
  try {
    useTmp(dir);
    assert.equal(process.env.TMPDIR, join(dir, "tmp"));
    assert.equal(process.env.TMP, process.env.TMPDIR);
    assert.equal(process.env.TEMP, process.env.TMPDIR);
    assert.ok(inside(dir, process.env.TMPDIR!));
  } finally {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
  }
});

test("a step writes nothing outside the run directory", () => {
  // The only way to catch the component that ignores the layout. A snapshot of
  // the tree before and after, and the assertion is on the DIFFERENCE: what this
  // step touched, and nothing else.
  //
  // shortcut: the snapshot covers the repository root this test builds, not the
  // real one and not $HOME, and it exercises the harness's own writers rather
  // than a live tool. The tool that ignores TMPDIR is found by running this over
  // a real engagement step, which needs a target -- Phase 16.
  const root = tmp();
  const dir = create(root, "acme");
  mkdirSync(join(root, "config"), { recursive: true });
  writeFileSync(join(root, "config/defaults.toml"), "x = 1\n");

  const snap = (p: string): Map<string, number> => {
    const out = new Map<string, number>();
    const walk = (q: string) => {
      for (const e of readdirSync(q, { withFileTypes: true })) {
        const f = join(q, e.name);
        if (e.isDirectory()) walk(f);
        else out.set(f, statSync(f).mtimeMs);
      }
    };
    if (existsSync(p)) walk(p);
    return out;
  };

  const before = snap(root);
  const st = fresh();
  board.apply(st, { move: "open", claim: "anonymous SMB read", test: "smbclient -N -L" });
  board.setGap(st, { position: "external", objective: "domain admin", hops: ["foothold"] });
  inv.record(dir, {
    asset: "10.9.9.9:445", function: "a share anonymous can list",
    evidence: "call_1", kind: "recorded", unexplored: "write access", at: 0,
  });
  inv.mirror(st, {
    asset: "10.9.9.9:445", function: "a share anonymous can list",
    evidence: "call_1", kind: "recorded", unexplored: "write access", at: 0,
  });
  inv.write(dir, st);
  writeFileSync(join(dir, "hypotheses.md"), board.render(st));
  save(dir, st);

  const after = snap(root);
  const touched = [...after.keys()].filter((f) => after.get(f) !== before.get(f));
  assert.ok(touched.length > 0, "the step wrote nothing at all");
  for (const f of touched) assert.ok(inside(dir, f), `wrote outside the run: ${f}`);
  // and it did not touch the operator's configuration
  assert.equal(after.get(join(root, "config/defaults.toml")),
    before.get(join(root, "config/defaults.toml")));
});
