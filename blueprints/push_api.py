"""Web Push subscription routes."""
from flask import Blueprint, current_app, g, jsonify, request

import database as db
import push
import security

bp = Blueprint("push_api", __name__, url_prefix="/api/push")


@bp.get("/key")
def public_key():
    return jsonify(ok=True, enabled=push.push_enabled(), publicKey=push.public_key())


@bp.post("/subscribe")
@security.auth_required
def subscribe():
    body = request.get_json(silent=True) or {}
    endpoint = body.get("endpoint")
    keys = body.get("keys") or {}
    p256dh = keys.get("p256dh")
    auth = keys.get("auth")
    if not endpoint or not p256dh or not auth:
        return jsonify(ok=False, error="Invalid subscription"), 400

    db.execute(
        """INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(endpoint) DO UPDATE SET
             user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth""",
        (g.user["id"], endpoint, p256dh, auth),
    )
    current_app.logger.info("push subscribed: user=%s endpoint=%s", g.user["id"], endpoint[:120])
    return jsonify(ok=True)


@bp.post("/unsubscribe")
@security.auth_required
def unsubscribe():
    body = request.get_json(silent=True) or {}
    endpoint = body.get("endpoint")
    if not endpoint:
        return jsonify(ok=False, error="endpoint required"), 400
    db.execute("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?", (endpoint, g.user["id"]))
    return jsonify(ok=True)


@bp.post("/test")
@security.auth_required
def test_push():
    push.send_to_user(
        g.user["id"],
        {
            "title": "SecureChat",
            "body": "Push notifications are working.",
            "type": "test",
            "url": "/",
        },
    )
    return jsonify(ok=True)
