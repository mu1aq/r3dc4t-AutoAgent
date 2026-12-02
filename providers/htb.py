"""Hack The Box provider: HAR-driven token automation + the labs API.

Both behaviours are kept deliberately (they work and they are hands-off):
  * `claude setup-token` OAuth stays the Claude auth path (.env, hand-written).
  * HTB's web-app token is refreshed AUTOMATICALLY from the newest DevTools HAR.

One change from redcat4: the extracted token is cached to var/state/htb_token
(0600) instead of being written back into .env. redcat4 rewrote .env on every
refresh and left .env.bak.<epoch> files behind — five of them in the tree — which
is exactly how a hand-maintained config rots. Nothing machine-writes .env here.
"""
from __future__ import annotations

import base64
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

NAME = "htb"
UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/149.0.0.0 Safari/537.36")

# ── endpoint provenance ──────────────────────────────────────────────────────
# HTB publishes no usable API reference: the Postman doc points at
# www.hackthebox.com/api/v4, which is now the marketing site. The live API is
# labs.hackthebox.com, and its paths have to be DISCOVERED from a DevTools HAR of
# the logged-in web app — the same capture the token comes from.
#
# So each endpoint records where it came from, and this project's own evidence rule
# applies to itself: "observed" means a HAR actually contains that request.
# `redcat target endpoints <har>` regenerates the observed set from any capture.
#
# Audited against the six HARs in var/har on 2026-12-01.
ENDPOINTS = {
    "profile":   {"path": "machine/profile/{name}", "ver": "v4", "method": "GET",
                  "provenance": "observed (6x GET)"},
    "active":    {"path": "virtual_machine/active", "ver": "v5", "method": "GET",
                  "provenance": "observed (5x GET)"},
    "terminate": {"path": "vm/terminate", "ver": "v4", "method": "POST",
                  "provenance": "observed (2x POST)"},
    # NOT observed in any capture. Taken from redcat4, which cited the maintained
    # htb-operator CLI rather than a HAR. They are the WRITE operations, so they are
    # the ones worth verifying first against a fresh capture of a real spawn/reset
    # and a real flag submission.
    "spawn":     {"path": "vm/spawn", "ver": "v4", "method": "POST",
                  "provenance": "UNVERIFIED — cited from htb-operator, never captured"},
    "reset":     {"path": "vm/reset", "ver": "v4", "method": "POST",
                  "provenance": "UNVERIFIED — cited from htb-operator, never captured"},
    "own":       {"path": "machine/own", "ver": "v5", "method": "POST",
                  "provenance": "UNVERIFIED — cited from htb-operator, never captured"},
}

# Observed in the captures and NOT used yet. Each is a capability currently being
# inferred instead of asked for; recorded so the next person does not re-derive it.
OBSERVED_UNUSED = {
    "v5/connections": "assigned_server + location_type_friendly, e.g. "
                      "'AU - Machines VIP+' — the wrong-VPN-region problem that "
                      "core/net.sh currently infers from a ping",
    "v4/machines/{id}/adventure": "the flag roster: per-proof title, masked_flag "
                                  "('32 hex characters') and completed — the "
                                  "authoritative answer to what this target requires",
    "v5/machines": "paginated active list: name, os, difficultyText, id, free",
    "v4/user/info": "isDedicatedVip, canAccessVIP, server_id",
    "v4/machine/walkthrough/random": "walkthrough content is reachable BY API, which "
                                     "is why the spoiler block is not optional",
}


# ── token ────────────────────────────────────────────────────────────────────
def _cache_path(cfg: dict) -> Path:
    root = Path(cfg["_resolved"]["root"])
    return root / cfg["htb"].get("token_cache", "var/state/htb_token")


def cached_token(cfg: dict) -> str:
    p = _cache_path(cfg)
    if p.is_file():
        return p.read_text().strip()
    return ""


