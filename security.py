"""Security helpers: password hashing, JWTs, auth guard, rate limiting, validation."""
import re
import time
import threading
from collections import defaultdict, deque
from functools import wraps

import jwt
from flask import g, jsonify, request
from werkzeug.security import check_password_hash, generate_password_hash

import config
import database as db

USERNAME_RE = re.compile(r"^[A-Za-z0-9_]{3,30}$")
MIN_PASSWORD_LEN = 8


# ── Passwords ────────────────────────────────────────────────────────────────
def hash_password(password: str) -> str:
    return generate_password_hash(password, method="pbkdf2:sha256:600000")


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return check_password_hash(password_hash, password)
    except (ValueError, TypeError):
        return False


# ── Tokens ───────────────────────────────────────────────────────────────────
def create_token(user_id: int) -> str:
    now = int(time.time())
    payload = {"uid": user_id, "iat": now, "exp": now + config.JWT_EXP_SECONDS}
    return jwt.encode(payload, config.JWT_SECRET, algorithm="HS256")


def decode_token(token: str):
    try:
        return jwt.decode(token, config.JWT_SECRET, algorithms=["HS256"])
    except jwt.PyJWTError:
        return None


def user_from_token(token: str):
    payload = decode_token(token)
    if not payload or not payload.get("uid"):
        return None
    return db.query(
        "SELECT id, username, public_key, created_at, last_seen FROM users WHERE id = ?",
        (payload["uid"],),
        one=True,
    )


def auth_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        header = request.headers.get("Authorization", "")
        token = header[7:] if header.startswith("Bearer ") else None
        if not token:
            return jsonify(ok=False, error="Missing auth token"), 401
        user = user_from_token(token)
        if not user:
            return jsonify(ok=False, error="Invalid or expired token"), 401
        g.user = user
        db.execute("UPDATE users SET last_seen = datetime('now') WHERE id = ?", (user["id"],))
        return fn(*args, **kwargs)

    return wrapper


# ── Rate limiting (per-IP, in-memory sliding window) ─────────────────────────
_hits = defaultdict(deque)
_lock = threading.Lock()


def rate_limit(max_calls: int, window_seconds: int):
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            ip = (request.headers.get("X-Forwarded-For", request.remote_addr) or "?").split(",")[0].strip()
            key = f"{fn.__name__}:{ip}"
            now = time.time()
            with _lock:
                bucket = _hits[key]
                while bucket and now - bucket[0] > window_seconds:
                    bucket.popleft()
                if len(bucket) >= max_calls:
                    return jsonify(ok=False, error="Too many attempts. Please slow down."), 429
                bucket.append(now)
            return fn(*args, **kwargs)

        return wrapper

    return decorator


# ── Validation helpers ───────────────────────────────────────────────────────
def valid_username(username: str) -> bool:
    return bool(username and USERNAME_RE.match(username))


def valid_password(password: str) -> bool:
    return bool(password and len(password) >= MIN_PASSWORD_LEN)
