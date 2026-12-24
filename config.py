"""Application configuration.

Secrets are never hard-coded. If SECRET_KEY / JWT_SECRET are not provided via
the environment, a strong random value is generated once and persisted in
Postgres (when DATABASE_URL is set) or under ``instance/`` so that tokens and
push subscriptions survive server restarts/redeploys.
"""
import os
import secrets
import socket
from contextlib import closing
from pathlib import Path

try:
    from dotenv import load_dotenv
except ImportError:  # dotenv is optional in production
    def load_dotenv(*_args, **_kwargs):
        return False

BASE_DIR = Path(__file__).resolve().parent
INSTANCE_DIR = BASE_DIR / "instance"
INSTANCE_DIR.mkdir(parents=True, exist_ok=True)

load_dotenv(BASE_DIR / ".env")


def _env(key, default=None):
    value = os.environ.get(key)
    return value if value not in (None, "") else default


# SQLite (default, local/dev). Set DATABASE_URL to a Postgres connection string
# (e.g. Supabase/Neon) for persistent hosted deployments.
DB_PATH = _env("DB_PATH", str(INSTANCE_DIR / "securechat.db"))
DATABASE_URL = _env("DATABASE_URL", "")
IS_POSTGRES = DATABASE_URL.startswith(("postgres://", "postgresql://"))


def _pg_secret_conn():
    """Connect to Postgres with IPv4 + no prepared statements (Supabase pooler)."""
    import psycopg
    from psycopg.conninfo import conninfo_to_dict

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
    return psycopg.connect(**params, prepare_threshold=None)


def get_app_secret(key):
    """Read a persisted secret from Postgres (returns None if missing)."""
    if not IS_POSTGRES:
        return None
    with closing(_pg_secret_conn()) as conn:
        with conn:
            conn.execute(
                "CREATE TABLE IF NOT EXISTS app_secrets (key TEXT PRIMARY KEY, value TEXT NOT NULL)"
            )
            row = conn.execute("SELECT value FROM app_secrets WHERE key = %s", (key,)).fetchone()
            return row[0] if row else None


def set_app_secret(key, value):
    """Store a secret once in Postgres (INSERT ... ON CONFLICT DO NOTHING)."""
    if not IS_POSTGRES:
        return
    with closing(_pg_secret_conn()) as conn:
        with conn:
            conn.execute(
                "CREATE TABLE IF NOT EXISTS app_secrets (key TEXT PRIMARY KEY, value TEXT NOT NULL)"
            )
            conn.execute(
                "INSERT INTO app_secrets (key, value) VALUES (%s, %s) ON CONFLICT (key) DO NOTHING",
                (key, value),
            )


def _persisted_secret(filename):
    if IS_POSTGRES:
        value = get_app_secret(filename)
        if value:
            return value
        value = secrets.token_urlsafe(48)
        set_app_secret(filename, value)
        return get_app_secret(filename) or value

    path = INSTANCE_DIR / filename
    if path.exists():
        value = path.read_text(encoding="utf-8").strip()
        if value:
            return value
    value = secrets.token_urlsafe(48)
    path.write_text(value, encoding="utf-8")
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return value


SECRET_KEY = _env("SECRET_KEY") or _persisted_secret("secret_key.txt")
JWT_SECRET = _env("JWT_SECRET") or _persisted_secret("jwt_secret.txt")
JWT_EXP_SECONDS = int(_env("JWT_EXP_SECONDS", str(60 * 60 * 24 * 365)))

VAPID_FILE = INSTANCE_DIR / "vapid.json"
VAPID_SUBJECT = _env("VAPID_SUBJECT", "mailto:admin@example.com")

MAX_MESSAGE_LEN = int(_env("MAX_MESSAGE_LEN", "20000"))
MAX_BODY_BYTES = int(_env("MAX_BODY_BYTES", str(2 * 1024 * 1024)))

# Empty means same-origin only (recommended). "*" allows any origin.
CORS_ORIGINS = _env("CORS_ORIGINS", "")

# Optional: Cloudflare Realtime TURN (free 1,000 GB/month). Without these,
# calls use STUN only and may fail on strict mobile/office networks.
CF_TURN_KEY_ID = _env("CF_TURN_KEY_ID", "")
CF_TURN_API_TOKEN = _env("CF_TURN_API_TOKEN", "")
