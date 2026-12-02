#!/usr/bin/env python3
"""askpass_setup's source order: no sudo call, no password, no subprocess.

Two sources, and the precedence matters. SUDO_PASS in .env means we write the
askpass ourselves. An askpass the operator already exported is honoured instead,
because it may be theirs and a second copy of a password is worse than none -- the
shell version checked only SUDO_PASS, so an operator who had wired their own got
`sudo -n` and core/net.sh's VPN bring-up failed while the agent's own `sudo -A`
worked, a split invisible until a tunnel did not come up.

This lives in Python now for a reason the shell could not satisfy: the setup must
EXPORT into the environment the solver inherits, and a shell function called from the
launcher would lose its exports with the subshell.
"""
import os
import pathlib
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat.session import askpass_setup  # noqa: E402

PASS = FAIL = 0


def chk(label, got, want):
    global PASS, FAIL
    if got == want:
        PASS += 1
    else:
        FAIL += 1
        print(f"  FAIL {label}: want {want!r}, got {got!r}")


d = pathlib.Path(tempfile.mkdtemp())
ap = d / "ap"
ap.write_text("#!/bin/sh\nexit 0\n")
ap.chmod(0o700)
noexec = d / "noexec"
noexec.write_text("#!/bin/sh\nexit 0\n")
noexec.chmod(0o600)


def sudo_a(**env):
    tmp = pathlib.Path(tempfile.mkdtemp()) / "t"
    return askpass_setup(tmp, dict(env))


chk("SUDO_PASS set wins", sudo_a(SUDO_PASS="x"), "sudo -A")
chk("SUDO_PASS beats a pre-set askpass",
    sudo_a(SUDO_PASS="x", SUDO_ASKPASS=str(ap)), "sudo -A")
chk("operator's own askpass is honoured", sudo_a(SUDO_ASKPASS=str(ap)), "sudo -A")
chk("neither source", sudo_a(), "sudo -n")
chk("askpass path does not exist", sudo_a(SUDO_ASKPASS=str(d / "gone")), "sudo -n")
chk("askpass is not executable", sudo_a(SUDO_ASKPASS=str(noexec)), "sudo -n")
chk("empty SUDO_PASS is not a source", sudo_a(SUDO_PASS=""), "sudo -n")

# the password must reach sudo through the askpass, never through argv
tmp = pathlib.Path(tempfile.mkdtemp()) / "t"
env = {"SUDO_PASS": "s3cret"}
askpass_setup(tmp, env)
written = (tmp / ".askpass")
chk("an askpass script is written", written.is_file(), True)
chk("the environment points sudo at it", env.get("SUDO_ASKPASS"), str(written))
chk("the script is owner-only", oct(written.stat().st_mode & 0o777), "0o700")
chk("the password is NOT baked into the script", "s3cret" in written.read_text(), False)

print(f"askpass: {PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
