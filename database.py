"""Data layer.

Default: SQLite file under instance/ (local dev). Set DATABASE_URL to a
Postgres connection string (Supabase/Neon/Render Postgres) for persistent
hosted deployments. The same query/execute interface is used in both modes.
"""
import re
import socket
import sqlite3
import threading

import config

_local = threading.local()

DATABASE_URL = (config.DATABASE_URL or "").strip()
IS_POSTGRES = DATABASE_URL.startswith(("postgres://", "postgresql://"))

if IS_POSTGRES:
    try:
        import psycopg
        from psycopg.conninfo import conninfo_to_dict
        from psycopg.rows import dict_row
    except ImportError as e:  # pragma: no cover
        raise RuntimeError(
            "DATABASE_URL is set but psycopg is not installed. "
            "Add psycopg[binary] to requirements.txt."
        ) from e


def _pg_conn_params():
    """Build psycopg conninfo, forcing IPv4 for hosts with AAAA records.

    Render's free tier has no outbound IPv6, while Supabase's direct host
    advertises an IPv6 address. Passing hostaddr (IPv4) while keeping host
    for TLS SNI fixes 'Network is unreachable' on Render.
    """
    params = conninfo_to_dict(DATABASE_URL)
    host = params.get("host")
    if host and not params.get("hostaddr") and not host.startswith("/"):
        try:
            infos = socket.getaddrinfo(host, int(params.get("port") or 5432), socket.AF_INET)
            if infos:
                params["hostaddr"] = infos[0][4][0]
        except OSError:
            pass
    if "sslmode" not in params and "supabase" in (host or ""):
        params["sslmode"] = "require"
    return params

