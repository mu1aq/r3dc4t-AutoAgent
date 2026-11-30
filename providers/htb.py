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
import time
import urllib.error
import urllib.request
from pathlib import Path

NAME = "htb"
UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/149.0.0.0 Safari/537.36")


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
def _req(cfg: dict, method: str, ep: str, body: dict | None = None,
         v5: bool = False, tok: str | None = None) -> dict:
    base = cfg["htb"]["api_v5"] if v5 else cfg["htb"]["api_v4"]
    tok = tok if tok is not None else token(cfg)
    if not tok:
        return {"error": "no HTB token (drop a fresh HAR in htb.har_src)"}
    data = json.dumps(body).encode() if body else None
    req = urllib.request.Request(f"{base}/{ep}", data=data, method=method, headers={
        "Authorization": f"Bearer {tok}",
        "Accept": "application/json, text/plain, */*",
        "User-Agent": UA,
        "Referer": "https://app.hackthebox.com/",
        "Origin": "https://app.hackthebox.com",
        **({"Content-Type": "application/json"} if data else {}),
    })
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


def ensure_token(cfg: dict, verbose: bool = True) -> tuple[bool, str]:
    """Live token or bust. Order: existing -> newest HAR -> fail with a clear reason."""
    def say(m):
        if verbose:
            print(f"[htb] {m}")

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
    print(f"[htb] spawning {res['name']} (id {res['id']}) ...")
    spawn(cfg, res["id"])
    tries = int(cfg["htb"]["ip_wait_tries"])
    iv = int(cfg["htb"]["ip_wait_interval_s"])
    for i in range(1, tries + 1):
        a = active(cfg).get("info") or {}
        if a.get("ip"):
            res["ip"] = a["ip"]
            return res
        print(f"[htb] waiting for IP ({i}/{tries}, next in {iv}s)")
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


def is_complete(rundir: Path, cfg: dict) -> bool:
    from redcat.objective import complete
    return complete(rundir, cfg)
