# SecureChat — Web App (Flask)

A private messenger with **end-to-end encryption**, **group chats**, **browser
push notifications** and WebRTC call signaling. Built to deploy on
[PythonAnywhere](https://www.pythonanywhere.com) (WSGI, no WebSockets required).

> This is the deployable web app. The original `../server` (Node) and
> `../android` folders are left untouched.

## Features

- **End-to-end encryption in the browser** — ECDH P-256 + HKDF + AES-256-GCM
  (Web Crypto API). The server only ever stores ciphertext and public keys.
- **Group chats** — a random AES-256 group key is wrapped (ECIES) per member;
  the server stores only wrapped blobs.
- **Browser push notifications** — VAPID + service worker (Chrome, Edge,
  Firefox). Ringed even when the tab is closed.
- **Realtime messaging + presence + typing**, with an **HTTP polling fallback**
  so it keeps working where WebSockets are blocked.
- **Voice/video call signaling** relay (WebRTC).
- Hardened auth: bcrypt-grade PBKDF2 hashing, JWT with expiry, rate limiting,
  strict input validation, security headers, same-origin by default.

## Quick start (local)

```powershell
cd SecureChat/web
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python app.py
```

Open http://localhost:5000. (Push notifications also work on `localhost`.)

### Testing over your LAN

Browsers only expose the **Web Crypto API** (used for end-to-end encryption,
service workers and push) in a *secure context*: `https://` or `localhost`.
A plain `http://192.168.x.x:5000` origin is insecure, so encryption is disabled
and you'll see a "Secure context required" notice.

To test from another device on your Wi-Fi, run the HTTPS launcher:

```powershell
.\start-https.bat      # or: set USE_HTTPS=1; python app.py
```

It serves a self-signed certificate; open `https://<your-lan-ip>:5000` and when
the browser warns, choose **Advanced → Proceed**. (Windows Firewall may prompt —
allow Python.) Alternatively, on a single machine just use `http://localhost:5000`,
or add the LAN origin to `chrome://flags/#unsafely-treat-insecure-origin-as-secure`.

The SQLite database, VAPID keys and secret keys are created automatically
under `web/instance/` on first run.

## Configuration

Copy `.env.example` to `.env` to override defaults. Everything is optional:

| Variable | Purpose |
|----------|---------|
| `SECRET_KEY` / `JWT_SECRET` | Auto-generated & persisted if unset |
| `JWT_EXP_SECONDS` | Token lifetime (default 7 days) |
| `DB_PATH` | SQLite location (default `instance/securechat.db`) |
| `VAPID_SUBJECT` | `mailto:` address for Web Push |
| `CORS_ORIGINS` | Leave blank for same-origin only |

## Deploying on PythonAnywhere

PythonAnywhere runs Python apps over **WSGI** and does **not** support inbound
WebSockets. This app uses `async_mode="threading"`, which speaks Socket.IO over
**HTTP long-polling**, plus a client-side **polling fallback** — so everything
works.

1. **Upload the code.** In a Bash console:
   ```bash
   git clone <your-repo> ~/SecureChat      # or upload via the Files tab
   ```

2. **Create a virtualenv and install deps:**
   ```bash
   cd ~/SecureChat/web
   mkvirtualenv securechat --python=/usr/bin/python3.10
   pip install -r requirements.txt
   ```

3. **Add a web app:** Web tab → *Add a new web app* → **Manual configuration**
   → pick the same Python version.

4. **Set the virtualenv path** (Web tab) to:
   `/home/<you>/.virtualenvs/securechat`

5. **Edit the WSGI configuration file** (Web tab) to:
   ```python
   import sys
   path = "/home/<you>/SecureChat/web"
   if path not in sys.path:
       sys.path.insert(0, path)
   from wsgi import application
   ```

6. **Create `~/SecureChat/web/.env`** (optional) if you want to set
   `VAPID_SUBJECT` or a fixed `SECRET_KEY`.

7. **(Optional) Static files:** map URL `/static/` to
   `/home/<you>/SecureChat/web/static`. Flask can also serve it directly.

8. **Reload the web app.** Then in the Web tab enable **Force HTTPS** —
   required for service workers and push notifications.

That's it. `instance/securechat.db` persists on your PythonAnywhere disk.

### Notes & caveats

- A **`mailto:`** `VAPID_SUBJECT` is required for push; set it in `.env`.
- Push works in Chrome/Edge/Firefox on desktop and Android. iOS Safari only
  supports web push when the site is added to the Home Screen (iOS 16.4+).
- If realtime updates feel slow, it is the long-polling fallback — messages
  still arrive (bounded by the 7s poll interval when offline sockets).

## Project layout

```
web/
  app.py                # Flask app factory + SocketIO + security headers
  wsgi.py               # PythonAnywhere / WSGI entry point
  config.py             # env + auto-generated secrets
  database.py           # SQLite schema + thread-safe access
  security.py           # hashing, JWT, auth guard, rate limiting, validation
  push.py               # VAPID keys + Web Push sending
  presence.py           # online-user tracking
  serializers.py        # row -> JSON
  blueprints/           # auth, users, messages, groups, push_api
  sockets.py            # realtime handlers (messages, groups, typing, calls)
  static/
    index.html, css/, js/ (crypto.js, api.js, push.js, app.js), sw.js,
    manifest.webmanifest, icons/
  tools/make_icons.py   # regenerates the PNG icons (requires Pillow)
```

## Security model

- Private keys are generated in the browser and stored in IndexedDB; they are
  never sent to the server.
- **Keys are per browser origin.** `localhost`, a LAN IP and an HTTPS host each
  have their own vault, and a browser can only decrypt with the key it holds.
  For LAN testing keep to a single address; if you switch origins (or your LAN
  IP changes), a new key is generated and older messages show
  `🔒 Can't decrypt`. In production use the one stable HTTPS origin.
- The server stores only ciphertext, IVs and **public** keys / wrapped group
  keys.
- Not implemented (by design, for simplicity): forward secrecy / Double Ratchet
  and deniability. Static ECDH means a compromised long-term key can decrypt
  past messages. This is a strong, usable E2E layer, not a Signal-grade one.

## Voice & video calls (added)

- 1:1 voice and video calls: use the phone and camera buttons in a chat header. Media goes peer-to-peer and is encrypted by WebRTC (DTLS-SRTP). The server only relays signaling.
- Features: ringtone, 45s ring timeout, busy auto-reject, mute, camera toggle, call timer, and a push notification when the callee is offline.
- **STUN** (free) works out of the box. On strict networks (some mobile data or office Wi-Fi), calls need **TURN**:
  1. Create a free Cloudflare account, then go to Realtime, then TURN, and create a TURN key (1,000 GB/month free; set a billing alert).
  2. Add `CF_TURN_KEY_ID` and `CF_TURN_API_TOKEN` to `.env` (never commit them).
  3. Note: PythonAnywhere **free** accounts block most outbound internet, so the TURN key request may fail there and the app falls back to STUN only. A paid PA account, Render, or an Oracle Always Free VM avoids this.

## Android app (APK)

1. Deploy this version, then open https://www.pwabuilder.com and enter your site URL.
2. Choose Package for stores, then Android, then download. You get a signed APK and AAB, plus `assetlinks.json` and a signing key. **Back up the signing key.** You need it for every update.
3. Replace `static/.well-known/assetlinks.json` with the downloaded one and redeploy. This removes the browser bar in the app.
4. Before sharing the APK, upload it to https://www.virustotal.com to scan it.
