"""Web Push notifications (VAPID + RFC 8291) via pywebpush.

VAPID keys are generated once and persisted in Postgres (or under instance/
for local SQLite). Push is optional: if pywebpush is not installed everything
degrades to a no-op.
"""
import base64
import json
import logging

import config
import database as db

log = logging.getLogger("securechat.push")

try:
    from pywebpush import WebPushException, webpush
    _HAS_PY_WEBPUSH = True
except ImportError:  # pragma: no cover - optional dependency
    webpush = None

    class WebPushException(Exception):
        pass

    _HAS_PY_WEBPUSH = False

try:
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    _HAS_CRYPTO = True
except ImportError:  # pragma: no cover
    _HAS_CRYPTO = False

PEM_PATH = config.INSTANCE_DIR / "vapid_private.pem"
PUB_PATH = config.INSTANCE_DIR / "vapid_public.txt"


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _generate_vapid():
    private_key = ec.generate_private_key(ec.SECP256R1())
    pem = private_key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.TraditionalOpenSSL,
        serialization.NoEncryption(),
    ).decode("ascii")
    public_raw = private_key.public_key().public_bytes(
        serialization.Encoding.X962,
        serialization.PublicFormat.UncompressedPoint,
    )
    pub = _b64url(public_raw)
    return pem, pub


def ensure_vapid_keys():
    if not _HAS_CRYPTO:
        return
    if PEM_PATH.exists() and PUB_PATH.exists():
        return
    if config.IS_POSTGRES:
        # Keep VAPID keys in Postgres so push subscriptions stay valid across
        # Render restarts/redeploys (instance/ is ephemeral there).
        saved = config.get_app_secret("vapid_keys")
        if saved:
            try:
                obj = json.loads(saved)
                PEM_PATH.write_text(obj["pem"], encoding="ascii")
                PUB_PATH.write_text(obj["pub"], encoding="ascii")
                return
            except (ValueError, KeyError, TypeError):
                pass
        pem, pub = _generate_vapid()
        config.set_app_secret("vapid_keys", json.dumps({"pem": pem, "pub": pub}))
        # Re-read: another worker may have won the INSERT ... DO NOTHING race.
        saved = config.get_app_secret("vapid_keys") or json.dumps({"pem": pem, "pub": pub})
        obj = json.loads(saved)
        PEM_PATH.write_text(obj["pem"], encoding="ascii")
        PUB_PATH.write_text(obj["pub"], encoding="ascii")
        return
    pem, pub = _generate_vapid()
    PEM_PATH.write_text(pem, encoding="ascii")
    PUB_PATH.write_text(pub, encoding="ascii")


def public_key() -> str:
    ensure_vapid_keys()
    if PUB_PATH.exists():
        return PUB_PATH.read_text(encoding="ascii").strip()
    return ""


def push_enabled() -> bool:
    return _HAS_PY_WEBPUSH and PEM_PATH.exists()


def send_to_user(user_id: int, payload: dict):
    """Best-effort push to every subscription of a user; prunes dead endpoints."""
    if not push_enabled():
        log.info("push skipped: pywebpush not installed or VAPID key missing")
        return
    subs = db.query(
        "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?",
        (user_id,),
    )
    if not subs:
        log.info("push skipped: user %s has no subscriptions", user_id)
        return
    data = json.dumps(payload)
    for sub in subs:
        info = {
            "endpoint": sub["endpoint"],
            "keys": {"p256dh": sub["p256dh"], "auth": sub["auth"]},
        }
        try:
            webpush(
                subscription_info=info,
                data=data,
                vapid_private_key=str(PEM_PATH),
                vapid_claims={"sub": config.VAPID_SUBJECT},
            )
            log.info("push delivered: user=%s sub=%s type=%s", user_id, sub["id"], payload.get("type"))
        except WebPushException as exc:  # noqa: PERF203
            status = getattr(getattr(exc, "response", None), "status_code", None)
            log.warning("push failed: user=%s sub=%s status=%s err=%s", user_id, sub["id"], status, str(exc)[:300])
            if status in (404, 410):
                db.execute("DELETE FROM push_subscriptions WHERE id = ?", (sub["id"],))
        except Exception as exc:  # pragma: no cover - never let push break messaging
            log.warning("push error: user=%s sub=%s err=%s", user_id, sub["id"], str(exc)[:300])
            continue
