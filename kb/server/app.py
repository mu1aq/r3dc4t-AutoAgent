#!/usr/bin/env python3
"""The knowledge base as a local query service. Standard library only.

Binds to loopback by default. An engagement that researches a technique against
github.com tells github.com, and anyone watching it, what is being researched;
that is the OPSEC half of why this exists at all, and binding this to every
interface would undo it.
"""
from __future__ import annotations

import json
import os
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

DB = os.environ.get("KB_DB", "/data/kb.db")
# Exploit code is served from the source volume by path rather than copied into
# the database: 278 MB of exploit code in sqlite would be 278 MB of sqlite.
SRC = os.environ.get("KB_SRC", "/src")
HOST = os.environ.get("KB_HOST", "0.0.0.0")   # inside the container; compose publishes to 127.0.0.1
PORT = int(os.environ.get("KB_PORT", "8777"))
MAX_LIMIT = 50
# Sources a client engagement may not want. HackTricks is the one playbook-shaped
# source here, and an engagement that wants the FACT TABLES without the wiki says
# so with KB_DISABLE=hacktricks rather than by not asking.
DISABLED = {s.strip().lower() for s in os.environ.get("KB_DISABLE", "").split(",") if s.strip()}
# The exploit CODE tier is 278 MB and opt-in at INDEX time. The service has to say
# which it is: "no code was fetched" and "no such exploit" lead to opposite next
# moves, and answering the first as the second buries a live path.
CODE_TIER = os.environ.get("KB_EXPLOIT_CODE", "") in ("1", "true", "yes")


def freshness() -> dict:
    """When this index was built, and how current what went into it was.

    PoC-in-GitHub is committed to DAILY, so an index is stale the day after it is
    built. "No PoC exists" and "no PoC existed when this was indexed" are
    different answers, so every tool carries this rather than only /stats.
    """
    try:
        m = {r["key"]: r["value"] for r in rows("SELECT key, value FROM meta")}
        per = {r["source"]: r["head_date"] for r in
               rows("SELECT source, head_date FROM source_meta")}
    except sqlite3.Error:
        return {"built_at": "unknown", "note": "this index predates the freshness record"}
    out = {"built_at": m.get("built_at", "unknown")}
    if per:
        out["source_head_dates"] = per
    if DISABLED:
        out["disabled"] = sorted(DISABLED)
    return out


def db() -> sqlite3.Connection:
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    return con


def rows(sql: str, args=()) -> list[dict]:
    with db() as con:
        return [dict(r) for r in con.execute(sql, args)]


def fts_query(q: str) -> str:
    """FTS5 syntax is a query language, and a user string is not one. Quote every
    token so a colon, a hyphen or a quote in a CVE id or an error message cannot
    be read as an operator."""
    toks = [t for t in q.replace('"', " ").split() if t]
    return " ".join(f'"{t}"' for t in toks) or '""'


def search(p: dict) -> dict:
    q = (p.get("q") or [""])[0].strip()
    source = (p.get("source") or [""])[0].strip()
    limit = min(int((p.get("limit") or ["8"])[0]), MAX_LIMIT)
    if not q:
        return {"error": "q is required"}
    sql = ("SELECT d.id, d.source, d.title, d.path, "
           "       snippet(doc_fts, 1, '>>', '<<', ' ... ', 24) AS snippet "
           "FROM doc_fts JOIN doc d ON d.rowid = doc_fts.rowid "
           "WHERE doc_fts MATCH ? ")
    args: list = [fts_query(q)]
    if source:
        sql += "AND d.source = ? "
        args.append(source)
    if DISABLED:
        sql += "AND d.source NOT IN (%s) " % ",".join("?" * len(DISABLED))
        args.extend(sorted(DISABLED))
    sql += "ORDER BY bm25(doc_fts) LIMIT ?"
    args.append(limit)
    return {"query": q, "index": freshness(), "results": rows(sql, tuple(args))}


def doc(p: dict) -> dict:
    doc_id = (p.get("id") or [""])[0]
    offset = int((p.get("offset") or ["0"])[0])
    limit = min(int((p.get("limit") or ["400"])[0]), 2000)
    r = rows("SELECT id, source, title, path, body FROM doc WHERE id = ?", (doc_id,))
    if not r:
        return {"error": f"no such document: {doc_id}"}
    d = r[0]
    if d["source"].lower() in DISABLED:
        return {"error": f"source {d['source']} is disabled for this engagement "
                         f"(KB_DISABLE). The fact tables are unaffected."}
    d["index"] = freshness()
    lines = (d.pop("body") or "").split("\n")
    d["total_lines"] = len(lines)
    d["offset"] = offset
    d["body"] = "\n".join(lines[offset:offset + limit])
    return d


