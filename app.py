"""SecureChat web application (Flask + Flask-SocketIO)."""
import os

from flask import Flask, jsonify, request, send_from_directory
from flask_socketio import SocketIO

import config
import database as db
import messaging
import push
import sockets
from blueprints import auth, bot_api, calls, groups, messages, push_api, users

_cors = [o.strip() for o in config.CORS_ORIGINS.split(",") if o.strip()] or None

socketio = SocketIO(
    cors_allowed_origins=_cors,
    async_mode="threading",
    max_http_buffer_size=config.MAX_BODY_BYTES,
    ping_timeout=30,
    ping_interval=25,
)


def create_app():
    app = Flask(__name__, static_folder="static", static_url_path="/static")
    app.config["SECRET_KEY"] = config.SECRET_KEY
    app.config["MAX_CONTENT_LENGTH"] = config.MAX_BODY_BYTES
    app.config["JSON_SORT_KEYS"] = False

    db.init_db()
    push.ensure_vapid_keys()

    app.register_blueprint(auth.bp)
    app.register_blueprint(users.bp)
    app.register_blueprint(messages.bp)
    app.register_blueprint(groups.bp)
    app.register_blueprint(push_api.bp)
    app.register_blueprint(bot_api.bp)
    app.register_blueprint(calls.bp)

    @app.get("/")
    def index():
        resp = send_from_directory(app.static_folder, "index.html")
        resp.headers["Cache-Control"] = "no-cache"
        return resp

    @app.get("/sw.js")
    def service_worker():
        resp = send_from_directory(app.static_folder, "sw.js")
        resp.headers["Service-Worker-Allowed"] = "/"
        resp.headers["Cache-Control"] = "no-cache"
        return resp

    @app.get("/manifest.webmanifest")
    def manifest():
        resp = send_from_directory(app.static_folder, "manifest.webmanifest", mimetype="application/manifest+json")
        resp.headers["Cache-Control"] = "no-cache"
        return resp

    @app.get("/.well-known/assetlinks.json")
    def assetlinks():
        # Put the assetlinks.json from PWABuilder's download in static/.well-known/
        # so the Android app opens full-screen with no browser URL bar.
        resp = send_from_directory(os.path.join(app.static_folder, ".well-known"), "assetlinks.json",
                                   mimetype="application/json")
        resp.headers["Cache-Control"] = "no-store"
        return resp

    @app.get("/health")
    def health():
        return jsonify(ok=True, status="ready", push=push.push_enabled())

    @app.after_request
    def security_headers(resp):
        # Prevent stale JS/CSS from sticking after deploys (TWA/Chrome caches hard).
        p = request.path
        if p == "/" or p.endswith(".js") or p.endswith(".css") or p.endswith(".webmanifest") or p.endswith(".html"):
            resp.headers.setdefault("Cache-Control", "no-cache")
        resp.headers.setdefault("X-Content-Type-Options", "nosniff")
        resp.headers.setdefault("X-Frame-Options", "DENY")
        resp.headers.setdefault("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()")
        resp.headers.setdefault("Referrer-Policy", "no-referrer")
        resp.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; connect-src 'self' ws: wss:; "
            "media-src 'self' blob:; font-src 'self' data:; base-uri 'self'; form-action 'self'",
        )
        return resp

    @app.errorhandler(413)
    def too_large(_e):
        return jsonify(ok=False, error="Payload too large"), 413

    socketio.init_app(app)
    messaging.init_messaging(socketio)
    sockets.register_sockets(socketio)
    return app


app = create_app()

if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5000"))
    use_https = os.environ.get("USE_HTTPS", "").lower() in ("1", "true", "yes")
    scheme = "https" if use_https else "http"
    print(f"[SecureChat] starting on {scheme}://localhost:{port}  (push enabled: {push.push_enabled()})")
    if not use_https:
        print("[SecureChat] Note: Web Crypto + notifications need HTTPS or localhost.")
        print("[SecureChat] For LAN testing run start-https.bat (self-signed cert).")
    kwargs = {"host": "0.0.0.0", "port": port, "allow_unsafe_werkzeug": True}
    if use_https:
        kwargs["ssl_context"] = "adhoc"
    socketio.run(app, **kwargs)
