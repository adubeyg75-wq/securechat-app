"""1:1 message routes (history, REST send fallback, read receipts)."""
from flask import Blueprint, g, jsonify, request

import database as db
import messaging
import serializers
import security

bp = Blueprint("messages", __name__, url_prefix="/api/messages")

MAX_MESSAGE_LEN = 20000


def _valid_payload(ciphertext, iv):
    return bool(ciphertext) and len(ciphertext) <= MAX_MESSAGE_LEN and (iv is None or len(iv) <= 64)


@bp.get("/conversation")
@security.auth_required
def conversation():
    peer = request.args.get("peer", type=int)
    after = request.args.get("after", default=0, type=int) or 0
    before = request.args.get("before", default=0, type=int) or 0
    limit = request.args.get("limit", default=200, type=int) or 200
    limit = max(1, min(limit, 500))
    if not peer:
        return jsonify(ok=False, error="peer is required"), 400
    if peer == g.user["id"]:
        return jsonify(ok=False, error="Cannot chat with yourself"), 400

    if before:
        # Oldest-first page of messages strictly older than `before`.
        rows = db.query(
            """SELECT * FROM (
                 SELECT * FROM messages
                   WHERE ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))
                     AND id < ?
                   ORDER BY id DESC LIMIT ?
               ) ORDER BY id ASC""",
            (g.user["id"], peer, peer, g.user["id"], before, limit),
        )
    elif after:
        rows = db.query(
            """SELECT * FROM messages
               WHERE ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))
                 AND id > ?
               ORDER BY id ASC LIMIT ?""",
            (g.user["id"], peer, peer, g.user["id"], after, limit),
        )
    else:
        # Initial load: the most recent `limit` messages, oldest-first.
        rows = db.query(
            """SELECT * FROM (
                 SELECT * FROM messages
                   WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
                   ORDER BY id DESC LIMIT ?
               ) ORDER BY id ASC""",
            (g.user["id"], peer, peer, g.user["id"], limit),
        )
    return jsonify(ok=True, messages=[serializers.message(r) for r in rows])


@bp.post("/send")
@security.auth_required
def send():
    """REST fallback used when the socket is not connected."""
    body = request.get_json(silent=True) or {}
    ciphertext = body.get("ciphertext")
    iv = body.get("iv")
    msg_type = body.get("msgType") or "text"
    client_msg_id = body.get("clientMsgId")

    try:
        peer = int(body.get("peer"))
    except (TypeError, ValueError):
        return jsonify(ok=False, error="peer must be a user id"), 400
    if peer == g.user["id"]:
        return jsonify(ok=False, error="Cannot chat with yourself"), 400
    if not db.query("SELECT 1 FROM users WHERE id = ?", (peer,), one=True):
        return jsonify(ok=False, error="Recipient not found"), 404
    if not _valid_payload(ciphertext, iv):
        return jsonify(ok=False, error="Invalid or missing ciphertext"), 400

    msg_id = db.execute(
        """INSERT INTO messages (sender_id, receiver_id, ciphertext, iv, msg_type, client_msg_id)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (g.user["id"], peer, ciphertext, iv, msg_type, client_msg_id),
    )
    row = db.query("SELECT * FROM messages WHERE id = ?", (msg_id,), one=True)
    return jsonify(ok=True, message=serializers.message(row))


@bp.get("/updates")
@security.auth_required
def updates():
    """Polling fallback for environments without WebSockets (e.g. PythonAnywhere).

    Returns both 1:1 and group messages newer than the given cursors.
    """
    after = request.args.get("after", default=0, type=int) or 0
    gafter = request.args.get("gafter", default=0, type=int) or 0
    msgs = db.query(
        """SELECT * FROM messages
           WHERE (sender_id = ? OR receiver_id = ?) AND id > ?
           ORDER BY id ASC LIMIT 200""",
        (g.user["id"], g.user["id"], after),
    )
    gmsgs = db.query(
        """SELECT gm.* FROM group_messages gm
           JOIN group_members m ON m.group_id = gm.group_id
           WHERE m.user_id = ? AND gm.id > ?
           ORDER BY gm.id ASC LIMIT 200""",
        (g.user["id"], gafter),
    )
    return jsonify(
        ok=True,
        messages=[serializers.message(r) for r in msgs],
        groupMessages=[serializers.group_message(r) for r in gmsgs],
    )


@bp.post("/bot-send")
@security.auth_required
def send_to_bot():
    """REST fallback when a human sends a plaintext message to a bot account."""
    body = request.get_json(silent=True) or {}
    text = body.get("text")
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_MESSAGE_LEN:
        return jsonify(ok=False, error="text must be 1-20000 characters"), 400
    try:
        peer = int(body.get("peer"))
    except (TypeError, ValueError):
        return jsonify(ok=False, error="peer must be a user id"), 400
    target = db.query(
        "SELECT id, username FROM users WHERE id = ? AND is_bot = TRUE", (peer,), one=True
    )
    if not target:
        return jsonify(ok=False, error="Bot not found"), 404

    msg = messaging.deliver(
        g.user["id"], target["id"], text, None,
        msg_type="bot_in", client_msg_id=body.get("clientMsgId"), plain_body=text,
    )
    return jsonify(ok=True, message=msg)


@bp.post("/read")
@security.auth_required
def mark_read():
    body = request.get_json(silent=True) or {}
    try:
        peer = int(body.get("peer"))
    except (TypeError, ValueError):
        return jsonify(ok=False, error="peer must be a user id"), 400

    db.execute(
        "UPDATE messages SET read = 1 WHERE sender_id = ? AND receiver_id = ? AND read = 0",
        (peer, g.user["id"]),
    )
    return jsonify(ok=True)