def poc(p: dict) -> dict:
    cve = (p.get("cve") or [""])[0].strip().upper()
    if not cve.startswith("CVE-"):
        return {"error": "cve must look like CVE-2024-1234"}
    repos = rows("SELECT repo, url, stars, pushed, descr FROM poc WHERE cve = ? "
                 "ORDER BY stars DESC LIMIT ?", (cve, MAX_LIMIT))
    return {
        "cve": cve,
        "index": freshness(),
        # A REPOSITORY IS NOT EVIDENCE. A finding that cites one cites a link; a
        # finding needs the mechanism -- the commit that fixed the bug teaches
        # more than the script that triggers it, and a PoC written for a different
        # build is how a live path gets buried under a false negative.
        "note": "A repository is not evidence. Read it for the MECHANISM and cite "
                "the fix commit or the advisory in a finding, never the link.",
        "repos": repos,
    }


def binary(p: dict) -> dict:
    """What can this binary be made to do? gtfobins for unix, lolbas for windows."""
    name = (p.get("name") or [""])[0].strip()
    fn = (p.get("function") or [""])[0].strip()
    sql = ("SELECT source, binary, function, context, detail, doc_id "
           "FROM capability WHERE 1=1 ")
    args: list = []
    if name:
        # LOLBAS names a binary `Certutil.exe` and GTFOBins names it `certutil`,
        # so an exact comparison answered nothing for half the corpus. The
        # extension is stripped from both sides of the comparison.
        stem = name.rsplit(".", 1)[0] if name.lower().endswith((".exe", ".dll", ".ps1")) else name
        sql += ("AND (lower(binary) = lower(?) OR "
                "     lower(replace(replace(replace(binary,'.exe',''),'.dll',''),'.ps1','')) "
                "     = lower(?)) ")
        args += [name, stem]
    if fn:
        # A capability question is sometimes about what it DOES and sometimes
        # about the privilege it applies IN -- "which binaries give me SUID" is the
        # second -- so one parameter searches both columns.
        sql += "AND (lower(function) LIKE lower(?) OR lower(context) LIKE lower(?)) "
        args += [f"%{fn}%", f"%{fn}%"]
    if not args:
        return {"error": "name or function is required"}
    sql += "LIMIT ?"
    args.append(MAX_LIMIT)
    return {"capabilities": rows(sql, tuple(args))}


def payload(p: dict) -> dict:
    """Payload templates with their placeholders left in: {ip}, {port}, {shell}.
    Substituting them is the caller's job, and a template is mechanics, not a
    technique."""
    kind = (p.get("kind") or [""])[0].strip()
    osname = (p.get("os") or [""])[0].strip()
    name = (p.get("name") or [""])[0].strip()
    sql = "SELECT kind, name, command, meta FROM payload WHERE 1=1 "
    args: list = []
    for col, val, op in (("kind", kind, "="), ("meta", osname, "like"),
                         ("name", name, "like")):
        if not val:
            continue
        sql += f"AND lower({col}) {'=' if op == '=' else 'LIKE'} lower(?) "
        args.append(val if op == "=" else f"%{val}%")
    sql += "LIMIT ?"
    args.append(MAX_LIMIT)
    return {"payloads": rows(sql, tuple(args))}


def driver(p: dict) -> dict:
    name = (p.get("name") or [""])[0].strip()
    if not name:
        return {"error": "name is required"}
    return {"drivers": rows(
        "SELECT name, category, sha256, doc_id FROM driver "
        "WHERE lower(name) LIKE lower(?) OR lower(sha256) LIKE lower(?) LIMIT ?",
        (f"%{name}%", f"%{name}%", MAX_LIMIT))}


