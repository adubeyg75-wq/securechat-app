"""ICE server config for WebRTC calls.

Always returns free Cloudflare + Google STUN. If CF_TURN_KEY_ID and
CF_TURN_API_TOKEN are set (Cloudflare Realtime TURN, 1,000 GB/month free),
short-lived TURN credentials are minted server-side so the API token never
reaches the browser. If that call fails (e.g. outbound internet is blocked
on a PythonAnywhere free account), the app falls back to STUN only.
"""
import json
import time
import urllib.request

from flask import Blueprint, jsonify

import config
import security

bp = Blueprint("calls", __name__, url_prefix="/api/calls")

STUN = [{"urls": ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"]}]
_cache = {"exp": 0, "servers": None}


def _cloudflare_turn():
    key_id, token = config.CF_TURN_KEY_ID, config.CF_TURN_API_TOKEN
    if not key_id or not token:
        return None
    if _cache["servers"] and _cache["exp"] > time.time():
        return _cache["servers"]
    req = urllib.request.Request(
        f"https://rtc.live.cloudflare.com/v1/turn/keys/{key_id}/credentials/generate",
        data=json.dumps({"ttl": 86400}).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        data = json.loads(resp.read().decode())
    servers = data.get("iceServers")
    if isinstance(servers, dict):
        servers = [servers]
    if not servers:
        return None
    _cache.update(servers=servers, exp=time.time() + 6 * 3600)  # reuse well inside ttl
    return servers


@bp.get("/ice")
@security.auth_required
def ice_servers():
    try:
        turn = _cloudflare_turn()
    except Exception:  # network blocked / bad key -> STUN only
        turn = None
    return jsonify(ok=True, iceServers=STUN + (turn or []), turn=bool(turn))