def _store_token(cfg: dict, tok: str) -> Path:
    p = _cache_path(cfg)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(tok.strip() + "\n")
    p.chmod(0o600)
    return p


def jwt_claims(tok: str) -> dict:
    try:
        payload = tok.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        return json.loads(base64.urlsafe_b64decode(payload))
    except Exception:
        return {}


def token(cfg: dict) -> str:
    """Hand-pinned HTB_TOKEN wins; otherwise the auto-refreshed cache."""
    from redcat.config import load_dotenv
    env = os.environ.get("HTB_TOKEN") or load_dotenv(Path(cfg["_resolved"]["root"])).get("HTB_TOKEN", "")
    return env.strip() or cached_token(cfg)


# ── api ──────────────────────────────────────────────────────────────────────
def _build(url: str, method: str, body: dict | None, tok: str):
    data = json.dumps(body).encode() if body else None
    return urllib.request.Request(url, data=data, method=method, headers={
        "Authorization": f"Bearer {tok}",
        "Accept": "application/json, text/plain, */*",
        "User-Agent": UA,
        "Referer": "https://app.hackthebox.com/",
        "Origin": "https://app.hackthebox.com",
        **({"Content-Type": "application/json"} if data else {}),
    })


def _raw(cfg: dict, ep: str, v5: bool = False) -> bytes:
    """A GET whose body is a FILE, not JSON. b"" on any failure."""
    base = cfg["htb"]["api_v5"] if v5 else cfg["htb"]["api_v4"]
    tok = token(cfg)
    if not tok:
        return b""
    try:
        with urllib.request.urlopen(_build(f"{base}/{ep}", "GET", None, tok),
                                    timeout=180) as r:
            return r.read()
    except Exception:
        return b""


def _req(cfg: dict, method: str, ep: str, body: dict | None = None,
         v5: bool = False, tok: str | None = None) -> dict:
    base = cfg["htb"]["api_v5"] if v5 else cfg["htb"]["api_v4"]
    tok = tok if tok is not None else token(cfg)
    if not tok:
        return {"error": "no HTB token (drop a fresh HAR in htb.har_src)"}
    req = _build(f"{base}/{ep}", method, body, tok)
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            return json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read().decode() or "{}") | {"_http": e.code}
        except Exception:
            return {"error": f"HTTP {e.code}", "_http": e.code}
    except Exception as e:
        return {"error": f"{type(e).__name__}: {e}"}


def profile(cfg, name_or_id):   return _req(cfg, "GET", f"machine/profile/{name_or_id}")
def active(cfg):                return _req(cfg, "GET", "virtual_machine/active", v5=True)
def spawn(cfg, mid):            return _req(cfg, "POST", "vm/spawn", {"machine_id": mid})
def terminate(cfg, mid):        return _req(cfg, "POST", "vm/terminate", {"machine_id": mid})
def reset(cfg, mid):            return _req(cfg, "POST", "vm/reset", {"machine_id": mid})


def submit_flag(cfg, mid, flag):
    return _req(cfg, "POST", cfg["htb"]["own_endpoint"],
                {"machine_id": mid, "flag": flag}, v5=True)


def token_live(cfg: dict, tok: str | None = None) -> bool:
    r = _req(cfg, "GET", "virtual_machine/active", v5=True, tok=tok)
    return "info" in r


# ── HAR automation (ported from redcat4 tools/env-setting/set_token_from_har.sh) ──
def import_har(cfg: dict) -> Path | None:
    """Copy the newest *.har from htb.har_src into var/har/ (no-op if already there)."""
    root = Path(cfg["_resolved"]["root"])
    src = Path(os.path.expanduser(cfg["htb"].get("har_src", "var/har")))
    if not src.is_absolute():
        src = root / src
    dst_dir = root / "var/har"
    dst_dir.mkdir(parents=True, exist_ok=True)
    cands = sorted(src.glob("*.har"), key=lambda p: p.stat().st_mtime, reverse=True) \
        if src.is_dir() else []
    if not cands:
        return None
    newest = cands[0]
    dst = dst_dir / newest.name
    if dst.resolve() == newest.resolve():
        return newest
    if not dst.exists() or newest.stat().st_mtime > dst.stat().st_mtime:
        shutil.copy2(newest, dst)
    return dst