def exploit(p: dict) -> dict:
    """Exploit-DB by CVE, by platform and type, or by id.

    The CODE is the point and it is a separate request: `id` without `code=1`
    returns the metadata, which is usually the answer -- does an exploit exist, for
    what platform, is it verified, which CVE does it name. Reading the code is a
    deliberate second step, because an exploit written for another build is how a
    live path gets buried under a false negative.
    """
    cve = (p.get("cve") or [""])[0].strip().upper()
    eid = (p.get("id") or [""])[0].strip()
    platform = (p.get("platform") or [""])[0].strip()
    etype = (p.get("type") or [""])[0].strip()
    q = (p.get("q") or [""])[0].strip()
    want_code = (p.get("code") or [""])[0] in ("1", "true", "yes")

    if eid and want_code:
        r = rows("SELECT path, description, has_code FROM exploit WHERE id = ?", (eid,))
        if not r:
            return {"error": f"no such exploit: {eid}"}
        rel = r[0]["path"]
        full = os.path.normpath(os.path.join(SRC, "exploitdb", rel))
        # The path comes out of a CSV that came out of a clone, so it is treated as
        # untrusted: a `..` in it would otherwise read any file in the container.
        if not full.startswith(os.path.join(SRC, "exploitdb") + os.sep):
            return {"error": "path escapes the source tree"}
        if not os.path.exists(full):
            # Not "nothing found". The entry EXISTS and its code was not fetched,
            # and those lead to opposite next moves.
            return {"error": "THE CODE TIER IS NOT PRESENT for this exploit. The "
                             "entry exists; its file was not fetched. Re-run the "
                             "update with KB_EXPLOIT_CODE=1 (278 MB). This is not "
                             "'no such exploit'.",
                    "code_tier_enabled": CODE_TIER,
                    "id": eid, "path": rel, "description": r[0]["description"],
                    "index": freshness()}
        with open(full, "r", encoding="utf-8", errors="replace") as fh:
            body = fh.read(400_000)
        return {"id": eid, "path": rel, "description": r[0]["description"], "code": body}

    sql = ("SELECT id, path, description, published, platform, type, port, "
           "       verified, codes, has_code FROM exploit WHERE 1=1 ")
    args: list = []
    if cve:
        sql += "AND id IN (SELECT exploit_id FROM exploit_code WHERE code = ?) "
        args.append(cve)
    if eid:
        sql += "AND id = ? "
        args.append(eid)
    if platform:
        sql += "AND lower(platform) = lower(?) "
        args.append(platform)
    if etype:
        sql += "AND lower(type) = lower(?) "
        args.append(etype)
    if q:
        sql += "AND lower(description) LIKE lower(?) "
        args.append(f"%{q}%")
    if not args:
        return {"error": "one of cve, id, platform, type or q is required"}
    sql += "ORDER BY verified DESC, published DESC LIMIT ?"
    args.append(MAX_LIMIT)
    return {"exploits": rows(sql, tuple(args))}


def stats(_p: dict) -> dict:
    out = {"sources": rows("SELECT source, count(*) AS documents FROM doc "
                           "GROUP BY source ORDER BY documents DESC")}
    for t in ("capability", "poc", "payload", "driver", "exploit"):
        out[t] = rows(f"SELECT count(*) AS n FROM {t}")[0]["n"]
    out["exploit_code_fetched"] = rows(
        "SELECT count(*) AS n FROM exploit WHERE has_code = 1")[0]["n"]
    out["db_bytes"] = os.path.getsize(DB)
    out["index"] = freshness()
    out["exploit_code_tier"] = CODE_TIER
    return out


def version(_p: dict) -> dict:
    """What a report cites. A finding that names an exploit or a PoC names a
    SNAPSHOT, and a report whose inputs are unknown cannot be defended."""
    return freshness()


ROUTES = {"/version": version, "/search": search, "/doc": doc, "/poc": poc, "/binary": binary,
          "/payload": payload, "/driver": driver, "/exploit": exploit,
          "/stats": stats}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_a):      # quiet: the harness logs the tool call
        pass

    def do_GET(self):                # noqa: N802
        u = urlparse(self.path)
        if u.path == "/healthz":
            return self._send({"ok": True})
        fn = ROUTES.get(u.path)
        if not fn:
            return self._send({"error": "not found", "routes": sorted(ROUTES) + ["/healthz"]}, 404)
        try:
            body = fn(parse_qs(u.query))
        except Exception as e:
            return self._send({"error": f"{type(e).__name__}: {e}"}, 500)
        return self._send(body, 400 if "error" in body else 200)

    def _send(self, obj, code=200):
        raw = json.dumps(obj, ensure_ascii=False, indent=1).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


if __name__ == "__main__":
    print(f"kb on {HOST}:{PORT} over {DB}", flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
