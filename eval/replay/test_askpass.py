#!/usr/bin/env python3
"""rc_askpass_setup's source order, with no sudo call and no password.

Why this exists: the function had one source (SUDO_PASS) and no test. An operator
who had already exported SUDO_ASKPASS got `sudo -n`, so core/net.sh's own VPN
bring-up failed while the agent's `sudo -A` worked -- a split that is invisible
until a tunnel does not come up. Four cases, asserting only SUDO_A.
"""
import os
import pathlib
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
SNIP = '. core/net.sh; rc_askpass_setup "$1" >/dev/null 2>&1; printf %s "$SUDO_A"'


def sudo_a(**env):
    """SUDO_A after one call, in an environment holding only what we pass."""
    e = {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'HOME': os.environ.get('HOME', '/tmp')}
    e.update(env)
    tmp = tempfile.mkdtemp()
    r = subprocess.run(['bash', '-c', SNIP, '_', tmp],
                       cwd=ROOT, env=e, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return r.stdout.strip()


def main():
    d = pathlib.Path(tempfile.mkdtemp())
    ap = d / 'ap'
    ap.write_text('#!/bin/sh\nexit 0\n')
    ap.chmod(0o700)
    noexec = d / 'noexec'
    noexec.write_text('#!/bin/sh\nexit 0\n')
    noexec.chmod(0o600)

    cases = [
        # (label, env, expected SUDO_A)
        ('SUDO_PASS set wins', {'SUDO_PASS': 'x'}, 'sudo -A'),
        ('SUDO_PASS beats a pre-set askpass', {'SUDO_PASS': 'x', 'SUDO_ASKPASS': str(ap)}, 'sudo -A'),
        ("operator's own askpass is honoured", {'SUDO_ASKPASS': str(ap)}, 'sudo -A'),
        ('neither source', {}, 'sudo -n'),
        ('askpass path does not exist', {'SUDO_ASKPASS': str(d / 'gone')}, 'sudo -n'),
        ('askpass is not executable', {'SUDO_ASKPASS': str(noexec)}, 'sudo -n'),
        ('empty SUDO_PASS is not a source', {'SUDO_PASS': ''}, 'sudo -n'),
    ]
    bad = 0
    for label, env, want in cases:
        got = sudo_a(**env)
        if got != want:
            print(f'  FAIL {label}: want {want!r}, got {got!r}')
            bad += 1
    print(f'askpass: {len(cases) - bad}/{len(cases)} cases')
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
