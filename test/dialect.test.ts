/** Shells other than bash.
 *
 * The safety half was already closed: six Windows ways of hiding a destination
 * returned `untargeted`, which is allowed, while their POSIX counterparts
 * returned `unverifiable`, which is blocked. This file is the measurement half --
 * a rule that fires in the wrong dialect produces a wrong NUMBER, which is worse
 * than no number.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { outcome, surfaces } from "../src/classify.ts";
import { applies, detect, fromSession, userlandOf } from "../src/dialect.ts";
import { strip } from "../src/describing.ts";
import { splitFor } from "../src/shlex.ts";
import { Scope } from "../src/scope.ts";

const ROOT = ".";
const cls = (t: string, d: any = "unknown") => outcome(t, 0, ROOT, "bash", d)[0];
const why = (t: string, d: any = "unknown") => outcome(t, 0, ROOT, "bash", d)[1];

test("the dialect is read from the channel, and probed only when it must be", () => {
  // penelope binds the address and runs its own identity probe at connection
  // time, so the dialect is known before this harness sends anything.
  assert.equal(fromSession({ system: "Linux", type: "PTY" }), "posix");
  assert.equal(fromSession({ system: "Windows" }), "cmd");
  assert.equal(fromSession({ system: "Windows", subtype: "PowerShell" }), "powershell");
  assert.equal(fromSession({}), "unknown");
  // ...and from a probe answer, where it must be
  assert.equal(detect("/bin/bash"), "posix");
  assert.equal(detect("Microsoft Windows [Version 10.0.19045.3803]"), "cmd");
  assert.equal(detect("7.4.1"), "powershell");
  assert.equal(detect("The term 'ver' is not recognized as the name of a cmdlet"), "powershell");
  assert.equal(detect("'$PSVersionTable' is not recognized as an internal or external command"), "cmd");
  assert.equal(detect(""), "unknown");
  assert.equal(userlandOf({ system: "Linux" }), "gnu");
  assert.equal(userlandOf({ system: "Darwin" }), "bsd");
  assert.equal(userlandOf({}, "BusyBox v1.36.1"), "busybox");
});

test("a Windows tooling failure is no longer a clean run", () => {
  // `command not found` is bash. None of Windows' forms matched, so the result
  // exited 0 with output and landed in `ran-clean` -- counted as an experiment
  // that RAN, which is the measurement defect the evidence axis exists to
  // prevent, reintroduced on the other platform.
  for (const t of [
    "'nxc' is not recognized as an internal or external command,\noperable program or batch file.",
    "The term 'Get-ADUser' is not recognized as the name of a cmdlet, function, script file",
    "    + CategoryInfo          : ObjectNotFound: (Get-ADUser:String)",
    "    + FullyQualifiedErrorId : CommandNotFoundException",
  ]) {
    assert.equal(cls(t, "powershell"), "inconclusive", t.slice(0, 40));
    assert.equal(why(t, "powershell"), "tooling", t.slice(0, 40));
  }
});

test("a Windows refusal is a verdict, and only on Windows", () => {
  const denied = "Access to the path 'C:\\Windows\\System32\\config\\SAM' is denied.";
  assert.equal(cls(denied, "powershell"), "conclusive_failure");
  assert.equal(why(denied, "powershell"), "refused-by-mechanism");
  assert.equal(cls("System error 5 has occurred.", "cmd"), "conclusive_failure");
  // ...and a bare `Access is denied.` only counts on its own LINE, the same
  // narrowing `permission denied` already needed on POSIX
  assert.equal(cls("Access is denied.", "cmd"), "conclusive_failure");
  assert.notEqual(why("found: /x (Access is denied.) and 40 more", "cmd"), "refused-by-mechanism");
});

test("no-interactive-host is not no-pty, because the remedy differs", () => {
  // The Windows case is not a terminal problem: the fix is Enter-PSSession, a
  // WinRM channel or ConPTY, so folding it in would name the wrong one.
  assert.equal(why("The WinRM client cannot process the request", "powershell"),
    "no-interactive-host");
  assert.equal(why("termios.error: (25, 'Inappropriate ioctl for device')", "posix"), "no-pty");
});

test("Windows privilege evidence is a success, as its unix counterpart is", () => {
  const priv = "SeImpersonatePrivilege        Impersonate a client   Enabled";
  assert.equal(cls(priv, "cmd"), "conclusive_success");
  assert.equal(why(priv, "cmd"), "windows-privilege");
  assert.equal(why("BUILTIN\\Administrators S-1-5-32-544 Enabled by default", "cmd"),
    "windows-privilege");
});

test("a rule fires only in a dialect it claims, and everywhere when unknown", () => {
  // Breadth for safety, precision for measurement. `unknown` takes every rule,
  // which is the pre-dialect behaviour and the safe default.
  assert.equal(applies(undefined, "cmd"), true, "an untagged rule is universal");
  assert.equal(applies(["posix"], "unknown"), true, "unknown tries everything");
  assert.equal(applies(["posix"], "cmd"), false);
  assert.equal(applies(["cmd", "powershell"], "powershell"), true);
  // the POSIX listening-socket rule is tagged, so it does not score a Windows
  // result that happens to contain the same words
  const ss = "tcp   LISTEN 0 128  0.0.0.0:22  0.0.0.0:*";
  assert.equal(why(ss, "posix"), "listening-socket");
  assert.notEqual(why(ss, "cmd"), "listening-socket");
});

test("Windows and macOS surfaces are labelled, because `other` shrinks the budget", () => {
  // `other` is SUBTRACTED before complexity is scored, so a Windows
  // post-exploitation phase scored LOW complexity and got the SMALLEST
  // per-hypothesis budget. Identical to the Linux privesc defect, on the other
  // side.
  for (const c of ["Get-ChildItem C:\\Users", "systeminfo", "reg query HKLM\\SYSTEM",
                   "wmic product get name", "net user /domain", "tasklist /v"]) {
    const got = surfaces(c, ROOT, "bash");
    assert.ok(got.includes("winenum"), `${c} -> ${got.join(",")}`);
    assert.ok(!got.includes("other"), c);
  }
  for (const c of ["whoami /priv", "Get-ADUser -Filter *", "icacls C:\\x", "accesschk -uwcqv"]) {
    assert.ok(surfaces(c, ROOT, "bash").includes("winprivesc"), c);
  }
  for (const c of ["sw_vers", "launchctl list", "defaults read com.apple.x",
                   "security find-generic-password -a x"]) {
    assert.ok(surfaces(c, ROOT, "bash").includes("macenum"), c);
  }
});

test("a PowerShell here-string fed to a writer is prose, not commands", () => {
  // Same failure as the POSIX heredoc, in another dialect: a world model written
  // through Set-Content was scanned for hosts and blocked OUT OF SCOPE.
  const note = 'Set-Content -Path worldmodel.md -Value @"\nwe are 10.10.15.35/23 on tun0\n"@';
  assert.equal(strip(note).includes("10.10.15.35"), false);
  const sc = new Scope(["10.9.9.9"]);
  assert.equal(sc.checkCommand(strip(note)).verdict, "untargeted");
  // ...and an executor anywhere puts the body back under the check
  const run = 'iex @"\ncurl http://10.1.1.1/\n"@';
  assert.ok(strip(run).includes("10.1.1.1"));
});

test("the tokenizer knows the escape character of each dialect", () => {
  // POSIX splitting over `C:\Users\x` eats the separators and produces C:Usersx.
  assert.deepEqual(splitFor("cmd", String.raw`copy C:\Users\x\a.ps1 "C:\Program Files\b"`),
    ["copy", String.raw`C:\Users\x\a.ps1`, String.raw`C:\Program Files\b`]);
  // ^ escapes outside quotes only
  assert.deepEqual(splitFor("cmd", "echo a^ b"), ["echo", "a b"]);
  // PowerShell: '' is an escaped quote inside a literal string, ` is the escape
  assert.deepEqual(splitFor("powershell", "Write-Output 'it''s'"), ["Write-Output", "it's"]);
  assert.deepEqual(splitFor("powershell", "Get-Item a` b"), ["Get-Item", "a b"]);
  // and the default is POSIX, because that is where an unlabelled command came from
  assert.deepEqual(splitFor("unknown", 'echo "a b" c'), ["echo", "a b", "c"]);
});
