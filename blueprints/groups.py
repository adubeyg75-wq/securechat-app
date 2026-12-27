"""Group chat routes.

Groups are end-to-end encrypted with a random symmetric group key. The key is
wrapped (ECIES) for each member and only the wrapped blob is stored server-side.
"""
from flask import Blueprint, g, jsonify, request

import database as db
import presence
import security
import serializers

bp = Blueprint("groups", __name__, url_prefix="/api/groups")

MAX_MESSAGE_LEN = 20000


def _members(group_id):
    rows = db.query(
        """SELECT u.id, u.username, u.public_key, m.role
           FROM group_members m JOIN users u ON u.id = m.user_id
           WHERE m.group_id = ? ORDER BY u.username""",
        (group_id,),
    )
    online = presence.online_ids()
    return [
        {
            "id": r["id"],
            "username": r["username"],
            "publicKey": r["public_key"],
            "role": r["role"],
            "online": r["id"] in online,
        }
        for r in rows
    ]


def _is_member(group_id, user_id):
    return db.query(
        "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?",
        (group_id, user_id),
        one=True,
    ) is not None


@bp.get("")
@security.auth_required
def list_groups():
    rows = db.query(
        """SELECT gr.* FROM groups gr
           JOIN group_members m ON m.group_id = gr.id
           WHERE m.user_id = ? ORDER BY gr.name""",
        (g.user["id"],),
    )
    return jsonify(ok=True, groups=[serializers.group(r, _members(r["id"])) for r in rows])


@bp.post("")
@security.auth_required
def create_group():
    body = request.get_json(silent=True) or {}
    name = (body.get("name") or "").strip()
    member_ids = body.get("memberIds") or []
    wrapped_keys = body.get("wrappedKeys") or []

    if not (1 <= len(name) <= 60):
        return jsonify(ok=False, error="Group name must be 1-60 characters"), 400

    ids = set()
    for mid in member_ids:
        try:
            ids.add(int(mid))
        except (TypeError, ValueError):
            continue
    ids.add(g.user["id"])  # creator is always a member

    existing = {
        r["id"]
        for r in db.query(
            f"SELECT id FROM users WHERE id IN ({','.join('?' * len(ids))})", tuple(ids)
        )
    }
    if g.user["id"] not in existing:
        return jsonify(ok=False, error="Unknown user in member list"), 400

    group_id = db.execute(
        "INSERT INTO groups (name, created_by) VALUES (?, ?)", (name, g.user["id"])
    )
    for uid in existing:
        role = "owner" if uid == g.user["id"] else "member"
        db.execute(
            "INSERT OR IGNORE INTO group_members (group_id, user_id, role) VALUES (?, ?, ?)",
            (group_id, uid, role),
        )

    for wk in wrapped_keys:
        try:
            uid = int(wk["userId"])
        except (KeyError, TypeError, ValueError):
            continue
        if uid not in existing:
            continue
        if not wk.get("wrappedKey") or not wk.get("ephemeralPublic") or not wk.get("iv"):
            continue
        db.execute(
            """INSERT INTO group_keys (group_id, user_id, wrapped_key, ephemeral_public, iv)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(group_id, user_id) DO UPDATE SET
                 wrapped_key = excluded.wrapped_key,
                 ephemeral_public = excluded.ephemeral_public,
                 iv = excluded.iv""",
            (group_id, uid, wk["wrappedKey"], wk["ephemeralPublic"], wk["iv"]),
        )

    row = db.query("SELECT * FROM groups WHERE id = ?", (group_id,), one=True)
    return jsonify(ok=True, group=serializers.group(row, _members(group_id)))


@bp.get("/<int:group_id>/key")
@security.auth_required
def my_group_key(group_id):
    if not _is_member(group_id, g.user["id"]):
        return jsonify(ok=False, error="Not a member of this group"), 403
    row = db.query(
        "SELECT wrapped_key, ephemeral_public, iv FROM group_keys WHERE group_id = ? AND user_id = ?",
        (group_id, g.user["id"]),
        one=True,
    )
    if not row:
        return jsonify(ok=False, error="No key available yet"), 404
    return jsonify(
        ok=True,
        wrappedKey=row["wrapped_key"],
        ephemeralPublic=row["ephemeral_public"],
        iv=row["iv"],
    )


