#!/usr/bin/env python3
"""Compact six sources into one sqlite database with one full-text index.

Why one database and not six directories of files: the whole point of a local
knowledge base is a query, and a query over six formats is six parsers at read
time. They are parsed ONCE here, into a schema whose shape is the question the
agent asks -- "what can this binary do", "is there a public PoC for this CVE",
"what does this error mean" -- rather than the shape each project happened to
publish.

Standard library only. The image stays small and nothing is installed from a
package index at build time.
"""
from __future__ import annotations

import csv
import json
import re
import sqlite3
import subprocess
import sys
from datetime import datetime, timezone

import yaml
from pathlib import Path

SCHEMA = """
PRAGMA journal_mode=OFF;
-- When this index was built, and what went into it. PoC-in-GitHub is committed to
-- DAILY, so an index is stale the day after it is built -- and "no PoC exists" and
-- "no PoC existed when this was indexed" are different answers that lead to
-- opposite next moves. A report that cites an exploit cites a SNAPSHOT, and a
-- report whose inputs are unknown cannot be defended.
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE source_meta(
  source TEXT PRIMARY KEY,
  documents INT,
  -- the newest commit date in the clone, which is the real freshness: the build
  -- date only says when we fetched, not how current what we fetched was
  head_date TEXT
);
CREATE TABLE doc(
  id TEXT PRIMARY KEY,   -- source:path
  source TEXT NOT NULL,
  title TEXT,
  path TEXT,
  body TEXT
);
CREATE INDEX doc_source ON doc(source);

-- what a binary can be made to do: gtfobins and lolbas, one row per capability
-- `function` is what the binary can be made to DO (shell, file-read, download).
-- `context` is the privilege the entry applies in, which GTFOBins keeps inside
-- each entry rather than at the top: sudo, suid, capabilities, limited-suid,
-- unprivileged. Asking "which binaries give me SUID escalation" is a question
-- about the context, and without the column it returned nothing.
CREATE TABLE capability(
  source TEXT, binary TEXT, function TEXT, context TEXT, detail TEXT, doc_id TEXT
);
CREATE INDEX cap_bin ON capability(binary);
CREATE INDEX cap_fn  ON capability(function);
CREATE INDEX cap_ctx ON capability(context);

-- CVE -> public proof of concept
CREATE TABLE poc(cve TEXT, repo TEXT, url TEXT, descr TEXT, stars INT, pushed TEXT);
CREATE INDEX poc_cve ON poc(cve);

-- payload templates, with their placeholders left in
CREATE TABLE payload(kind TEXT, name TEXT, command TEXT, meta TEXT);
CREATE INDEX payload_kind ON payload(kind);

-- Exploit-DB. The CSV is the index and is small; the 278 MB of exploit CODE is a
-- second tier, fetched only with KB_EXPLOIT_CODE=1 and served from the source
-- volume by path rather than copied into this database. Code is not prose: putting
-- it in the full-text index buys noise, so only the description is searchable.
CREATE TABLE exploit(
  id TEXT PRIMARY KEY, path TEXT, description TEXT, published TEXT, author TEXT,
  type TEXT, platform TEXT, port TEXT, verified INT, codes TEXT, tags TEXT,
  has_code INT
);
CREATE INDEX exp_platform ON exploit(platform);
CREATE INDEX exp_type ON exploit(type);
CREATE TABLE exploit_code(code TEXT, exploit_id TEXT);
CREATE INDEX expcode_code ON exploit_code(code);

-- vulnerable and malicious drivers
CREATE TABLE driver(name TEXT, category TEXT, sha256 TEXT, detail TEXT, doc_id TEXT);
CREATE INDEX driver_name ON driver(name);

CREATE VIRTUAL TABLE doc_fts USING fts5(
  title, body, source UNINDEXED, content='doc', content_rowid='rowid',
  tokenize='porter unicode61'
);
"""

def load_yaml(text: str) -> dict:
    """Three of the six sources publish YAML. A hand-rolled parser lived here and
    returned ZERO capabilities for GTFOBins, because `functions:` nests a mapping
    under a mapping and the parser dropped it -- a silent wrong answer, which is
    the failure this project cares most about. py3-yaml comes from the distro, so
    it costs one apk package and nothing from a package index."""
    try:
        d = yaml.safe_load(text)
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def flatten(value) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "\n".join(flatten(v) for v in value)
    if isinstance(value, dict):
        return "\n".join(f"{k}: {flatten(v)}" for k, v in value.items())
    return str(value)


