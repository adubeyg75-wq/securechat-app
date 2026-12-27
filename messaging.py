"""Shared 1:1 message delivery (database + Socket.IO + Web Push).

Used by Socket.IO handlers and the Bot API so both paths behave identically.
"""
import database as db
import presence
import push
import serializers

_socketio = None


def init_messaging(socketio):
    global _socketio
    _socketio = socketio


def emit_to(room, event, payload):
    if _socketio is not None:
        _socketio.emit(event, payload, to=room)


def deliver(sender_id, receiver_id, ciphertext, iv, msg_type="text", client_msg_id=None,
            plain_body=None):
    """Store a 1:1 message and push it to online clients / offline devices.

    ``plain_body`` is set only for bot messages (msg_type 'bot' / 'bot_in'),
    which are intentionally not end-to-end encrypted so bots can read/reply.
    For normal encrypted messages it must be None so ciphertext never leaks.
    """
    delivered = bool(presence.is_online(receiver_id))
    msg_id = db.execute(
        """INSERT INTO messages
             (sender_id, receiver_id, ciphertext, iv, msg_type, client_msg_id, delivered)
           VALUES (?, ?, ?, ?, ?, ?, ?)""",
        (sender_id, receiver_id, ciphertext, iv, msg_type, client_msg_id, delivered),
    )
    row = db.query("SELECT * FROM messages WHERE id = ?", (msg_id,), one=True)
    payload = serializers.message(row)

    try:
        emit_to(f"user:{receiver_id}", "message:new", payload)
        emit_to(f"user:{sender_id}", "message:sent", payload)
    except Exception:
        pass

    try:
        if not presence.is_foreground(receiver_id):
            sender = db.query("SELECT username FROM users WHERE id = ?", (sender_id,), one=True)
            body = (plain_body or "New encrypted message")[:160]
            push.send_to_user(
                receiver_id,
                {
                    "title": sender["username"] if sender else "New message",
                    "body": body,
                    "type": "message",
                    "senderId": str(sender_id),
                    "url": "/",
                },
            )
    except Exception:
        # Never fail message delivery because push/notify failed.
        pass
    return payload
