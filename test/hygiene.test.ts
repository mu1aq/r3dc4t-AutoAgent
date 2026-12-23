/** A mechanical rewrite must be narrow enough to always be right. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { quietTraversal } from "../src/hygiene.ts";

test("a traversal from / gets its stderr redirected", () => {
  assert.equal(quietTraversal("find / -perm -4000 -type f")?.command,
    "find / -perm -4000 -type f 2>/dev/null");
  assert.equal(quietTraversal("find / -perm 4000")?.command, "find / -perm 4000 2>/dev/null");
  assert.equal(quietTraversal("getcap -r /")?.command, "getcap -r / 2>/dev/null");
  assert.equal(quietTraversal("grep -r / -e password")?.command,
    "grep -r / -e password 2>/dev/null");
  assert.ok(quietTraversal("find / -perm -4000")?.note.includes("penelope"));
});

test("it leaves alone anything it cannot be sure about", () => {
  // Already says where stderr goes.
  assert.equal(quietTraversal("find / -perm -4000 2>/dev/null"), null);
  assert.equal(quietTraversal("find / -perm -4000 2>errors.txt"), null);
  assert.equal(quietTraversal("find / -perm -4000 &>/dev/null"), null);
  // Compound: appending here would redirect the LAST command's stderr, not the
  // traversal's.
  assert.equal(quietTraversal("find / -perm -4000 | head"), null);
  assert.equal(quietTraversal("find / -perm -4000; id"), null);
  assert.equal(quietTraversal("find / -perm -4000 > out.txt"), null);
  // Not a filesystem-wide traversal: a scoped find has little stderr and its
  // errors are worth reading.
  assert.equal(quietTraversal("find /home/user -name '*.conf'"), null);
  assert.equal(quietTraversal("find . -name '*.py'"), null);
  // Not a traversal at all. Suppressing stderr here would blind the evidence
  // axis: `command not found` and a traceback are how a tooling failure is told
  // apart from a refusal.
  assert.equal(quietTraversal("nmap -p- 10.9.9.9"), null);
  assert.equal(quietTraversal("curl http://10.9.9.9/"), null);
  assert.equal(quietTraversal("ss -tlnup"), null);
  assert.equal(quietTraversal(""), null);
});
