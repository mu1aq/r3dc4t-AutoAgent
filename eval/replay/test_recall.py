#!/usr/bin/env python3
"""Cross-engagement recall: precedent, not procedure.

write_recall() was defined and never called, so the file prompt/system.md tells the
agent to read did not exist during a run. And a surface label is metadata, not
text, so the full-text path could not find it — `getuserspns.py ...` never contains
the word "kerberos".
"""
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from redcat import classify, config, engagement as E, events, recall

fails = []


def chk(name, got, want):
    ok = got == want
    print(f"{'ok ' if ok else 'FAIL'} {name:52} {got!r} (want {want!r})")
    if not ok:
        fails.append(name)


# `r` means the repo root: engagement.create reads config/profiles from it. Make the
# scratch dir a minimal root by linking config/ in, so engagements land in the
# sandbox while profiles still come from the real tree.
tmp = Path(tempfile.mkdtemp())
(tmp / "config").symlink_to(ROOT / "config")
cfg = config.resolve("htb-box")
root = cfg["_resolved"]["root"]

# a prior engagement, with one conclusive win per surface
prior = E.create("t-prior", "htb-box", ["10.1.1.0/24"], tmp)
pt = E.scaffold_target(prior, {"name": "Prior", "ip": "10.1.1.5"}, cfg, tmp)
plog = events.Log(pt, cfg)
for cmd, out in [
    ("nxc smb 10.1.1.5 -u svc -p 'S3cret' --shares", "[+] acme\\svc:S3cret (Pwn3d!)"),
    ("getuserspns.py acme.local/svc -request", "$krb5tgs$23$*sql_svc*$ACME.LOCAL$"),
    ("nxc smb 10.1.1.5 -u bad -p bad", "[-] STATUS_LOGON_FAILURE"),
]:
    cls, why = classify.outcome(out, 0, root)
    plog.append("tool.post", tool="Bash", command=cmd, cls=cls, reason=why,
                surfaces=classify.surfaces(cmd, root), index_text=out)

# the current engagement, touching the same surfaces
cur = E.create("t-current", "htb-box", ["10.2.2.0/24"], tmp)
ct = E.scaffold_target(cur, {"name": "Current", "ip": "10.2.2.9"}, cfg, tmp)
chk("recall.md exists from scaffold time", (ct / "recall.md").is_file(), True)
clog = events.Log(ct, cfg)
clog.append("tool.post", tool="Bash", command="nxc smb 10.2.2.9 -u a -p b",
            cls="inconclusive", reason="transport", surfaces=["smb"],
            index_text="connection timed out")

terms = recall.terms_for(ct, cfg)
chk("terms derive from observed surfaces", "smb" in terms, True)

# surface precedent is found by METADATA, which the full-text path cannot do
hits = recall.search_surface("kerberos", r=tmp)
chk("surface precedent found for kerberos", len(hits) >= 1, True)
chk("full-text cannot find a surface label",
    [h for h in recall.search_corpus("kerberos", r=tmp)], [])
chk("conclusive precedent comes first",
    recall.search_surface("smb", r=tmp)[0]["cls"], "conclusive_success")

p = recall.write_recall(ct, terms, r=tmp)
body = p.read_text()
chk("recall names the prior engagement", "t-prior/Prior" in body, True)
chk("recall carries the exact command", "nxc smb 10.1.1.5" in body, True)
chk("recall excludes this run's own target", "Current" not in body, True)
chk("every section printed has hits", "## smb\n\n" not in body, True)

empty = recall.write_recall(ct, ["container", "cloud"], r=tmp)
chk("no precedent says so plainly",
    "No prior engagement touched" in empty.read_text(), True)

print()
if fails:
    print(f"{len(fails)} FAILED: {', '.join(fails)}")
    sys.exit(1)
print("all recall cases pass")
