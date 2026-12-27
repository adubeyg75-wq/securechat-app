"""Bot API: let external bots talk to app users with a simple REST token.

Two token types share this blueprint:
* A logged-in user's JWT (via @security.auth_required) creates/manages bots.
* A bot's `scbot_...` API key (via @bot_required) reads inbox and sends messages.

Bot conversations are intentionally server-readable (not end-to-end encrypted)
so bots can understand what users say and reply. Human-to-human chats remain E2E.
"""
import hashlib
import hmac
import secrets
import time
from functools import wraps

from flask import Blueprint, g, jsonify, request

import database as db
import messaging
import presence
import security

bp = Blueprint("bot_api", __name__, url_prefix="/api/bot")

MAX_TEXT_LEN = 20000
MAX_WAIT_SECONDS = 10


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def bot_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        header = request.headers.get("Authorization", "")
        token = header[7:] if header.startswith("Bearer ") else None
        if not token or not token.startswith("scbot_"):
            return jsonify(ok=False, error="Bot API token required (Authorization: Bearer scbot_...)"), 401
        row = db.query(
            """SELECT bt.id AS token_id, bt.owner_id, bt.name AS bot_name, bt.description,
                      u.id, u.username, u.is_bot
               FROM bot_tokens bt JOIN users u ON u.id = bt.user_id
               WHERE bt.token_hash = ?""",
            (_hash_token(token),),
            one=True,
        )
        if not row or not row["is_bot"]:
            return jsonify(ok=False, error="Invalid bot API token"), 401
        db.execute("UPDATE bot_tokens SET last_used_at = datetime('now') WHERE id = ?", (row["token_id"],))
        g.bot = row
        g.user = {"id": row["id"], "username": row["username"]}
        return fn(*args, **kwargs)

    return wrapper


def _bot_json(row):
    return {
        "id": row["id"],
        "username": row["username"],
        "name": row.get("name") or row["username"],
        "description": row.get("description") or "",
    }


# ── Owner: create / manage bots ──────────────────────────────────────────────
@bp.post("/create")
@security.auth_required
@security.rate_limit(20, 60)
def create_bot():
    body = request.get_json(silent=True) or {}
    name = str(body.get("name") or "").strip()
    description = str(body.get("description") or "").strip()[:300]
    if not security.valid_username(name):
        return jsonify(ok=False, error="Bot username must be 3-30 letters, numbers or underscore"), 400
    if db.query("SELECT 1 FROM users WHERE username = ?", (name,), one=True):
        return jsonify(ok=False, error="That username is already taken"), 409

    token = "scbot_" + secrets.token_urlsafe(32)
    user_id = db.execute(
        """INSERT INTO users (username, password_hash, public_key, is_bot)
           VALUES (?, ?, NULL, TRUE)""",
        (name, security.hash_password(secrets.token_urlsafe(32))),
    )
    db.execute(
        """INSERT INTO bot_tokens (owner_id, user_id, name, description, token_hash)
           VALUES (?, ?, ?, ?, ?)""",
        (g.user["id"], user_id, name, description, _hash_token(token)),
    )
    return jsonify(
        ok=True,
        bot={"id": user_id, "username": name, "name": name, "description": description},
        token=token,
    )


@bp.get("/mine")
@security.auth_required
def my_bots():
    rows = db.query(
        """SELECT u.id, u.username, bt.name, bt.description, bt.created_at, bt.last_used_at
           FROM bot_tokens bt JOIN users u ON u.id = bt.user_id
           WHERE bt.owner_id = ? ORDER BY u.username""",
        (g.user["id"],),
    )
    return jsonify(ok=True, bots=[_bot_json(r) for r in rows])


@bp.post("/<int:bot_id>/token")
@security.auth_required
def rotate_token(bot_id):
    row = db.query(
        "SELECT id, user_id FROM bot_tokens WHERE owner_id = ? AND user_id = ?",
        (g.user["id"], bot_id),
        one=True,
    )
    if not row:
        return jsonify(ok=False, error="Bot not found"), 404
    token = "scbot_" + secrets.token_urlsafe(32)
    db.execute("UPDATE bot_tokens SET token_hash = ? WHERE id = ?", (_hash_token(token), row["id"]))
    return jsonify(ok=True, token=token)


# ── Bot: directory / inbox / sending ─────────────────────────────────────────
@bp.get("/me")
@bot_required
def me():
    return jsonify(ok=True, bot=_bot_json(g.bot))


@bp.get("/users")
@bot_required
def list_users():
    rows = db.query(
        "SELECT id, username, last_seen FROM users WHERE is_bot = FALSE ORDER BY username"
    )
    online = presence.online_ids()
    return jsonify(
        ok=True,
        users=[
            {"id": r["id"], "username": r["username"], "online": r["id"] in online, "lastSeen": r["last_seen"]}
            for r in rows
        ],
    )


