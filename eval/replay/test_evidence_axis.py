#!/usr/bin/env python3
"""Two questions, not one: did the mechanism ANSWER, and was the answer yes.

A single success/failure/inconclusive axis cannot hold both, and collapsing them
is how a run that solved nothing reported 282 wins -- every one of them the
`ran-clean` fallback, which means only that a command exited 0. These cases are
the ones that were classified wrong on real output, kept as a ratchet.
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import classify as C  # noqa: E402

PASS = FAIL = 0


def chk(label, got, want):
    global PASS, FAIL
    if got == want:
        PASS += 1
    else:
        FAIL += 1
        print(f"  FAIL {label}: want {want!r}, got {got!r}")


def cls(text, exit_code=0, tool="Bash"):
    return C.outcome(text, exit_code, str(ROOT), tool)


# ── the fallback is not a win ────────────────────────────────────────────────
# Every one of these used to be conclusive_success/ran-clean, so a web engagement
# drove inconclusive_ratio to ~0 and passed every tier-1 metric trivially.
for name, body in [
    ("a 200 page",      "HTTP/1.1 200 OK\nContent-Type: text/html\n<html>hi</html>"),
    ("a directory list", "/api (Status: 200)\n/admin (Status: 301)"),
    ("a tool banner",   "Nmap scan report for 10.10.11.42\nHost is up."),
]:
    c, r = cls(body)
    chk(f"{name} is not a win", c, "inconclusive")
    chk(f"{name} did not reach", C.reached(c), False)
chk("the fallback still says why", cls("some output")[1], "ran-clean")
# a tool crashing is the TOOL failing, not the target answering
c, r = cls("boom", exit_code=2)
chk("non-zero exit is inconclusive", c, "inconclusive")
chk("non-zero exit did not reach", C.reached(c), False)

# ── real evidence still registers, on Linux and the web as well as Windows ───
for name, body in [
    ("sudo NOPASSWD",  "User www-data may run the following commands:\n    (ALL) NOPASSWD: /usr/bin/find"),
    ("a suid binary",  "-rwsr-xr-x 1 root root 55672 /usr/bin/passwd"),
    ("etc/passwd",     "root:x:0:0:root:/root:/bin/bash\ndaemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin"),
    ("an sqlmap dump", "available databases [3]:\n[*] information_schema\n[*] shop"),
    ("an aws key",     "aws_access_key_id = AKIAIOSFODNN7EXAMPLE"),
    ("a unix shell",   "uid=0(root) gid=0(root) groups=0(root)"),
    ("a windows shell", "nt authority\\system"),
]:
    c, r = cls(body)
    chk(f"{name} is a win", c, "conclusive_success")
    chk(f"{name} reached", C.reached(c), True)

# ── refusal means the mechanism refused, not that the word appeared ──────────
# `permission denied` and `40[13]` were matched bare and first-match-wins, so one
# denied line inside a find(1) dump, and a 403 in a gobuster listing, both read as
# the mechanism refusing -- on Linux and on the web that text is ordinary output.
for name, body in [
    ("find(1) noise",  "find: /root: Permission denied\nfind: /proc/1: Permission denied\n/usr/bin/pkexec"),
    ("gobuster 403",   "/api (Status: 200)\n/.ht (Status: 403)\n/admin (Status: 301)"),
]:
    c, r = cls(body)
    chk(f"{name} is not a refusal", c != "conclusive_failure", True)
for name, body in [
    ("an HTTP 403 response", "HTTP/1.1 403 Forbidden\nServer: nginx"),
    ("an ssh refusal",       "ssh: Permission denied (publickey,password)."),
    ("a logon failure",      "STATUS_LOGON_FAILURE"),
    ("bad credentials",      "Error: password is incorrect"),
]:
    c, r = cls(body)
    chk(f"{name} is a refusal", c, "conclusive_failure")
    chk(f"{name} reached", C.reached(c), True)

# ── the axis itself ──────────────────────────────────────────────────────────
chk("every class has a reached value", sorted(C.REACHED) == sorted(C.CLASSES), True)
chk("noise never reached", C.reached("noise"), False)
chk("an unknown class is not reached", C.reached("something-new"), False)

print(f"evidence axis: {PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
