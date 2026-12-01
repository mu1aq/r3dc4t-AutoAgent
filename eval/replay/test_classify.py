#!/usr/bin/env python3
"""Classifier replay cases. The whole 'conclusiveness, not effort' doctrine rests
on these labels being right, so they are a table, not a vibe."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import classify as C

R = str(ROOT)
CASES = [
    # (command, result, exit, want_class, want_surface_contains)
    ("nmap -sV 10.10.11.42", "Nmap scan report\n\n22/tcp open ssh\n", 0, "conclusive_success", "scan"),
    ("nxc smb 10.0.0.1 -u a -p b", "[-] STATUS_LOGON_FAILURE", 1, "conclusive_failure", "smb"),
    ("curl https://x.htb/", "curl: (28) Operation timed out", 28, "inconclusive", "web"),
    ("curl https://x.htb/", "curl: (7) Failed to connect", 7, "inconclusive", "web"),
    ("ldapsearch -H ldap://dc01 -b dc=x", "", 0, "inconclusive", "ad"),
    ("python3 poc.py", "Traceback (most recent call last):\nImportError", 1, "inconclusive", "other"),
    ("ssh u@10.0.0.1 id", "uid=0(root) gid=0(root)", 0, "conclusive_success", "ssh"),
    ("secretsdump.py x", "Administrator:500:aad3b435b51404eeaad3b435b51404ee:x", 0, "conclusive_success", "other"),
    ("getuserspns.py x", "$krb5tgs$23$*svc*$...", 0, "conclusive_success", "kerberos"),
    ("curl http://x.htb/admin", "HTTP/1.1 403 Forbidden", 0, "conclusive_failure", "web"),
    ("ffuf -u http://x.htb/FUZZ -w w.txt", "429 Too Many Requests", 0, "inconclusive", "enum"),
    ("sqlmap -u http://x.htb/?id=1", "parameter 'id' is vulnerable", 0, "conclusive_success", "injection"),
    ("docker exec -it c sh", "cannot connect to the Docker daemon", 1, "inconclusive", "container"),
    # mechanical Kerberos failures must NOT read as a refusal — a mislabel here
    # buries a live path, which is the exact failure this system exists to stop.
    ("getuserspns.py x/j -request", "[-] CCache file is not found. Skipping...", 1, "inconclusive", "kerberos"),
    ("getst.py -spn cifs/dc01 x/j", "Kerberos SessionError: KRB_AP_ERR_SKEW(Clock skew too great)", 1, "inconclusive", "kerberos"),
    ("kinit josh", "kinit: Password incorrect while getting initial credentials", 1, "conclusive_failure", "kerberos"),
    ("curl https://x.htb/", "error:0A000102:SSL routines::unsupported protocol", 35, "inconclusive", "web"),
    # no controlling terminal: the handler died at import, which says nothing about
    # the target. A real signature from /usr/bin/penelope on Kali.
    ("penelope -p 4444",
     "  File \"/usr/lib/python3/dist-packages/penelope.py\", line 5966, in <module>\n"
     "    TTY_NORMAL = termios.tcgetattr(sys.stdin)\n"
     "termios.error: (25, 'Inappropriate ioctl for device')", 1, "inconclusive", "shell"),
    ("msfconsole -q -x 'exploit'", "stdin is not a tty", 1, "inconclusive", "shell"),
]


def main() -> int:
    fails = []
    for cmd, out, rc, wc, ws in CASES:
        cls, why = C.outcome(out, rc, R)
        surf = C.surfaces(cmd, R)
        bad = []
        if cls != wc:
            bad.append(f"class={cls}/{why} want={wc}")
        if ws not in surf:
            bad.append(f"surfaces={surf} want contains {ws}")
        print(f"{'ok ' if not bad else 'FAIL'} {cmd[:36]:38} {cls:19} {surf}")
        if bad:
            fails.append((cmd, bad))
    print()
    if fails:
        for cmd, b in fails:
            print(f"  {cmd[:40]}: {'; '.join(b)}")
        return 1
    print(f"all {len(CASES)} classifier cases pass")
    return 0


if __name__ == "__main__":
    sys.exit(main())