def endpoints_from_har(paths: list[Path]) -> dict[str, dict]:
    """Discover the live API from a capture. -> {"<ver>/<path>": {...}}

    This is the point the HTB integration turns on: the endpoints are not
    documented anywhere usable, so they come from the same DevTools HAR as the
    token. Numeric ids are collapsed so paths group.
    """
    import collections
    import re
    out: dict[str, dict] = {}
    for h in paths:
        try:
            d = json.loads(Path(h).read_text(errors="replace"))
        except Exception:
            continue
        for e in d.get("log", {}).get("entries", []):
            req = e.get("request", {})
            url = req.get("url", "")
            m = re.search(r"https://([^/]+)/api/(v\d+)/(.+?)(\?|$)", url)
            if not m or "hackthebox.com" not in m.group(1):
                continue
            method = req.get("method", "?")
            if method == "OPTIONS":        # CORS preflight, not a real call
                continue
            key = f"{m.group(2)}/{re.sub(r'/\d+', '/{id}', m.group(3))}"
            rec = out.setdefault(key, {"methods": set(), "count": 0, "host": m.group(1)})
            rec["methods"].add(method)
            rec["count"] += 1
    for rec in out.values():
        rec["methods"] = sorted(rec["methods"])
    return out


def token_from_har(har: Path) -> str:
    """The Bearer the web app sends to labs.hackthebox.com (aud:6)."""
    try:
        d = json.loads(Path(har).read_text(errors="replace"))
    except Exception:
        return ""
    for e in d.get("log", {}).get("entries", []):
        url = e.get("request", {}).get("url", "")
        if "labs.hackthebox.com/api" not in url:
            continue
        for h in e.get("request", {}).get("headers", []):
            if h.get("name", "").lower() == "authorization":
                v = (h.get("value") or "").strip()
                if v.lower().startswith("bearer "):
                    return v[7:].strip()
    return ""


def _say(m: str) -> None:
    """Progress goes to STDERR, never stdout.

    The launcher captures this module's stdout as JSON: core/run_loop.sh runs the prep
    block with PREP="$(python3 - ...)" and parses it. A `[htb] token OK ...` line on
    stdout made that JSON unparseable, so rundir came back empty and the run died
    downstream with `cd: null directory` and a missing /config.json — a failure that
    named neither the token nor the provider. The operator still sees these lines;
    command substitution simply does not.
    """
    print(f"[htb] {m}", file=sys.stderr)


def ensure_token(cfg: dict, verbose: bool = True) -> tuple[bool, str]:
    """Live token or bust. Order: existing -> newest HAR -> fail with a clear reason."""
    def say(m):
        if verbose:
            _say(m)

    cur = token(cfg)
    if cur and token_live(cfg, cur):
        c = jwt_claims(cur)
        say(f"token OK (aud={c.get('aud','?')}, exp={time.strftime('%F %T', time.gmtime(c.get('exp', 0)))})")
        return True, "live"
    har = import_har(cfg)
    root = Path(cfg["_resolved"]["root"])
    pool = sorted((root / "var/har").glob("*.har"),
                  key=lambda p: p.stat().st_mtime, reverse=True)
    if har and har not in pool:
        pool.insert(0, har)
    for h in pool[:3]:
        tok = token_from_har(h)
        if not tok:
            continue
        if token_live(cfg, tok):
            _store_token(cfg, tok)
            c = jwt_claims(tok)
            say(f"refreshed from {h.name} (aud={c.get('aud','?')}) -> {_cache_path(cfg)}")
            return True, f"refreshed:{h.name}"
        say(f"{h.name}: token found but not accepted by labs (stale HAR?)")
    src = cfg["htb"].get("har_src", "var/har")
    return False, (f"no live token. Save a HAR from a logged-in app.hackthebox.com "
                   f"(DevTools > Network > Save all as HAR) into {src}/")


