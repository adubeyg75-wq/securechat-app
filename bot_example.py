"""Example SecureChat bot: echoes whatever users say.

Usage:
    python bot_example.py scbot_your_token_here

No third-party packages needed (uses Python's standard library).
"""
import json
import sys
import time
import urllib.error
import urllib.request

API = "https://securechat-app-ylad.onrender.com"
TOKEN = sys.argv[1] if len(sys.argv) > 1 else None


def api(path, method="GET", body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        API + path,
        data=data,
        method=method,
        headers={
            "Authorization": "Bearer " + TOKEN,
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode())
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"{method} {path} failed ({exc.code}): {exc.read().decode()[:300]}")


def main():
    if not TOKEN or not TOKEN.startswith("scbot_"):
        print("Usage: python bot_example.py scbot_your_token_here")
        sys.exit(1)

    me = api("/api/bot/me")
    print("Bot:", me["bot"]["username"], "| base:", API, flush=True)
    after = 0

    # Optional startup greeting to everyone (comment out if unwanted):
    # users = api("/api/bot/users")["users"]
    # for u in users:
    #     api("/api/bot/send", "POST", {"to": u["username"], "text": "Hi! I am a bot. Message me!"})

    while True:
        try:
            inbox = api(f"/api/bot/inbox?after={after}&wait=10")
            for msg in inbox["messages"]:
                after = max(after, msg["id"])
                text = msg["text"].strip()
                print(f"[{msg['from']}] {text}", flush=True)
                reply = f"You said: {text}"
                res = api("/api/bot/send", "POST", {"to": msg["fromId"], "text": reply})
                print(f"  -> sent to {res['to']['username']}", flush=True)
        except Exception as exc:
            print("Error:", exc, flush=True)
            time.sleep(3)


if __name__ == "__main__":
    main()