def add_doc(con, doc_id, source, title, path, body):
    con.execute("INSERT OR REPLACE INTO doc VALUES(?,?,?,?,?)",
                (doc_id, source, title, path, body))


def load_hacktricks(con, root: Path) -> int:
    n = 0
    for p in sorted(root.rglob("*.md")):
        text = p.read_text("utf-8", "replace")
        rel = str(p.relative_to(root))
        title = next((l.lstrip("# ").strip() for l in text.split("\n")
                      if l.startswith("# ")), rel)
        add_doc(con, f"hacktricks:{rel}", "hacktricks", title, rel, text)
        n += 1
    return n


def load_payloads(con, root: Path) -> int:
    """PayloadsAllTheThings: one directory per vulnerability class.

    The directory NAME is the classification and the file is rarely titled, so
    the title is built from both -- `XSS Injection / DOM based XSS` reads as a
    search result and `README` does not. 67 classes, which is the vocabulary this
    corpus is actually organised by.
    """
    n = 0
    for p in sorted(root.rglob("*.md")):
        rel = str(p.relative_to(root))
        parts = rel.split("/")
        # Repository furniture, not content.
        if parts[0] in {".github", "_template_vuln"} or rel in {
            "README.md", "CONTRIBUTING.md", "DISCLAIMER.md",
        }:
            continue
        text = p.read_text("utf-8", "replace")
        heading = next((l.lstrip("# ").strip() for l in text.split("\n")
                        if l.startswith("# ")), "")
        cls = parts[0]
        leaf = p.stem
        title = f"{cls} / {heading or leaf}" if cls != leaf else (heading or cls)
        add_doc(con, f"payloads:{rel}", "payloads", title, rel, text)
        n += 1
    return n


def load_gtfobins(con, root: Path) -> int:
    # The entry files carry NO extension -- _gtfobins/tar, _gtfobins/nmap -- so a
    # pattern asking for *.md matched all 478 of them and indexed none.
    n = 0
    for p in sorted(root.glob("_gtfobins/*")):
        if not p.is_file():
            continue
        text = p.read_text("utf-8", "replace")
        name = p.stem
        rel = str(p.relative_to(root))
        doc_id = f"gtfobins:{name}"
        add_doc(con, doc_id, "gtfobins", name, rel, text)
        # A GTFOBins entry is a pure YAML DOCUMENT -- it opens with `---` and
        # closes with `...`, the YAML end marker -- not Jekyll front matter with a
        # body after it. A front-matter regex matched none of the 478 files and
        # indexed zero capabilities, which is the second silent zero this source
        # has produced; both were a parser assuming a format it never checked.
        funcs = load_yaml(text).get("functions") or {}
        if isinstance(funcs, dict):
            for fn, entries in funcs.items():
                ctxs: set[str] = set()
                for e in entries or []:
                    if isinstance(e, dict) and isinstance(e.get("contexts"), dict):
                        ctxs.update(str(k) for k in e["contexts"])
                con.execute("INSERT INTO capability VALUES(?,?,?,?,?,?)",
                            ("gtfobins", name, fn, ",".join(sorted(ctxs)),
                             flatten(entries)[:2000], doc_id))
        n += 1
    return n


def load_lolbas(con, root: Path) -> int:
    n = 0
    for p in sorted(root.rglob("yml/**/*.yml")):
        d = load_yaml(p.read_text("utf-8", "replace"))
        name = str(d.get("Name") or p.stem)
        rel = str(p.relative_to(root))
        doc_id = f"lolbas:{name}"
        add_doc(con, doc_id, "lolbas", name, rel, flatten(d))
        for cmd in d.get("Commands") or []:
            if not isinstance(cmd, dict):
                continue
            con.execute("INSERT INTO capability VALUES(?,?,?,?,?,?)",
                        ("lolbas", name, str(cmd.get("Category") or "unknown"),
                         str(cmd.get("Privileges") or ""),
                         flatten(cmd)[:2000], doc_id))
        n += 1
    return n


