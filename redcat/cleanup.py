"""What did we leave on their machines? A pentest requirement redcat4 had no
answer to at all. The hook already sees every command, so this is a query, not
new instrumentation.
"""
from __future__ import annotations

from pathlib import Path

from . import config, index

SUGGEST = {
    "smb": "smbclient ... -c 'del {path}'",
    "ssh": "ssh {host} 'rm -f {path}'",
    "web": "verify the upload endpoint deleted it; otherwise request removal",
}


def plan(rundir: Path | str) -> list[dict]:
    rundir = Path(rundir)
    cfg = config.load_frozen(rundir)
    db = rundir / cfg["logging"]["index"]
    if not db.exists():
        return []
    c = index.connect(db)
    rows = []
    for ev in c.execute(
            "SELECT seq,ts,command,target,extra FROM events WHERE kind='artifact.written'"):
        import json
        x = json.loads(ev["extra"] or "{}")
        host = x.get("host") or ev["target"] or "?"
        path = x.get("path") or "?"
        how = x.get("how") or ""
        sug = (SUGGEST.get("ssh") if how == "Bash" else SUGGEST.get("web"))
        rows.append({"seq": ev["seq"], "ts": ev["ts"], "host": host, "path": path,
                     "how": how, "suggest": (sug or "").format(host=host, path=path)})
        c.execute("INSERT OR REPLACE INTO artifacts(seq,ts,host,path,how,removed) "
                  "VALUES(?,?,?,?,?,0)", (ev["seq"], ev["ts"], host, path, how))
    c.commit()
    c.close()
    return rows