# `v5/connections` connection type per lab kind. The endpoint returns one row per
# product; only the row for the product you are on carries an assigned_server.
LAB_CONN_TYPE = {"machine": "labs", "prolab": "prolab",
                 "startingpoint": "starting_point"}


def assigned_server(cfg: dict, lab_kind: str = "") -> dict:
    """Which VPN server HTB has put this account's connection on. {} if unknown.

    The authoritative answer. core/net.sh used to infer a wrong server from a ping,
    which cannot work against a host that drops ICMP -- and on the first live
    engagement that is exactly what happened: the EU profile was up, every one of
    65535 ports read `filtered`, and the launcher reported "not answering yet (may be
    booting, or ICMP-filtered)". The machine had been behind "US Machines VIP+ 4" the
    whole time. Two hours and fifteen minutes went into probing a segment this
    account's tunnel had no path to.

    The provenance note on this endpoint in `redcat target endpoints` had already
    named the problem -- "the wrong-VPN-region problem that core/net.sh currently
    infers from a ping" -- so the data was there and nothing asked for it.
    """
    kind = (lab_kind or cfg.get("htb", {}).get("lab_kind") or "machine").strip().lower()
    want = LAB_CONN_TYPE.get(kind)
    if not want:
        return {}
    for c in (_req(cfg, "GET", "connections", v5=True).get("data") or []):
        if c.get("type") != want:
            continue
        a = c.get("assigned_server") or {}
        if a.get("id"):
            return {"id": a["id"], "name": a.get("friendly_name") or "",
                    "location": a.get("location") or "",
                    "friendly": c.get("location_type_friendly") or ""}
    return {}


def ovpn_for_server(cfg: dict, sid: int, vpn_dir: Path) -> Path | None:
    """The .ovpn for one server id, cached under vpn_dir. None if it cannot be had.

    Downloading beats matching a filename. A profile's server is not recoverable from
    its name -- "US Machines VIP+ 4" against `machines_eu-dedivip-4.ovpn` is a string
    problem with a wrong answer -- so the file is fetched BY ID and the question
    disappears. Key material, so 0600 and never logged.
    """
    dst = vpn_dir / f"htb-{sid}.ovpn"
    if dst.is_file() and dst.stat().st_size > 512:
        return dst
    body = _raw(cfg, f"access/ovpnfile/{sid}/0")
    if not (b"BEGIN CERTIFICATE" in body or b"\nremote " in body):
        return None
    vpn_dir.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(body)
    dst.chmod(0o600)
    return dst


def vpn_profile(cfg: dict, lab_kind: str = "") -> str:
    """The .ovpn this lab needs, relative to the root. "" when nothing can be had.

    Selected by the server HTB ASSIGNED, not by a filename pattern. The glob is kept
    only as an offline fallback, and it says so, because a glob cannot know which
    server a file belongs to: on the first live engagement it matched an EU profile
    while the account was on "US Machines VIP+ 4", and the whole run reached nothing.

    An explicit [network].vpn in engagement.toml always wins over this; the caller
    checks that first.
    """
    root = Path(cfg["_resolved"]["root"])
    h = cfg.get("htb", {})
    d = Path(os.path.expanduser(h.get("vpn_dir", "var/vpn")))
    if not d.is_absolute():
        d = root / d

    def rel(p: Path) -> str:
        try:
            return str(p.relative_to(root))
        except ValueError:
            return str(p)

    srv = assigned_server(cfg, lab_kind)
    if srv.get("id"):
        got = ovpn_for_server(cfg, srv["id"], d)
        if got:
            _say(f"VPN: {srv['name']} (server {srv['id']}) -> {rel(got)}")
            return rel(got)
        _say(f"VPN: assigned to {srv['name']} (server {srv['id']}) but its profile "
             f"could not be downloaded; falling back to a filename match")

    kind = (lab_kind or h.get("lab_kind") or "machine").strip().lower()
    # named explicitly rather than built as f"vpn_glob_{kind}": a knob assembled from
    # a variable is invisible to eval/replay/check_knobs_read.py and to anyone
    # grepping for it, and an unknown kind should pick nothing rather than silently
    # miss a knob that does exist.
    glob = {"machine": h.get("vpn_glob_machine"),
            "prolab": h.get("vpn_glob_prolab")}.get(kind)
    if not glob:
        return ""
    hits = sorted(d.glob(glob)) if d.is_dir() else []
    if not hits:
        return ""
    _say(f"VPN: picked {hits[0].name} by filename — the assigned server could NOT be "
         f"verified, so this may be the wrong region")
    return rel(hits[0])