@bp.post("/<int:group_id>/members")
@security.auth_required
def add_member(group_id):
    if not _is_member(group_id, g.user["id"]):
        return jsonify(ok=False, error="Not a member of this group"), 403
    body = request.get_json(silent=True) or {}
    try:
        new_id = int(body.get("userId"))
    except (TypeError, ValueError):
        return jsonify(ok=False, error="userId is required"), 400
    if not db.query("SELECT 1 FROM users WHERE id = ?", (new_id,), one=True):
        return jsonify(ok=False, error="User not found"), 404

    db.execute(
        "INSERT OR IGNORE INTO group_members (group_id, user_id, role) VALUES (?, ?, 'member')",
        (group_id, new_id),
    )
    wk = body.get("wrappedKey")
    if wk and body.get("ephemeralPublic") and body.get("iv"):
        db.execute(
            """INSERT INTO group_keys (group_id, user_id, wrapped_key, ephemeral_public, iv)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(group_id, user_id) DO UPDATE SET
                 wrapped_key = excluded.wrapped_key,
                 ephemeral_public = excluded.ephemeral_public,
                 iv = excluded.iv""",
            (group_id, new_id, wk, body["ephemeralPublic"], body["iv"]),
        )
    return jsonify(ok=True, members=_members(group_id))


@bp.delete("/<int:group_id>/members/<int:user_id>")
@security.auth_required
def remove_member(group_id, user_id):
    group = db.query("SELECT * FROM groups WHERE id = ?", (group_id,), one=True)
    if not group:
        return jsonify(ok=False, error="Group not found"), 404
    is_owner = group["created_by"] == g.user["id"]
    if not is_owner and user_id != g.user["id"]:
        return jsonify(ok=False, error="Only the group owner can remove members"), 403
    db.execute("DELETE FROM group_members WHERE group_id = ? AND user_id = ?", (group_id, user_id))
    db.execute("DELETE FROM group_keys WHERE group_id = ? AND user_id = ?", (group_id, user_id))
    return jsonify(ok=True, members=_members(group_id))


@bp.get("/<int:group_id>/messages")
@security.auth_required
def group_history(group_id):
    if not _is_member(group_id, g.user["id"]):
        return jsonify(ok=False, error="Not a member of this group"), 403
    after = request.args.get("after", default=0, type=int) or 0
    before = request.args.get("before", default=0, type=int) or 0
    limit = max(1, min(request.args.get("limit", default=200, type=int) or 200, 500))
    if before:
        rows = db.query(
            """SELECT * FROM (
                 SELECT * FROM group_messages WHERE group_id = ? AND id < ?
                 ORDER BY id DESC LIMIT ?
               ) ORDER BY id ASC""",
            (group_id, before, limit),
        )
    elif after:
        rows = db.query(
            "SELECT * FROM group_messages WHERE group_id = ? AND id > ? ORDER BY id ASC LIMIT ?",
            (group_id, after, limit),
        )
    else:
        # Initial load: the most recent `limit` messages, oldest-first.
        rows = db.query(
            """SELECT * FROM (
                 SELECT * FROM group_messages WHERE group_id = ? ORDER BY id DESC LIMIT ?
               ) ORDER BY id ASC""",
            (group_id, limit),
        )
    return jsonify(ok=True, messages=[serializers.group_message(r) for r in rows])


@bp.post("/<int:group_id>/messages")
@security.auth_required
def send_group(group_id):
    """REST fallback used when the socket is not connected."""
    if not _is_member(group_id, g.user["id"]):
        return jsonify(ok=False, error="Not a member of this group"), 403
    body = request.get_json(silent=True) or {}
    ciphertext = body.get("ciphertext")
    iv = body.get("iv")
    msg_type = body.get("msgType") or "text"
    client_msg_id = body.get("clientMsgId")
    if not ciphertext or len(ciphertext) > MAX_MESSAGE_LEN:
        return jsonify(ok=False, error="Invalid or missing ciphertext"), 400

    msg_id = db.execute(
        """INSERT INTO group_messages (group_id, sender_id, ciphertext, iv, msg_type, client_msg_id)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (group_id, g.user["id"], ciphertext, iv, msg_type, client_msg_id),
    )
    row = db.query("SELECT * FROM group_messages WHERE id = ?", (msg_id,), one=True)
    return jsonify(ok=True, message=serializers.group_message(row))