@bp.get("/conversations")
@bot_required
def conversations():
    rows = db.query(
        """SELECT u.id, u.username, MAX(m.id) AS last_message_id
           FROM messages m JOIN users u ON u.id = m.sender_id
           WHERE m.receiver_id = ? AND u.is_bot = FALSE
           GROUP BY u.id, u.username
           ORDER BY last_message_id DESC""",
        (g.bot["id"],),
    )
    return jsonify(ok=True, conversations=[
        {"userId": r["id"], "username": r["username"], "lastMessageId": r["last_message_id"]}
        for r in rows
    ])


@bp.get("/inbox")
@bot_required
def inbox():
    """Messages humans sent to this bot. Optional `wait` (seconds, max 10) long-polls."""
    after = request.args.get("after", default=0, type=int) or 0
    limit = max(1, min(request.args.get("limit", default=50, type=int) or 50, 200))
    wait = max(0, min(request.args.get("wait", default=0, type=int) or 0, MAX_WAIT_SECONDS))

    def fetch():
        return db.query(
            """SELECT m.*, u.username AS sender_username
               FROM messages m JOIN users u ON u.id = m.sender_id
               WHERE m.receiver_id = ? AND m.msg_type = 'bot_in' AND m.id > ?
               ORDER BY m.id ASC LIMIT ?""",
            (g.bot["id"], after, limit),
        )

    deadline = time.monotonic() + wait
    rows = fetch()
    while not rows and time.monotonic() < deadline:
        time.sleep(0.4)
        rows = fetch()

    return jsonify(
        ok=True,
        messages=[
            {
                "id": r["id"],
                "fromId": r["sender_id"],
                "from": r["sender_username"],
                "text": r["ciphertext"],
                "createdAt": r["created_at"],
            }
            for r in rows
        ],
    )


def _resolve_human(target):
    if target is None or target == "":
        return None
    if isinstance(target, int):
        return db.query("SELECT id, username FROM users WHERE id = ? AND is_bot = FALSE", (target,), one=True)
    s = str(target).strip().lstrip("@")
    if not s:
        return None
    if s.isdigit():
        return db.query("SELECT id, username FROM users WHERE id = ? AND is_bot = FALSE", (int(s),), one=True)
    return db.query("SELECT id, username FROM users WHERE username = ? AND is_bot = FALSE", (s,), one=True)


@bp.post("/send")
@bot_required
@security.rate_limit(120, 60)
def send():
    body = request.get_json(silent=True) or {}
    text = body.get("text") or body.get("message") or body.get("body")
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT_LEN:
        return jsonify(ok=False, error="text must be 1-20000 characters (use field 'text')"), 400

    # Accept common field names so integrations don't have to guess.
    raw_target = None
    for key in ("to", "userId", "username", "recipient", "peer", "recipientId",
                "toId", "targetId", "receiver_id", "recipient_id", "user_id"):
        val = body.get(key)
        if val is not None and val != "":
            raw_target = val
            break
    target = _resolve_human(raw_target)
    if not target:
        return jsonify(ok=False, error="Recipient not found (or is a bot). Use JSON: {\"to\":\"username_or_id\",\"text\":\"...\"}"), 404

    msg = messaging.deliver(
        g.bot["id"], target["id"], text, None,
        msg_type="bot", plain_body=text,
    )
    return jsonify(ok=True, message=msg, to={"id": target["id"], "username": target["username"]})


@bp.post("/broadcast")
@bot_required
@security.rate_limit(20, 60)
def broadcast():
    body = request.get_json(silent=True) or {}
    text = body.get("text")
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT_LEN:
        return jsonify(ok=False, error="text must be 1-20000 characters"), 400

    ids = body.get("userIds")
    names = body.get("usernames")
    if isinstance(ids, list) and ids:
        placeholders = ",".join("?" for _ in ids)
        rows = db.query(
            f"SELECT id FROM users WHERE is_bot = FALSE AND id IN ({placeholders})",
            tuple(ids),
        )
    elif isinstance(names, list) and names:
        placeholders = ",".join("?" for _ in names)
        rows = db.query(
            f"SELECT id FROM users WHERE is_bot = FALSE AND username IN ({placeholders})",
            tuple(str(n).lstrip("@") for n in names),
        )
    else:
        rows = db.query("SELECT id FROM users WHERE is_bot = FALSE")

    recipients = [r["id"] for r in rows][:500]
    for uid in recipients:
        messaging.deliver(g.bot["id"], uid, text, None, msg_type="bot", plain_body=text)
    return jsonify(ok=True, sent=len(recipients), recipients=recipients)
