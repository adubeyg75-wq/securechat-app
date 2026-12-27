# SecureChat Bot API

Bots are normal-looking accounts marked `BOT` in the app. They can read messages
sent to them and send messages to any user (including push notifications).
Human-to-human chats stay end-to-end encrypted; bot chats are intentionally
server-readable so scripts can understand and reply to users.

Base URL: `https://securechat-app-ylad.onrender.com`

## 1. Create a bot and get its token

In the app, tap the **🤖 Bot API** icon in the top bar → enter a bot username
(3–30 letters/numbers/underscore) → **Create bot** → **Copy token**.

The token (`scbot_...`) is shown **only once**. If you lose it, tap **New token**
next to your bot in the same dialog (old token stops working immediately).

You can also create a bot with curl using your own login JWT:

```bash
curl -X POST https://securechat-app-ylad.onrender.com/api/bot/create \
  -H "Authorization: Bearer YOUR_LOGIN_JWT" \
  -H "Content-Type: application/json" \
  -d '{"name":"my_bot","description":"Echo / helper bot"}'
```

Response: `{"ok": true, "bot": {...}, "token": "scbot_..."}`

## 2. Bot endpoints (header: `Authorization: Bearer scbot_...`)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/bot/me` | Bot info |
| GET | `/api/bot/users` | List human users (`id`, `username`, `online`, `lastSeen`) |
| GET | `/api/bot/conversations` | Users who have messaged the bot |
| GET | `/api/bot/inbox?after=0&limit=50&wait=10` | Plaintext messages sent to the bot; `wait` long-polls up to 10s |
| POST | `/api/bot/send` | Send a message: `{"to":"username_or_id","text":"Hello!"}` |
| POST | `/api/bot/broadcast` | Send to all users, or `{"text":"...","usernames":["alice"]}` / `"userIds":[1,2]` |

`POST /api/bot/send` response: `{"ok":true,"message":{...},"to":{...}}`.
The user sees the bot in their contact list, gets the normal in-app message,
and receives a push notification if the app is in the background.

Rate limits: 120 sends/minute per IP, 20 broadcasts/minute per IP.

## 3. Quick examples

### curl
```bash
TOKEN="scbot_your_token_here"
API="https://securechat-app-ylad.onrender.com"

# Send to a user
curl -X POST "$API/api/bot/send" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"to":"testuser1","text":"Hello from my bot!"}'

# Wait for incoming messages (long-poll)
curl "$API/api/bot/inbox?after=0&wait=10" -H "Authorization: Bearer $TOKEN"
```

### Python
See `bot_example.py` in this folder — a complete echo bot with only `requests`
(or Python's built-in `urllib`) required:

```bash
python bot_example.py scbot_your_token_here
```

### Any other language
Just call the JSON endpoints with the `Authorization: Bearer scbot_...` header.
Track the last processed `id` from `/api/bot/inbox` and pass it as `after=...`
on the next call so each message is handled once.

## 4. Notes
- Bots cannot message other bots (prevents loops).
- Users see a `BOT` badge and "bot · not end-to-end encrypted" in bot chats.
- If your bot restarts, simply resume polling from the last `after` id.