# ── provider contract ────────────────────────────────────────────────────────
def resolve(target: str, cfg: dict) -> dict:
    import ipaddress
    try:
        ipaddress.ip_address(target)
        return {"name": target, "ip": target, "id": None, "os": "", "difficulty": "",
                "mode": "ip-only"}
    except ValueError:
        pass
    ok, why = ensure_token(cfg)
    if not ok:
        raise SystemExit(f"[htb] '{target}' is a NAME but {why}")
    p = profile(cfg, target).get("info", {})
    if not p.get("name"):
        raise SystemExit(f"[htb] could not resolve machine {target!r} (bad name or dead token)")
    return {"name": p["name"], "id": p.get("id"), "ip": p.get("ip") or "",
            "os": p.get("os", ""), "difficulty": p.get("difficultyText", ""),
            "mode": "api"}


def start(res: dict, cfg: dict) -> dict:
    if not res.get("id") or res.get("ip"):
        return res
    a = active(cfg).get("info") or {}
    if a.get("id") == res["id"] and a.get("ip"):
        res["ip"] = a["ip"]
        return res
    _say(f"spawning {res['name']} (id {res['id']}) ...")
    spawn(cfg, res["id"])
    tries = int(cfg["htb"]["ip_wait_tries"])
    iv = int(cfg["htb"]["ip_wait_interval_s"])
    for i in range(1, tries + 1):
        a = active(cfg).get("info") or {}
        if a.get("ip"):
            res["ip"] = a["ip"]
            return res
        _say(f"waiting for IP ({i}/{tries}, next in {iv}s)")
        time.sleep(iv)
    raise SystemExit("[htb] no IP after the spawn window — set it in target.env and re-run")


def stop(res: dict, cfg: dict) -> bool:
    if not res.get("id") or not cfg["htb"].get("stop_on_solve", True):
        return False
    return "error" not in terminate(cfg, res["id"])


def submit_proof(res: dict, kind: str, value: str, cfg: dict) -> tuple[bool, str]:
    if not res.get("id"):
        return (False, "ip-only mode: no submission channel")
    r = submit_flag(cfg, res["id"], value)
    msg = str(r.get("message") or r.get("error") or r)
    ok = bool(r.get("status") or "correct" in msg.lower() or "owned" in msg.lower())
    return (ok, msg)


def info(target: str, cfg: dict) -> dict:
    """Machine profile, for `redcat target info`."""
    ok, why = ensure_token(cfg, verbose=False)
    if not ok:
        return {"error": why}
    return profile(cfg, target).get("info", {}) or {"error": f"no such machine: {target}"}


def reset_target(res: dict, cfg: dict) -> tuple[bool, str]:
    """Reset a stuck box. redcat4 exposed this through scripts/machine.sh; redcat5
    defined the API function and gave the operator no way to reach it."""
    if not res.get("id"):
        return (False, "ip-only mode: no provider channel")
    r = reset(cfg, res["id"])
    msg = str(r.get("message") or r.get("error") or r)
    return ("error" not in r, msg)