SQLITE_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  public_key    TEXT,
  is_bot        INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS messages (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  receiver_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ciphertext    TEXT NOT NULL,
  iv            TEXT,
  msg_type      TEXT NOT NULL DEFAULT 'text',
  client_msg_id TEXT,
  delivered     INTEGER NOT NULL DEFAULT 0,
  read          INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS groups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id  INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role      TEXT NOT NULL DEFAULT 'member',
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS group_keys (
  group_id         INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  wrapped_key      TEXT NOT NULL,
  ephemeral_public TEXT NOT NULL,
  iv               TEXT NOT NULL,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS group_messages (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id      INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  sender_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ciphertext    TEXT NOT NULL,
  iv            TEXT,
  msg_type      TEXT NOT NULL DEFAULT 'text',
  client_msg_id TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   TEXT UNIQUE NOT NULL,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bot_tokens (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id       INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  description   TEXT,
  token_hash    TEXT UNIQUE NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at  TEXT
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(sender_id, receiver_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_receiver ON messages(receiver_id, delivered);
CREATE INDEX IF NOT EXISTS idx_group_members_user ON group_members(user_id);
CREATE INDEX IF NOT EXISTS idx_group_messages_group ON group_messages(group_id, id);
CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id);
"""

POSTGRES_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id            BIGSERIAL PRIMARY KEY,
  username      TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  public_key    TEXT,
  is_bot        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS messages (
  id            BIGSERIAL PRIMARY KEY,
  sender_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  receiver_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ciphertext    TEXT NOT NULL,
  iv            TEXT,
  msg_type      TEXT NOT NULL DEFAULT 'text',
  client_msg_id TEXT,
  delivered     BOOLEAN NOT NULL DEFAULT FALSE,
  read          BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS groups (
  id         BIGSERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  created_by BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id  BIGINT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role      TEXT NOT NULL DEFAULT 'member',
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS group_keys (
  group_id         BIGINT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id          BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  wrapped_key      TEXT NOT NULL,
  ephemeral_public TEXT NOT NULL,
  iv               TEXT NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS group_messages (
  id            BIGSERIAL PRIMARY KEY,
  group_id      BIGINT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  sender_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ciphertext    TEXT NOT NULL,
  iv            TEXT,
  msg_type      TEXT NOT NULL DEFAULT 'text',
  client_msg_id TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   TEXT UNIQUE NOT NULL,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bot_tokens (
  id            BIGSERIAL PRIMARY KEY,
  owner_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id       BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  description   TEXT,
  token_hash    TEXT UNIQUE NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at  TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(sender_id, receiver_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_receiver ON messages(receiver_id, delivered);
CREATE INDEX IF NOT EXISTS idx_group_members_user ON group_members(user_id);
CREATE INDEX IF NOT EXISTS idx_group_messages_group ON group_messages(group_id, id);
CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id);
"""


def _pg_sql(sql):
    """Convert sqlite-style SQL to psycopg (%s) placeholders and compatible literals."""
    sql = re.sub(r"datetime\s*\(\s*'now'\s*\)", "NOW()", sql, flags=re.IGNORECASE)
    if re.search(r"\bINSERT\s+OR\s+IGNORE\b", sql, re.IGNORECASE):
        sql = re.sub(r"\bINSERT\s+OR\s+IGNORE\b", "INSERT", sql, flags=re.IGNORECASE)
        if "ON CONFLICT" not in sql.upper():
            sql = sql.rstrip().rstrip(";") + " ON CONFLICT DO NOTHING"
    sql = re.sub(r"\bdelivered\s*=\s*1\b", "delivered = TRUE", sql)
    sql = re.sub(r"\bdelivered\s*=\s*0\b", "delivered = FALSE", sql)
    sql = re.sub(r"\bread\s*=\s*1\b", "read = TRUE", sql)
    sql = re.sub(r"\bread\s*=\s*0\b", "read = FALSE", sql)
    sql = re.sub(r"\?", "%s", sql)
    return sql


def get_conn():
    conn = getattr(_local, "conn", None)
    if conn is not None:
        return conn
    if IS_POSTGRES:
        # prepare_threshold=None disables prepared statements, which is required
        # for Supabase's transaction pooler (port 6543): a prepared statement on
        # one pooled backend causes "already exists"/"does not exist" on another.
        conn = psycopg.connect(
            **_pg_conn_params(),
            row_factory=dict_row,
            autocommit=False,
            prepare_threshold=None,
        )
    else:
        conn = sqlite3.connect(config.DB_PATH, timeout=30)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA busy_timeout = 30000")
    _local.conn = conn
    return conn


def _close_conn():
    conn = getattr(_local, "conn", None)
    if conn is not None:
        try:
            conn.close()
        except Exception:
            pass
        _local.conn = None


def query(sql, args=(), one=False):
    conn = get_conn()
    try:
        if IS_POSTGRES:
            cur = conn.execute(_pg_sql(sql), tuple(args))
            rows = cur.fetchall()
            conn.commit()
        else:
            cur = conn.execute(sql, args)
            rows = cur.fetchall()
        return (rows[0] if rows else None) if one else rows
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        if IS_POSTGRES:
            _close_conn()
        raise


def execute(sql, args=()):
    conn = get_conn()
    try:
        if IS_POSTGRES:
            pg = _pg_sql(sql)
            is_insert = pg.lstrip().upper().startswith("INSERT")
            if is_insert and "RETURNING" not in pg.upper():
                pg = pg.rstrip().rstrip(";") + " RETURNING id"
                cur = conn.execute(pg, tuple(args))
                row = cur.fetchone()
                conn.commit()
                if row is None:
                    return None
                return row["id"] if isinstance(row, dict) else row[0]
            cur = conn.execute(pg, tuple(args))
            conn.commit()
            return cur.rowcount
        else:
            cur = conn.execute(sql, args)
            conn.commit()
            return cur.lastrowid
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        if IS_POSTGRES:
            _close_conn()
        raise


def init_db():
    conn = get_conn()
    if IS_POSTGRES:
        for stmt in POSTGRES_SCHEMA.split(";"):
            stmt = stmt.strip()
            if stmt:
                conn.execute(stmt)
        # Existing databases need the is_bot column added idempotently.
        conn.execute("ALTER TABLE users ADD COLUMN IF NOT EXISTS is_bot BOOLEAN NOT NULL DEFAULT FALSE")
        conn.commit()
    else:
        conn.executescript(SQLITE_SCHEMA)
        cols = [r[1] for r in conn.execute("PRAGMA table_info(users)").fetchall()]
        if "is_bot" not in cols:
            conn.execute("ALTER TABLE users ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0")
        conn.commit()


def row_to_dict(row):
    if row is None:
        return None
    return dict(row)
