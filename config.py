"""Application configuration.

Secrets are never hard-coded. If SECRET_KEY / JWT_SECRET are not provided via
the environment, a strong random value is generated once and persisted under
``instance/`` so that tokens survive server restarts.
"""
import os
import secrets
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


def _persisted_secret(filename):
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
JWT_EXP_SECONDS = int(_env("JWT_EXP_SECONDS", str(60 * 60 * 24 * 7)))

# SQLite (default, local/dev). Set DATABASE_URL to a Postgres connection string
# (e.g. Supabase/Neon) for persistent hosted deployments.
DB_PATH = _env("DB_PATH", str(INSTANCE_DIR / "securechat.db"))
DATABASE_URL = _env("DATABASE_URL", "")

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
