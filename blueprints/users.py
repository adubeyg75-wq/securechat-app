"""User directory."""
from flask import Blueprint, g, jsonify

import database as db
import presence
import security

bp = Blueprint("users", __name__, url_prefix="/api/users")


@bp.get("")
@security.auth_required
def list_users():
    rows = db.query(
        "SELECT id, username, public_key, is_bot, last_seen FROM users WHERE id != ? ORDER BY username",
        (g.user["id"],),
    )
    online = presence.online_ids()
    users = [
        {
            "id": r["id"],
            "username": r["username"],
            "publicKey": r["public_key"],
            "isBot": bool(r["is_bot"]),
            "online": r["id"] in online,
            "lastSeen": r["last_seen"],
        }
        for r in rows
    ]
    return jsonify(ok=True, users=users)


@bp.get("/<int:user_id>")
@security.auth_required
def get_user(user_id):
    row = db.query("SELECT id, username, public_key, is_bot, last_seen FROM users WHERE id = ?", (user_id,), one=True)
    if not row:
        return jsonify(ok=False, error="User not found"), 404
    return jsonify(
        ok=True,
        user={
            "id": row["id"],
            "username": row["username"],
            "publicKey": row["public_key"],
            "isBot": bool(row["is_bot"]),
            "online": presence.is_online(row["id"]),
            "lastSeen": row["last_seen"],
        },
    )
