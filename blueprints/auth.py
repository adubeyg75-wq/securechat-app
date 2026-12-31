"""Authentication routes: register, login, me."""
from flask import Blueprint, current_app, g, jsonify, request

import database as db
import security

bp = Blueprint("auth", __name__, url_prefix="/api/auth")


def _user_public(row):
    return {
        "id": row["id"],
        "username": row["username"],
        "publicKey": row["public_key"],
        "createdAt": row["created_at"],
    }


@bp.post("/register")
@security.rate_limit(10, 300)
def register():
    body = request.get_json(silent=True) or {}
    username = (body.get("username") or "").strip()
    password = body.get("password") or ""
    public_key = body.get("publicKey") or None

    if not security.valid_username(username):
        return jsonify(ok=False, error="Username must be 3-30 chars (letters, numbers, underscore)"), 400
    if not security.valid_password(password):
        return jsonify(ok=False, error=f"Password must be at least {security.MIN_PASSWORD_LEN} characters"), 400
    if public_key and not (40 <= len(public_key) <= 200):
        return jsonify(ok=False, error="Invalid public key"), 400

    if db.query("SELECT 1 FROM users WHERE username = ?", (username,), one=True):
        return jsonify(ok=False, error="Username already taken"), 409

    user_id = db.execute(
        "INSERT INTO users (username, password_hash, public_key) VALUES (?, ?, ?)",
        (username, security.hash_password(password), public_key),
    )
    user = db.query("SELECT id, username, public_key, created_at FROM users WHERE id = ?", (user_id,), one=True)
    return jsonify(ok=True, token=security.create_token(user_id), user=_user_public(user))


@bp.post("/login")
@security.rate_limit(15, 300)
def login():
    body = request.get_json(silent=True) or {}
    username = (body.get("username") or "").strip()
    password = body.get("password") or ""

    user = db.query("SELECT * FROM users WHERE username = ?", (username,), one=True)
    if not user or not security.verify_password(password, user["password_hash"]):
        return jsonify(ok=False, error="Invalid credentials"), 401

    return jsonify(ok=True, token=security.create_token(user["id"]), user=_user_public(user))


@bp.get("/me")
@security.auth_required
def me():
    return jsonify(ok=True, user=_user_public(g.user))


@bp.post("/keys")
@security.auth_required
def set_keys():
    """Publish (or rotate) this user's E2E public key."""
    body = request.get_json(silent=True) or {}
    public_key = body.get("publicKey") or ""
    if not (40 <= len(public_key) <= 200):
        return jsonify(ok=False, error="Invalid public key"), 400
    prev = db.query("SELECT public_key FROM users WHERE id = ?", (g.user["id"],), one=True)
    db.execute("UPDATE users SET public_key = ? WHERE id = ?", (public_key, g.user["id"]))
    if (prev["public_key"] if prev else None) != public_key:
        sio = current_app.extensions.get("socketio")
        if sio is not None:
            sio.emit("keys:update", {"userId": g.user["id"], "publicKey": public_key}, to=None)
    return jsonify(ok=True)