def load_loldrivers(con, root: Path) -> int:
    n = 0
    for p in sorted(list(root.rglob("*.yaml")) + list(root.rglob("*.yml"))):
        d = load_yaml(p.read_text("utf-8", "replace"))
        name = str(d.get("Tags") or d.get("Name") or p.stem)
        rel = str(p.relative_to(root))
        doc_id = f"loldrivers:{p.stem}"
        add_doc(con, doc_id, "loldrivers", name, rel, flatten(d))
        con.execute("INSERT INTO driver VALUES(?,?,?,?,?)",
                    (name, str(d.get("Category") or ""), p.stem,
                     flatten(d)[:2000], doc_id))
        n += 1
    return n


def load_poc(con, root: Path) -> int:
    rows = []
    for p in root.glob("[0-9][0-9][0-9][0-9]/*.json"):
        cve = p.stem
        try:
            items = json.loads(p.read_text("utf-8", "replace"))
        except Exception:
            continue
        for it in items or []:
            if not isinstance(it, dict):
                continue
            rows.append((cve, it.get("full_name"), it.get("html_url"),
                         (it.get("description") or "")[:300],
                         it.get("stargazers_count") or 0,
                         (it.get("pushed_at") or "")[:10]))
    con.executemany("INSERT INTO poc VALUES(?,?,?,?,?,?)", rows)
    # One searchable document per CVE, so a version lookup finds it by text too.
    by_cve: dict[str, list] = {}
    for r in rows:
        by_cve.setdefault(r[0], []).append(r)
    for cve, items in by_cve.items():
        body = "\n".join(f"{i[1]}  stars={i[4]}  pushed={i[5]}\n  {i[2]}\n  {i[3]}"
                         for i in sorted(items, key=lambda x: -x[4]))
        add_doc(con, f"pocingithub:{cve}", "pocingithub", cve, cve, body)
    return len(rows)


JS_OBJ = re.compile(r"\{\s*\"name\"\s*:\s*\"(.*?)\"\s*,\s*\"command\"\s*:\s*\"(.*?)\"\s*,"
                    r"\s*\"meta\"\s*:\s*\[(.*?)\]\s*,?\s*\}", re.S)
JS_BLOCK = re.compile(r"const\s+(\w+Commands)\s*=\s*withCommandType\(\s*CommandType\.(\w+)",
                      re.S)


def load_revshells(con, root: Path) -> int:
    p = root / "js" / "data.js"
    if not p.exists():
        return 0
    text = p.read_text("utf-8", "replace")
    # The file is JavaScript, not data, so the objects are read out of it rather
    # than evaluated: running a fetched repository's code at build time would make
    # the knowledge base a supply chain.
    kinds = [(m.start(), m.group(2)) for m in JS_BLOCK.finditer(text)]
    def kind_at(pos: int) -> str:
        k = "Unknown"
        for start, name in kinds:
            if start <= pos:
                k = name
        return k
    n = 0
    for m in JS_OBJ.finditer(text):
        name, command, meta = m.group(1), m.group(2), m.group(3)
        # Only the escapes a JavaScript string literal actually carries.
        # unicode_escape was used here and mangles a payload: it reads `\c`, `\$`
        # and `\d` as invalid escapes and warns, and it would corrupt any
        # non-ASCII byte in the command.
        for a, b in (("\\\\", "\x00"), ('\\"', '"'), ("\\'", "'"),
                     ("\\n", "\n"), ("\\t", "\t"), ("\x00", "\\")):
            command = command.replace(a, b)
        meta = ",".join(x.strip().strip('"\'') for x in meta.split(",") if x.strip())
        con.execute("INSERT INTO payload VALUES(?,?,?,?)",
                    (kind_at(m.start()), name, command, meta))
        n += 1
    body = "\n".join(f"{r[1]} [{r[0]} {r[3]}]\n  {r[2]}" for r in
                     con.execute("SELECT kind,name,command,meta FROM payload"))
    add_doc(con, "revshells:payloads", "revshells", "payload templates",
            "js/data.js", body)
    return n


CVE_IN_CODES = re.compile(r"CVE-\d{4}-\d{4,7}", re.I)


