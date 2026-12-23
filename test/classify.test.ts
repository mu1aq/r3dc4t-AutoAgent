/** The evidence axis. Thresholds are calibrated here, with no model, no network
 * and no target -- guessing at classification rules is how the predecessor
 * reported `confirmed_hypotheses: 0` on a solved run. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { outcome, reached, surfaces } from "../src/classify.ts";

const ROOT = ".";
const cls = (text: string, exit = 0, tool = "bash") => outcome(text, exit, ROOT, tool)[0];
const why = (text: string, exit = 0, tool = "bash") => outcome(text, exit, ROOT, tool)[1];

test("the fallback is inconclusive, never a success", () => {
  // Reproduced directly from the 2026-12-02 audit. Each of these read as
  // conclusive_success/ran-clean, which is how a run that solved nothing reported
  // win=282: exit 0 plus non-empty output was read as the mechanism having spoken.
  assert.equal(cls("HTTP/1.1 200 OK\r\n\r\n<html><body>hi</body></html>"), "inconclusive");
  assert.equal(why("HTTP/1.1 200 OK\r\n\r\n<html>hi</html>"), "ran-clean");
  assert.equal(reached("inconclusive"), false);
});

test("ordinary Linux and HTTP output is not the mechanism refusing", () => {
  // `permission denied` and a bare 40[13] were matched before the success markers
  // and first match wins, so one denied line inside a `find /` dump and a gobuster
  // listing containing `/.ht (Status: 403)` both read as conclusive_failure.
  assert.equal(cls("/usr/bin/find: '/proc/1/task': Permission denied\n/home/user\n"),
    "inconclusive");
  assert.equal(cls("/api (Status: 200)\n/.ht (Status: 403)\n/admin (Status: 301)\n"),
    "inconclusive");
});

test("a real refusal BY the mechanism still lands as conclusive_failure", () => {
  assert.equal(cls("HTTP/1.1 401 Unauthorized"), "conclusive_failure");
  assert.equal(cls("STATUS_LOGON_FAILURE"), "conclusive_failure");
  assert.equal(cls("smb: session setup failed: NT_STATUS_ACCESS_DENIED"),
    "conclusive_failure");
  // and it counts as reached: the target answered, and the answer was no
  assert.equal(reached("conclusive_failure"), true);
});

test("Linux privilege evidence is a success, not a command that exited 0", () => {
  assert.equal(cls("User x may run the following commands on h:\n    (ALL : ALL) NOPASSWD: /usr/bin/vim"),
    "conclusive_success");
  assert.equal(why("-rwsr-xr-x 1 root root 1234 /usr/bin/pkexec"), "unix-privilege");
});

test("an open port is the target speaking", () => {
  assert.equal(cls("PORT   STATE SERVICE\n22/tcp open  ssh     OpenSSH 8.9"),
    "conclusive_success");
  assert.equal(why("22/tcp open ssh"), "service-enumerated");
});

test("a non-zero exit is the TOOL failing, not an answer", () => {
  assert.equal(cls("some unrecognised output", 1), "inconclusive");
  assert.equal(why("some unrecognised output", 1), "exit=1");
});

test("emptiness is a code test, never a regex", () => {
  // `^\s*$` under re.M matches any blank line and read a good multi-line scan as
  // empty. A scan with blank lines in it must not be `empty`.
  assert.equal(why(""), "empty");
  assert.equal(why("   \n  \n"), "empty");
  assert.equal(why("Starting Nmap\n\n22/tcp open ssh\n\nDone"), "service-enumerated");
});

test("a local read is noise, whatever its contents", () => {
  // A local command that never touched the target used to be counted as
  // service-enumerated: tmux captures and the run reading its own log turned up in
  // `reached`.
  assert.equal(cls("22/tcp open ssh", 0, "read"), "noise");
  assert.equal(why("anything at all", 0, "read"), "local-io");
});

test("surfaces are a closed whitelist", () => {
  assert.deepEqual(surfaces("nmap -p- 10.9.9.9", ROOT, "bash"), ["scan"]);
  assert.deepEqual(surfaces("sudo -l", ROOT, "bash"), ["privesc"]);
  assert.deepEqual(surfaces("nc -lvnp 4444", ROOT, "bash"), ["shell"]);
  assert.deepEqual(surfaces("wat", ROOT, "bash"), ["other"]);
  assert.deepEqual(surfaces("", ROOT, "read"), ["local"]);
});

test("a knowledge base lookup is not an experiment against the target", () => {
  // Observed live: a kb_binary call incremented `experiments`, which spends a
  // budget measured in attempts against the target on a lookup that never
  // touched it.
  assert.equal(cls("tar: shell, file-read, file-write", 0, "kb_binary"), "noise");
  assert.equal(why("anything", 0, "kb_search"), "research");
  assert.deepEqual(surfaces("", ROOT, "kb_poc"), ["research"]);
  // ...and the text of a lookup is never read as the target speaking. A page
  // about STATUS_ACCESS_DENIED would otherwise match the refusal rule.
  assert.equal(cls("STATUS_ACCESS_DENIED means the mechanism refused you", 0, "kb_doc"),
    "noise");
  // a real tool is unaffected
  assert.equal(cls("STATUS_LOGON_FAILURE", 0, "bash"), "conclusive_failure");
});

test("enumeration from a foothold is labelled, because `other` shrinks the budget", () => {
  // `ss -tlnup`, `env`, `ps`, `ip a` and `ls /` all landed in `other`, and
  // `other` is SUBTRACTED before complexity is scored -- so the deeper a run got
  // into a network, the SMALLER its per-hypothesis budget became.
  // A surface is multi-dimensional, so the assertion is that `hostenum` is
  // THERE and `other` is not -- `arp -a` is also inside-out discovery, and both
  // labels are true of it.
  for (const c of ["ss -tlnup", "netstat -tulpn", "ps auxww", "env", "ls /",
                   "ls -la /", "id", "ip a", "ip route", "arp -a", "mount",
                   "cat /proc/net/tcp"]) {
    const got = surfaces(c, ROOT, "bash");
    assert.ok(got.includes("hostenum"), `${c} -> ${got.join(",")}`);
    assert.ok(!got.includes("other"), c);
  }
  // the privilege-shaped ones stay privesc, including the form without the dash
  assert.deepEqual(surfaces("find / -perm 4000 -type f", ROOT, "bash"), ["privesc"]);
  assert.deepEqual(surfaces("find / -perm -4000 -type f", ROOT, "bash"), ["privesc"]);
});

test("what a foothold says about itself is the target speaking", () => {
  // A service bound to loopback is one an external scan can never see, and it is
  // the usual reason the pivot was worth making. It read as "a command exited 0".
  const ss = "Netid State  Recv-Q Send-Q Local Address:Port\n" +
    "tcp   LISTEN 0      128          0.0.0.0:22        0.0.0.0:*\n" +
    "tcp   LISTEN 0      70         127.0.0.1:33060     0.0.0.0:*";
  assert.equal(cls(ss), "conclusive_success");
  assert.equal(why(ss), "listening-socket");
  assert.equal(why("tcp 0 0 127.0.0.1:3306 0.0.0.0:* LISTEN 812/mysqld"), "listening-socket");
  // OS identity, which asset identity will need as a corroborating signal
  assert.equal(why("Linux web01 5.15.0-91-generic #101-Ubuntu SMP x86_64 GNU/Linux"),
    "host-identified");
  assert.equal(why("Microsoft Windows [Version 10.0.17763.1234]"), "host-identified");
  assert.equal(why("OS Name:                   Microsoft Windows Server 2019 Standard"),
    "host-identified");
});

test("a credential in a dump is a credential; a flag in a command is not", () => {
  // Anchored to a line of its own, because classification reads the OUTPUT.
  assert.equal(why("USER=www-data\nDB_PASSWORD=hunter2\nPATH=/usr/bin"), "secret-material");
  assert.equal(why("APP_SECRET=s3cr3tvalue"), "secret-material");
  // an ordinary environment proves nothing
  assert.equal(cls("USER=www-data\nPATH=/usr/bin\nSHELL=/bin/bash"), "inconclusive");
});
