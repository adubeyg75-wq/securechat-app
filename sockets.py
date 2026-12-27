"""Socket.IO event handlers (real-time messaging, groups, typing, calls)."""
from flask import request
from flask_socketio import emit, join_room

import database as db
import messaging
import presence
import push
import serializers
import security

MAX_MESSAGE_LEN = 20000


def register_sockets(socketio):

    @socketio.on("connect")
    def on_connect(auth=None):
        token = None
        if isinstance(auth, dict):
            token = auth.get("token")
        token = token or request.args.get("token")
        user = security.user_from_token(token) if token else None
        if not user:
            return False  # reject connection

        request.environ["sc_user"] = {"id": user["id"], "username": user["username"]}
        presence.add(user["id"])
        join_room(f"user:{user['id']}")

        for row in db.query("SELECT group_id FROM group_members WHERE user_id = ?", (user["id"],)):
            join_room(f"group:{row['group_id']}")

        emit("presence:update", {"userId": user["id"], "online": True}, broadcast=True)
        return True

    def _me():
        return request.environ.get("sc_user") or {}

    def _group_member_ids(group_id):
        rows = db.query("SELECT user_id FROM group_members WHERE group_id = ?", (group_id,))
        return [r["user_id"] for r in rows]

    @socketio.on("disconnect")
    def on_disconnect():
        me = _me()
        uid = me.get("id")
        if uid is None:
            return
        presence.remove(uid)
        presence.clear_foreground(request.sid)
        if not presence.is_online(uid):
            emit("presence:update", {"userId": uid, "online": False}, broadcast=True)

    @socketio.on("presence:foreground")
    def on_presence_foreground(data):
        me = _me()
        uid = me.get("id")
        if uid is not None:
            presence.set_foreground(uid, bool((data or {}).get("active", True)), request.sid)

    # ── 1:1 messaging ────────────────────────────────────────────────────────
    @socketio.on("message:send")
    def on_message_send(data):
        me = _me()
        data = data or {}
        try:
            peer = int(data.get("peer"))
        except (TypeError, ValueError):
            return {"ok": False, "error": "peer must be a user id"}
        ciphertext = data.get("ciphertext")
        iv = data.get("iv")

        if peer == me.get("id"):
            return {"ok": False, "error": "Cannot chat with yourself"}
        if not db.query("SELECT 1 FROM users WHERE id = ?", (peer,), one=True):
            return {"ok": False, "error": "Recipient not found"}
        if not ciphertext or len(ciphertext) > MAX_MESSAGE_LEN:
            return {"ok": False, "error": "Invalid or missing ciphertext"}

        delivered = bool(presence.is_online(peer))
        msg_id = db.execute(
            """INSERT INTO messages
                 (sender_id, receiver_id, ciphertext, iv, msg_type, client_msg_id, delivered)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (me["id"], peer, ciphertext, iv, data.get("msgType") or "text",
             data.get("clientMsgId"), delivered),
        )
        row = db.query("SELECT * FROM messages WHERE id = ?", (msg_id,), one=True)
        payload = serializers.message(row)

        emit("message:new", payload, to=f"user:{peer}")
        emit("message:sent", payload, to=f"user:{me['id']}")  # sync other tabs; sender dedupes

        if not presence.is_foreground(peer):
            push.send_to_user(
                peer,
                {
                    "title": me.get("username", "New message"),
                    "body": "New encrypted message",
                    "type": "message",
                    "senderId": str(me["id"]),
                    "url": "/",
                },
            )
        return {"ok": True, "message": payload}

    @socketio.on("bot:send")
    def on_bot_send(data):
        """Human -> bot plaintext message (bots need to read what users say)."""
        me = _me()
        data = data or {}
        try:
            peer = int(data.get("peer"))
        except (TypeError, ValueError):
            return {"ok": False, "error": "peer must be a user id"}
        text = data.get("text")
        if not isinstance(text, str) or not text.strip() or len(text) > MAX_MESSAGE_LEN:
            return {"ok": False, "error": "Invalid or missing text"}
        target = db.query(
            "SELECT id, username FROM users WHERE id = ? AND is_bot = TRUE", (peer,), one=True
        )
        if not target:
            return {"ok": False, "error": "Bot not found"}
        msg = messaging.deliver(
            me["id"], target["id"], text, None,
            msg_type="bot_in", client_msg_id=data.get("clientMsgId"), plain_body=text,
        )
        return {"ok": True, "message": msg}

    @socketio.on("message:read")
    def on_message_read(data):
        me = _me()
        data = data or {}
        try:
            peer = int(data.get("peer"))
        except (TypeError, ValueError):
            return {"ok": False, "error": "peer must be a user id"}
        db.execute(
            "UPDATE messages SET read = 1 WHERE sender_id = ? AND receiver_id = ? AND read = 0",
            (peer, me["id"]),
        )
        emit("message:read", {"by": me["id"], "peer": peer}, to=f"user:{peer}")
        return {"ok": True}

    @socketio.on("message:delivered")
    def on_message_delivered(data):
        me = _me()
        data = data or {}
        ids = data.get("messageIds") or []
        if not isinstance(ids, list):
            ids = [ids]
        ids = [i for i in ids if isinstance(i, int)]
        if ids:
            q = f"UPDATE messages SET delivered = 1 WHERE id IN ({','.join('?' * len(ids))}) AND receiver_id = ?"
            db.execute(q, (*ids, me["id"]))
        peer = data.get("peer")
        if peer:
            emit("message:delivered", {"messageIds": ids, "by": me["id"]}, to=f"user:{int(peer)}")
        return {"ok": True}

    @socketio.on("typing")
    def on_typing(data):
        me = _me()
        data = data or {}
        peer = data.get("peer")
        if peer:
            emit(
                "typing",
                {"userId": me["id"], "isTyping": bool(data.get("isTyping")), "groupId": None},
                to=f"user:{int(peer)}",
            )

    # ── Groups ───────────────────────────────────────────────────────────────
    @socketio.on("group:send")
    def on_group_send(data):
        me = _me()
        data = data or {}
        try:
            group_id = int(data.get("groupId"))
        except (TypeError, ValueError):
            return {"ok": False, "error": "groupId is required"}
        member_ids = _group_member_ids(group_id)
        if me["id"] not in member_ids:
            return {"ok": False, "error": "Not a member of this group"}
        ciphertext = data.get("ciphertext")
        if not ciphertext or len(ciphertext) > MAX_MESSAGE_LEN:
            return {"ok": False, "error": "Invalid or missing ciphertext"}

        msg_id = db.execute(
            """INSERT INTO group_messages
                 (group_id, sender_id, ciphertext, iv, msg_type, client_msg_id)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (group_id, me["id"], ciphertext, data.get("iv"),
             data.get("msgType") or "text", data.get("clientMsgId")),
        )
        row = db.query("SELECT * FROM group_messages WHERE id = ?", (msg_id,), one=True)
        payload = serializers.group_message(row)

        emit("group:message", payload, to=f"group:{group_id}")

        for uid in member_ids:
            if uid == me["id"] or presence.is_foreground(uid):
                continue
            push.send_to_user(
                uid,
                {
                    "title": "New group message",
                    "body": "You have a new encrypted group message",
                    "type": "group",
                    "groupId": str(group_id),
                    "url": "/",
                },
            )
        return {"ok": True, "message": payload}

    @socketio.on("group:typing")
    def on_group_typing(data):
        me = _me()
        data = data or {}
        try:
            group_id = int(data.get("groupId"))
        except (TypeError, ValueError):
            return
        if me["id"] not in _group_member_ids(group_id):
            return
        emit(
            "typing",
            {"userId": me["id"], "isTyping": bool(data.get("isTyping")), "groupId": group_id},
            to=f"group:{group_id}",
            include_self=False,
        )

    @socketio.on("group:join")
    def on_group_join(data):
        me = _me()
        data = data or {}
        try:
            group_id = int(data.get("groupId"))
        except (TypeError, ValueError):
            return {"ok": False, "error": "groupId required"}
        if me["id"] in _group_member_ids(group_id):
            join_room(f"group:{group_id}")
            return {"ok": True}
        return {"ok": False, "error": "Not a member"}

    # ── WebRTC call signaling (relay) ────────────────────────────────────────
    @socketio.on("call:offer")
    def on_call_offer(data):
        me = _me()
        data = data or {}
        try:
            peer = int(data.get("peer"))
        except (TypeError, ValueError):
            return
        emit(
            "call:incoming",
            {"callerId": me["id"], "callerUsername": me.get("username"),
             "sdp": data.get("sdp"), "callType": data.get("callType") or "voice"},
            to=f"user:{peer}",
        )
        if not presence.is_foreground(peer):
            push.send_to_user(
                peer,
                {"title": "Incoming call",
                 "body": f"{me.get('username', 'Someone')} is calling you",
                 "type": "call", "callerId": str(me["id"]), "url": "/"},
            )

    @socketio.on("call:answer")
    def on_call_answer(data):
        me = _me()
        data = data or {}
        try:
            peer = int(data.get("peer"))
        except (TypeError, ValueError):
            return
        emit("call:accepted", {"calleeId": me["id"], "sdp": data.get("sdp")}, to=f"user:{peer}")

    @socketio.on("call:ice")
    def on_call_ice(data):
        me = _me()
        data = data or {}
        try:
            peer = int(data.get("peer"))
        except (TypeError, ValueError):
            return
        emit("call:ice", {"userId": me["id"], "candidate": data.get("candidate")}, to=f"user:{peer}")

    @socketio.on("call:end")
    def on_call_end(data):
        me = _me()
        data = data or {}
        try:
            peer = int(data.get("peer"))
        except (TypeError, ValueError):
            return
        emit("call:ended", {"userId": me["id"], "reason": data.get("reason") or "ended"}, to=f"user:{peer}")

    @socketio.on("call:reject")
    def on_call_reject(data):
        me = _me()
        data = data or {}
        try:
            peer = int(data.get("peer"))
        except (TypeError, ValueError):
            return
        emit("call:rejected", {"userId": me["id"]}, to=f"user:{peer}")