def load_exploitdb(con, root: Path) -> int:
    """Exploit-DB's own index, plus the CVE ids it already carries.

    `codes` holds CVE and OSVDB references, which is the join this source exists
    for: a version lookup becomes "which exploits name this CVE", and the answer
    sits next to PoC-in-GitHub's answer for the same id.
    """
    n = 0
    for name, kind in (("files_exploits.csv", "exploit"),
                       ("files_shellcodes.csv", "shellcode")):
        p = root / name
        if not p.exists():
            continue
        with p.open(newline="", encoding="utf-8", errors="replace") as fh:
            for row in csv.DictReader(fh):
                eid = (row.get("id") or "").strip()
                if not eid:
                    continue
                rel = (row.get("file") or "").strip()
                has_code = 1 if (root / rel).exists() else 0
                con.execute("INSERT OR REPLACE INTO exploit VALUES(?,?,?,?,?,?,?,?,?,?,?,?)", (
                    eid, rel, row.get("description"), row.get("date_published"),
                    row.get("author"), row.get("type") or kind, row.get("platform"),
                    row.get("port"), 1 if (row.get("verified") or "") == "1" else 0,
                    row.get("codes"), row.get("tags"), has_code))
                for code in CVE_IN_CODES.findall(row.get("codes") or ""):
                    con.execute("INSERT INTO exploit_code VALUES(?,?)",
                                (code.upper(), eid))
                # One short searchable document per exploit: the description and
                # the metadata, never the code.
                add_doc(con, f"exploitdb:{eid}", "exploitdb",
                        row.get("description") or eid, rel,
                        f"{row.get('description')}\n"
                        f"platform={row.get('platform')} type={row.get('type') or kind} "
                        f"port={row.get('port')} author={row.get('author')}\n"
                        f"codes={row.get('codes')} tags={row.get('tags')}\n"
                        f"file={rel} verified={row.get('verified')}")
                n += 1
    return n


LOADERS = {
    "hacktricks": load_hacktricks,
    "gtfobins": load_gtfobins,
    "lolbas": load_lolbas,
    "loldrivers": load_loldrivers,
    "pocingithub": load_poc,
    "payloads": load_payloads,
    "revshells": load_revshells,
    "exploitdb": load_exploitdb,
}


def main(src: str, out: str) -> int:
    srcdir, outp = Path(src), Path(out)
    outp.parent.mkdir(parents=True, exist_ok=True)
    if outp.exists():
        outp.unlink()
    con = sqlite3.connect(outp)
    con.executescript(SCHEMA)
    for name, fn in LOADERS.items():
        d = srcdir / name
        if not d.exists():
            print(f"-- {name}: absent, skipped")
            continue
        n = fn(con, d)
        con.commit()
        print(f"-- {name}: {n}")
    con.execute("INSERT INTO doc_fts(rowid,title,body,source) "
                "SELECT rowid,title,body,source FROM doc")
    # The freshness record. `head_date` comes from the clone itself where git is
    # available; the build date is always known.
    built = datetime.now(timezone.utc).isoformat(timespec="seconds")
    con.execute("INSERT OR REPLACE INTO meta(key,value) VALUES('built_at',?)", (built,))
    con.execute("INSERT OR REPLACE INTO meta(key,value) VALUES('schema','2')")
    for name in LOADERS:
        d = srcdir / name
        if not d.exists():
            continue
        head = ""
        try:
            head = subprocess.run(
                ["git", "-C", str(d), "log", "-1", "--format=%cI"],
                capture_output=True, text=True, timeout=20,
            ).stdout.strip()
        except Exception:
            head = ""
        n = con.execute("SELECT count(*) FROM doc WHERE source = ?", (name,)).fetchone()[0]
        con.execute(
            "INSERT OR REPLACE INTO source_meta(source,documents,head_date) VALUES(?,?,?)",
            (name, n, head),
        )
    con.commit()
    con.execute("VACUUM")
    for row in con.execute("SELECT source, count(*) FROM doc GROUP BY source"):
        print(f"   {row[0]:14} {row[1]} documents")
    for t in ("capability", "poc", "payload", "driver"):
        print(f"   {t:14} {con.execute(f'SELECT count(*) FROM {t}').fetchone()[0]} rows")
    con.close()
    print(f"== {outp} {outp.stat().st_size / 1048576:.1f} MB")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else "/src",
                  sys.argv[2] if len(sys.argv) > 2 else "/data/kb.db"))
