import { Api } from "./api.js";
import * as E2E from "./crypto.js";
import { initCalls, bindCallSocket, startCall } from "./calls.js";
import { enablePush, pushSupported, registerServiceWorker, syncExistingPush } from "./push.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  user: null,
  identity: null,
  users: [],
  groups: [],
  active: null, // { type: "user"|"group", id }
  messages: {}, // "u:<id>" | "g:<id>" -> [message]
  convKeys: {}, // peerId -> CryptoKey
  groupKeys: {}, // groupId -> CryptoKey
  groupKeysRaw: {}, // groupId -> Uint8Array
  unread: {},
  hasMore: {},
  loadingOlder: false,
  online: new Set(),
  socket: null,
  typingUntil: {},
  authMode: "login",
};

const storeKey = (type, id) => (type === "group" ? "g:" + id : "u:" + id);

// Polling fallback (used when WebSockets are unavailable, e.g. on PythonAnywhere).
const bootAt = Date.now();
const syncCursor = { msg: 0, group: 0 };
let pollTimer = null;
let typingTimer = null;
let lastTypingSent = { at: 0, key: null };
let catchingUp = false;

// ── Utilities ────────────────────────────────────────────────────────────────
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}
function initials(name) {
  const parts = String(name || "?").trim().split(/[\s_]+/).filter(Boolean);
  return ((parts[0]?.[0] || "?") + (parts[1]?.[0] || "")).toUpperCase();
}
function hue(name) {
  let h = 0;
  for (const ch of String(name || "?")) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}
function avatarStyle(name) {
  const h = hue(name);
  return `background: linear-gradient(135deg, hsl(${h} 70% 52%), hsl(${(h + 45) % 360} 70% 44%))`;
}
function avatarEl(name, cls = "avatar") {
  const el = document.createElement("div");
  el.className = cls;
  el.textContent = initials(name);
  el.setAttribute("style", avatarStyle(name));
  return el;
}
function parseTime(str) {
  if (!str) return new Date();
  if (str.includes("T")) return new Date(str);
  return new Date(str.replace(" ", "T") + "Z");
}
function fmtTime(str) {
  return parseTime(str).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
function fmtDay(str) {
  const d = parseTime(str);
  const today = new Date();
  const yest = new Date();
  yest.setDate(today.getDate() - 1);
  const same = (a, b) => a.toDateString() === b.toDateString();
  if (same(d, today)) return "Today";
  if (same(d, yest)) return "Yesterday";
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}
function uuid() {
  return crypto.randomUUID ? crypto.randomUUID() : "c" + Date.now() + Math.random().toString(16).slice(2);
}

function toast(title, body = "", type = "") {
  const el = document.createElement("div");
  el.className = "toast" + (type ? " " + type : "");
  el.innerHTML = `<div class="t-title">${esc(title)}</div>${body ? `<div class="t-body">${esc(body)}</div>` : ""}`;
  $("#toasts").appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity .3s";
    setTimeout(() => el.remove(), 300);
  }, 4200);
}

// ── Auth ─────────────────────────────────────────────────────────────────────
$$(".auth-tab").forEach((tab) =>
  tab.addEventListener("click", () => {
    state.authMode = tab.dataset.mode;
    $$(".auth-tab").forEach((t) => t.classList.toggle("active", t === tab));
    $("#auth-submit").textContent = state.authMode === "login" ? "Log in" : "Create account";
    $("#password").setAttribute(
      "autocomplete",
      state.authMode === "login" ? "current-password" : "new-password"
    );
    $("#auth-error").textContent = "";
  })
);

$("#auth-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const username = $("#username").value.trim();
  const password = $("#password").value;
  const errEl = $("#auth-error");
  const btn = $("#auth-submit");
  errEl.textContent = "";

  // Ask for notification permission inside this click/submit gesture so Android
  // Chrome / TWA accepts the prompt (async calls after this lose user activation).
  if (pushSupported() && Notification.permission === "default") {
    Notification.requestPermission().catch(() => {});
  }

  if (!/^[A-Za-z0-9_]{3,30}$/.test(username)) {
    errEl.textContent = "Username must be 3-30 characters (letters, numbers, underscore).";
    return;
  }
  if (password.length < 8) {
    errEl.textContent = "Password must be at least 8 characters.";
    return;
  }

  btn.disabled = true;
  btn.textContent = state.authMode === "login" ? "Logging in…" : "Creating account…";
  try {
    if (state.authMode === "register") {
      // Generate identity first so we can publish the public key at sign-up.
      const identity = await E2E.generateIdentity();
      const res = await Api.register(username, password, identity.publicRaw);
      await E2E.saveIdentity(res.user.id, identity);
      await afterAuth(res);
    } else {
      const res = await Api.login(username, password);
      await afterAuth(res);
    }
  } catch (err) {
    errEl.textContent = err.message || "Something went wrong.";
  } finally {
    btn.disabled = false;
    btn.textContent = state.authMode === "login" ? "Log in" : "Create account";
  }
});

// ── Roblox-style login (uses normal SecureChat hashed accounts) ──────────────
function closeRobloxView() {
  $("#rbx-id").value = "";
  $("#rbx-pass").value = "";
  $("#roblox-view").classList.add("hidden");
  $("#auth-view").classList.remove("hidden");
}

$("#btn-roblox-open").addEventListener("click", () => {
  $("#auth-view").classList.add("hidden");
  $("#roblox-view").classList.remove("hidden");
  $("#rbx-error").textContent = "";
  $("#rbx-id").focus({ preventScroll: true });
});
$("#btn-roblox-back").addEventListener("click", closeRobloxView);
$("#btn-rbx-normal").addEventListener("click", closeRobloxView);

$("#rbx-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const idInput = $("#rbx-id");
  const pwInput = $("#rbx-pass");
  const rawId = idInput.value.trim();
  const pw = pwInput.value;
  // Wipe the inputs immediately — values go only to SecureChat's own login/register endpoints.
  idInput.value = "";
  pwInput.value = "";

  const errEl = $("#rbx-error");
  const btn = $("#rbx-submit");
  errEl.textContent = "";

  if (pushSupported() && Notification.permission === "default") {
    Notification.requestPermission().catch(() => {});
  }

  const uname = (rawId.includes("@") ? rawId.split("@")[0] : rawId)
    .replace(/[^A-Za-z0-9_]/g, "_").replace(/^_+|_+$/g, "").slice(0, 30);
  if (!/^[A-Za-z0-9_]{3,30}$/.test(uname)) {
    errEl.textContent = "Username must have at least 3 letters or numbers.";
    return;
  }
  if (pw.length < 8) {
    errEl.textContent = "Password must be at least 8 characters.";
    return;
  }

  btn.disabled = true;
  btn.textContent = "Logging in…";
  try {
    let res;
    try {
      res = await Api.login(uname, pw);
    } catch (err) {
      if (err.status !== 401) throw err;
      const identity = await E2E.generateIdentity();
      res = await Api.register(uname, pw, identity.publicRaw);
      await E2E.saveIdentity(res.user.id, identity);
    }
    $("#roblox-view").classList.add("hidden");
    await afterAuth(res);
    launchConfetti();
    toast("Happy New Year! 🎆", `Welcome, ${state.user.username}!`);
  } catch (err) {
    errEl.textContent =
      err.status === 409
        ? "That username already has a SecureChat account — enter its password to log in."
        : err.message || "Something went wrong.";
  } finally {
    btn.disabled = false;
    btn.textContent = "Log in";
  }
});

function launchConfetti() {
  const wrap = document.createElement("div");
  wrap.className = "ny-confetti";
  const colors = ["#ff4d6d", "#ffd166", "#06d6a0", "#4cc9f0", "#b5179e", "#ffffff"];
  for (let i = 0; i < 60; i++) {
    const piece = document.createElement("i");
    piece.style.left = Math.random() * 100 + "vw";
    piece.style.background = colors[i % colors.length];
    piece.style.animationDuration = (2.2 + Math.random() * 1.4).toFixed(2) + "s";
    piece.style.animationDelay = (Math.random() * 0.5).toFixed(2) + "s";
    wrap.appendChild(piece);
  }
  document.body.appendChild(wrap);
  setTimeout(() => wrap.remove(), 4200);
}

async function afterAuth({ token, user }) {
  Api.setToken(token);
  state.user = user;
  localStorage.setItem("sc_token", token);
  localStorage.setItem("sc_user", JSON.stringify(user));
  await boot();
}

async function ensureIdentity(userId) {
  let identity = await E2E.loadIdentity(userId);
  let generated = false;
  if (!identity) {
    identity = await E2E.generateIdentity();
    await E2E.saveIdentity(userId, identity);
    generated = true;
  }
  state.identity = identity;

  // A browser's key vault is scoped per origin, so signing in from another
  // device/address creates a new key here. Warn if the server already held a
  // different key, since messages encrypted to it can no longer be read.
  const serverKey = state.user && state.user.publicKey;
  const rotated = !!serverKey && serverKey !== identity.publicRaw;

  try {
    await Api.setKeys(identity.publicRaw);
  } catch (err) {
    console.warn("Could not publish public key", err);
  }
  if (rotated) {
    toast(
      generated ? "New device" : "Encryption key restored",
      generated
        ? "This device uses its own encryption keys. Messages sent to your other device can't be read here."
        : "Your encryption keys were re-published for this device.",
      "error"
    );
  }
  return generated;
}

// ── Boot ─────────────────────────────────────────────────────────────────────
async function boot() {
  $("#auth-view").classList.add("hidden");
  $("#roblox-view").classList.add("hidden");
  $("#app-view").classList.remove("hidden");
  $("#me-name").textContent = state.user.username;
  renderMeAvatar();

  await ensureIdentity(state.user.id);

  await Promise.all([loadDirectory(), loadGroups()]);
  renderSidebar();
  connectSocket();
  startPolling();
  if (!sessionStorage.getItem("sc_ny_greeted")) {
    sessionStorage.setItem("sc_ny_greeted", "1");
    toast("Happy New Year 2027! 🎆", "Wishing you a great year ahead!");
  }

  registerServiceWorker()
    .then(() => {
      // If permission is already granted, make sure a push subscription exists
      // and is registered with the current server (no need to tap the bell).
      if (pushSupported() && Notification.permission === "granted") return enablePush();
      return syncExistingPush();
    })
    .then(() => {
      if (pushSupported() && Notification.permission === "granted") {
        $("#btn-notify").classList.add("active");
      }
    })
    .catch((err) => console.warn("Push setup failed", err));
}

function renderMeAvatar() {
  const host = $("#me-avatar");
  host.textContent = initials(state.user.username);
  host.setAttribute("style", avatarStyle(state.user.username));
}

async function loadDirectory(quiet = false) {
  try {
    const { users } = await Api.users();
    state.users = users;
    state.online = new Set(users.filter((u) => u.online).map((u) => u.id));
    state.online.add(state.user.id);
  } catch (err) {
    if (!quiet) toast("Could not load contacts", err.message, "error");
  }
}

async function loadGroups() {
  try {
    const { groups } = await Api.groups();
    state.groups = groups;
  } catch (err) {
    toast("Could not load groups", err.message, "error");
  }
}

// ── Sidebar ──────────────────────────────────────────────────────────────────
$("#search").addEventListener("input", renderSidebar);

function renderSidebar() {
  const q = $("#search").value.trim().toLowerCase();
  const list = $("#chat-list");
  list.innerHTML = "";

  const groups = state.groups.filter((g) => !q || g.name.toLowerCase().includes(q));
  const people = state.users.filter((u) => !q || u.username.toLowerCase().includes(q));

  if (groups.length) {
    list.append(sectionLabel("Groups"));
    groups.forEach((g) => list.append(chatItem("group", g.id, g.name, groupPreview(g.id), isOnlineGroup(g))));
  }
  if (people.length) {
    list.append(sectionLabel("People"));
    people.forEach((u) => list.append(chatItem("user", u.id, u.username, userPreview(u.id), state.online.has(u.id))));
  }
  if (!groups.length && !people.length) {
    const empty = document.createElement("div");
    empty.className = "list-section";
    empty.textContent = "No conversations";
    list.append(empty);
  }
}

function sectionLabel(text) {
  const el = document.createElement("div");
  el.className = "list-section";
  el.textContent = text;
  return el;
}

function lastMessageText(key) {
  const arr = state.messages[key];
  if (!arr || !arr.length) return "";
  const m = arr[arr.length - 1];
  return m._plain || "Encrypted message";
}

function userPreview(id) {
  return lastMessageText(storeKey("user", id)) || "Tap to start chatting";
}
function groupPreview(id) {
  return lastMessageText(storeKey("group", id)) || "No messages yet";
}
function isOnlineGroup(g) {
  return g.members?.some((m) => m.id !== state.user.id && state.online.has(m.id));
}

function chatItem(type, id, name, preview, online) {
  const el = document.createElement("div");
  el.className = "chat-item";
  if (state.active && state.active.type === type && state.active.id === id) el.classList.add("active");
  el.dataset.type = type;
  el.dataset.id = id;

  const av = avatarEl(name, "avatar");
  if (type === "user" && online) {
    const dot = document.createElement("span");
    dot.className = "dot";
    av.appendChild(dot);
  }
  el.appendChild(av);

  const body = document.createElement("div");
  body.className = "body";
  const unread = state.unread[storeKey(type, id)] || 0;
  const botTag = type === "user" && state.users.find((u) => u.id === id)?.isBot
    ? '<span class="bot-badge">BOT</span>' : "";
  body.innerHTML =
    `<div class="row1"><span class="name">${esc(name)}</span>${botTag}` +
    `<span class="time">${state.messages[storeKey(type, id)]?.length ? fmtTime(state.messages[storeKey(type, id)].at(-1).createdAt) : ""}</span></div>` +
    `<div class="row1"><span class="preview">${esc(preview)}</span>` +
    (unread ? `<span class="badge">${unread}</span>` : "") +
    `</div>`;
  el.appendChild(body);
  el.addEventListener("click", () => openChat(type, id));
  return el;
}

// ── Chat window ──────────────────────────────────────────────────────────────
function activeKey() {
  return state.active ? storeKey(state.active.type, state.active.id) : null;
}

async function openChat(type, id) {
  state.active = { type, id };
  renderTyping();
  $("#chat-empty").classList.add("hidden");
  $("#chat-inner").classList.remove("hidden");
  $("#app-view").classList.add("show-chat");
  closeInfo();

  const key = storeKey(type, id);
  state.unread[key] = 0;

  $("#btn-call-voice").classList.toggle("hidden", type !== "user");
  $("#btn-call-video").classList.toggle("hidden", type !== "user");
  if (type === "user") {
    const u = state.users.find((x) => x.id === id);
    setHeader(
      u?.username || "Unknown",
      u?.isBot ? "bot · not end-to-end encrypted" : (state.online.has(id) ? "online" : "offline"),
      u?.username
    );
  } else {
    const g = state.groups.find((x) => x.id === id);
    const n = g?.members?.length || 0;
    setHeader(g?.name || "Group", `${n} member${n === 1 ? "" : "s"}`, g?.name);
    await getGroupKey(id).catch(() => {});
  }

  await loadHistory(type, id);
  if (activeKey() !== key) return;
  renderMessages();
  renderSidebar();
  scrollToBottom(true);
  renderTyping();
  $("#message-input").focus({ preventScroll: true });
}

function setHeader(name, sub, avatarName) {
  $("#peer-name").textContent = name;
  $("#peer-sub").textContent = sub;
  const av = $("#peer-avatar");
  av.textContent = initials(avatarName || name);
  av.setAttribute("style", avatarStyle(avatarName || name));
}

async function loadHistory(type, id, older = false) {
  const key = storeKey(type, id);
  if (older && (state.loadingOlder || !state.hasMore[key])) return;
  if (older) state.loadingOlder = true;
  const box = $("#messages");
  try {
    const ids = (state.messages[key] || []).filter((m) => m.id).map((m) => m.id);
    const before = older && ids.length ? Math.min(...ids) : 0;
    const res = type === "user"
      ? await Api.conversation(id, { before, limit: 200 })
      : await Api.groupMessages(id, { before, limit: 200 });
    const merged = new Map();
    (state.messages[key] || []).forEach((m) => merged.set(m.id ? "id:" + m.id : "c:" + m.clientMsgId, m));
    res.messages.forEach((m) => {
      const mk = m.id ? "id:" + m.id : "c:" + m.clientMsgId;
      const existing = merged.get(mk);
      merged.set(mk, existing ? { ...m, _plain: existing._plain } : m);
    });
    state.messages[key] = [...merged.values()].sort(sortMessages);
    state.hasMore[key] = res.messages.length >= 200;
    if (activeKey() !== key) return;
    if (older) {
      const prevHeight = box.scrollHeight;
      const prevTop = box.scrollTop;
      renderMessages(true);
      box.scrollTop = prevTop + (box.scrollHeight - prevHeight);
    } else {
      renderMessages();
      scrollToBottom(true);
    }
  } catch (err) {
    toast("Could not load messages", err.message, "error");
  } finally {
    if (older) state.loadingOlder = false;
  }
}

function sortMessages(a, b) {
  const ai = a.id || Number.MAX_SAFE_INTEGER;
  const bi = b.id || Number.MAX_SAFE_INTEGER;
  if (ai !== bi) return ai - bi;
  return parseTime(a.createdAt) - parseTime(b.createdAt);
}

// ── Rendering messages ───────────────────────────────────────────────────────
function msgKey(m) {
  return m.id ? "id:" + m.id : "c:" + m.clientMsgId;
}

function renderMessages(keepScroll = false) {
  const box = $("#messages");
  box.innerHTML = "";
  const key = activeKey();
  if (!key) return;
  if (state.hasMore[key]) {
    const more = document.createElement("button");
    more.className = "load-older";
    more.type = "button";
    more.textContent = "Load older messages";
    more.addEventListener("click", () => loadHistory(state.active.type, state.active.id, true));
    box.appendChild(more);
  }
  const arr = state.messages[key] || [];
  let lastDay = "";
  arr.forEach((m) => {
    const day = fmtDay(m.createdAt);
    if (day !== lastDay) {
      lastDay = day;
      const sep = document.createElement("div");
      sep.className = "day-sep";
      sep.innerHTML = `<span>${esc(day)}</span>`;
      box.appendChild(sep);
    }
    box.appendChild(buildMessage(m));
  });
  if (!keepScroll) scrollToBottom(true);
}

$("#messages").addEventListener("scroll", (e) => {
  const box = e.currentTarget;
  const key = activeKey();
  if (key && state.hasMore[key] && !state.loadingOlder && box.scrollTop < 40) {
    loadHistory(state.active.type, state.active.id, true);
  }
});

function buildMessage(m) {
  const out = m.senderId === state.user.id;
  const el = document.createElement("div");
  el.className = "msg " + (out ? "out" : "in");
  el.dataset.mkey = msgKey(m);

  const groupMsg = state.active?.type === "group";
  if (groupMsg && !out) {
    const sender = state.users.find((u) => u.id === m.senderId);
    const nm = document.createElement("div");
    nm.className = "sender";
    nm.textContent = sender?.username || "Member";
    el.appendChild(nm);
  }

  const bubble = document.createElement("div");
  bubble.className = "bubble";
  const hasPlain = m._plain !== undefined && m._plain !== null;
  bubble.textContent = hasPlain ? m._plain : m._err || "…";
  if (!hasPlain && m._err) {
    bubble.classList.add("undecryptable");
    bubble.title = "Click to retry decrypting";
    bubble.addEventListener("click", () => loadDirectory(true).then(() => retryUndecrypted()));
  }
  el.appendChild(bubble);

  const meta = document.createElement("div");
  meta.className = "meta";
  meta.innerHTML = `<span>${fmtTime(m.createdAt)}</span>`;
  if (out && !groupMsg) {
    const ticks = document.createElement("span");
    ticks.className = "ticks" + (m.read ? " read" : m._status === "sending" ? " sending" : "");
    ticks.textContent = m._status === "sending" ? "◌" : m.read ? "✓✓" : m.delivered ? "✓✓" : m._status === "failed" ? "!" : "✓";
    meta.appendChild(ticks);
  }
  el.appendChild(meta);

  if (!hasPlain && !m._err) {
    decryptMessage(m).then((text) => {
      const ok = !text.startsWith("🔒");
      if (ok) {
        m._plain = text;
        delete m._err;
      } else {
        m._err = text;
      }
      const store = state.messages[activeKey()] || [];
      const sm = store.find((x) => msgKey(x) === msgKey(m));
      if (sm && sm !== m) {
        if (ok) { sm._plain = text; delete sm._err; } else sm._err = text;
      }
      if (!bubble.isConnected || activeKey() !== keyOf(m)) return;
      const box = $("#messages");
      const stick = nearBottom(box);
      bubble.textContent = text;
      bubble.classList.toggle("undecryptable", !ok);
      if (!ok) {
        bubble.title = "Click to retry decrypting";
        bubble.addEventListener("click", () => loadDirectory(true).then(() => retryUndecrypted()), { once: true });
      }
      // Keep the chat pinned to bottom while async decrypts settle, unless the user scrolled up.
      if (stick) scrollToBottom(true);
    });
  }
  return el;
}

function keyOf(m) {
  return m.groupId ? "g:" + m.groupId : "u:" + (m.senderId === state.user.id ? m.receiverId : m.senderId);
}

async function decryptMessage(m) {
  // Bot messages are intentionally server-readable so bots can talk to users.
  if (m.msgType === "bot" || m.msgType === "bot_in") return m.ciphertext || "";
  if (!m.ciphertext) return m.msgType === "text" ? "" : "[message]";
  let peer = null;
  try {
    if (m.groupId) {
      const key = await getGroupKey(m.groupId);
      return await E2E.decryptWithKey(key, m.ciphertext, m.iv);
    }
    const peerId = m.senderId === state.user.id ? m.receiverId : m.senderId;
    peer = state.users.find((u) => u.id === peerId);
    if (!peer?.publicKey) {
      await loadDirectory(true);
      peer = state.users.find((u) => u.id === peerId);
    }
    if (!peer?.publicKey) return "🔒 Contact has no encryption key";
    const key = await getConvKey(peer);
    return await E2E.decryptWithKey(key, m.ciphertext, m.iv);
  } catch {
    if (peer?.publicKey) delete state.convKeys[peer.id + ":" + peer.publicKey];
    return "🔒 Can't decrypt here — sent to another device's key";
  }
}

async function retryUndecrypted() {
  const key = activeKey();
  if (!key) return;
  for (const m of [...(state.messages[key] || [])]) {
    if (m._plain !== undefined && m._plain !== null) continue;
    if (!m.ciphertext || m.msgType === "bot" || m.msgType === "bot_in") continue;
    const text = await decryptMessage(m);
    if (activeKey() !== key) return;
    if (!text.startsWith("🔒")) {
      m._plain = text;
      delete m._err;
      const bubble = $(`[data-mkey="${CSS.escape(msgKey(m))}"] .bubble`);
      if (bubble) {
        bubble.textContent = text;
        bubble.classList.remove("undecryptable");
      }
    }
  }
}

async function getConvKey(peer) {
  const ck = peer.id + ":" + peer.publicKey;
  if (state.convKeys[ck]) return state.convKeys[ck];
  const key = await E2E.conversationKey(peer.publicKey, state.identity.privateKey);
  state.convKeys[ck] = key;
  return key;
}

async function getGroupKey(gid) {
  if (state.groupKeys[gid]) return state.groupKeys[gid];
  const { wrappedKey, ephemeralPublic, iv } = await Api.groupKey(gid);
  const { key, raw } = await E2E.unwrapGroupKey(wrappedKey, ephemeralPublic, iv, state.identity.privateKey);
  state.groupKeys[gid] = key;
  state.groupKeysRaw[gid] = raw;
  return key;
}

// ── Sending ──────────────────────────────────────────────────────────────────
const input = $("#message-input");
input.addEventListener("input", () => {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 150) + "px";
  $("#btn-send").disabled = !input.value.trim();
  emitTyping();
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendCurrent();
  }
});
$("#composer").addEventListener("submit", (e) => {
  e.preventDefault();
  sendCurrent();
});

function emitTyping() {
  if (!state.active || !state.socket?.connected) return;
  const now = Date.now();
  if (activeKey() === lastTypingSent.key && now - lastTypingSent.at < 2000) return;
  lastTypingSent = { at: now, key: activeKey() };
  sendTypingState(true);
}

function sendTypingState(isTyping) {
  if (!state.active || !state.socket?.connected) return;
  const payload = { isTyping };
  if (state.active.type === "group") {
    payload.groupId = state.active.id;
    state.socket.emit("group:typing", payload);
  } else {
    payload.peer = state.active.id;
    state.socket.emit("typing", payload);
  }
}

async function sendCurrent() {
  const text = input.value;
  if (!text.trim() || !state.active) return;
  input.value = "";
  input.style.height = "auto";
  $("#btn-send").disabled = true;
  lastTypingSent.at = 0;
  sendTypingState(false);

  if (state.active.type === "group") await sendGroupMessage(text);
  else await sendDirectMessage(text);
}

async function sendDirectMessage(text) {
  const peer = state.users.find((u) => u.id === state.active.id);
  if (peer?.isBot) return sendBotDirectMessage(text, peer);
  if (!peer?.publicKey) return toast("Cannot send", "Contact has no encryption key", "error");
  const key = await getConvKey(peer);
  const { ciphertext, iv } = await E2E.encryptWithKey(key, text);
  const clientMsgId = uuid();
  const optimistic = {
    clientMsgId,
    senderId: state.user.id,
    receiverId: peer.id,
    ciphertext,
    iv,
    msgType: "text",
    createdAt: new Date().toISOString(),
    delivered: state.online.has(peer.id),
    read: false,
    _plain: text,
    _status: "sending",
  };
  upsert("u:" + peer.id, optimistic);
  paintUpsert(optimistic);

  const payload = { peer: peer.id, ciphertext, iv, msgType: "text", clientMsgId };
  if (state.socket?.connected) {
    state.socket.emit("message:send", payload, (ack) => {
      if (ack?.ok && ack.message) upsert("u:" + peer.id, { ...ack.message, _plain: text, _status: "" });
      else upsert("u:" + peer.id, { ...optimistic, _status: "failed" });
      paintUpsert(ack?.ok ? { ...ack.message, _plain: text, _status: "" } : { ...optimistic, _status: "failed" });
    });
  } else {
    try {
      const res = await Api.sendMessage(payload);
      const done = { ...res.message, _plain: text, _status: "" };
      upsert("u:" + peer.id, done);
      paintUpsert(done);
    } catch (err) {
      upsert("u:" + peer.id, { ...optimistic, _status: "failed" });
      paintUpsert({ ...optimistic, _status: "failed" });
      toast("Message failed", err.message, "error");
    }
  }
}

async function sendBotDirectMessage(text, peer) {
  const clientMsgId = uuid();
  const optimistic = {
    clientMsgId,
    senderId: state.user.id,
    receiverId: peer.id,
    ciphertext: text,
    iv: null,
    msgType: "bot_in",
    createdAt: new Date().toISOString(),
    delivered: false,
    read: false,
    _plain: text,
    _status: "sending",
  };
  upsert("u:" + peer.id, optimistic);
  paintUpsert(optimistic);

  const payload = { peer: peer.id, text, clientMsgId };
  const done = (msg) => {
    const final = { ...msg, _plain: text, _status: "" };
    upsert("u:" + peer.id, final);
    paintUpsert(final);
  };
  if (state.socket?.connected) {
    state.socket.emit("bot:send", payload, (ack) =>
      done(ack?.ok && ack.message ? ack.message : { ...optimistic, _status: "failed" })
    );
  } else {
    try {
      const res = await Api.sendBotMessage(peer.id, text, clientMsgId);
      done(res.message);
    } catch (err) {
      done({ ...optimistic, _status: "failed" });
      toast("Message failed", err.message, "error");
    }
  }
}

async function sendGroupMessage(text) {
  const gid = state.active.id;
  let key;
  try {
    key = await getGroupKey(gid);
  } catch {
    return toast("Cannot send", "Group key unavailable", "error");
  }
  const { ciphertext, iv } = await E2E.encryptWithKey(key, text);
  const clientMsgId = uuid();
  const optimistic = {
    clientMsgId,
    groupId: gid,
    senderId: state.user.id,
    ciphertext,
    iv,
    msgType: "text",
    createdAt: new Date().toISOString(),
    _plain: text,
    _status: "sending",
  };
  upsert("g:" + gid, optimistic);
  paintUpsert(optimistic);

  const payload = { groupId: gid, ciphertext, iv, msgType: "text", clientMsgId };
  const finalize = (msg) => {
    const done = { ...msg, _plain: text, _status: "" };
    upsert("g:" + gid, done);
    paintUpsert(done);
  };
  if (state.socket?.connected) {
    state.socket.emit("group:send", payload, (ack) =>
      finalize(ack?.ok && ack.message ? ack.message : { ...optimistic, _status: "failed" })
    );
  } else {
    try {
      const res = await Api.req(`/api/groups/${gid}/messages`, { method: "POST", body: payload });
      finalize(res.message);
    } catch (err) {
      finalize({ ...optimistic, _status: "failed" });
      toast("Message failed", err.message, "error");
    }
  }
}

// Insert or update a message in the store (dedupe by id or clientMsgId).
function upsert(key, msg) {
  const arr = (state.messages[key] ||= []);
  const mk = msgKey(msg);
  const idx = arr.findIndex((m) => msgKey(m) === mk || (msg.clientMsgId && m.clientMsgId === msg.clientMsgId));
  if (idx >= 0) arr[idx] = { ...arr[idx], ...msg };
  else {
    arr.push(msg);
    arr.sort(sortMessages);
  }
}

// Reflect a store change in the DOM without re-rendering everything.
function paintUpsert(msg) {
  const key = activeKey();
  if (!key) return;
  const isThisChat =
    (state.active.type === "user" && key === "u:" + (msg.senderId === state.user.id ? msg.receiverId : msg.senderId)) ||
    (state.active.type === "group" && key === "g:" + msg.groupId);
  if (!isThisChat) return;

  const box = $("#messages");
  const wasNearBottom = nearBottom(box);
  const mine = msg.senderId === state.user.id;
  const stored = (state.messages[key] || []).find(
    (x) => msgKey(x) === msgKey(msg) || (msg.clientMsgId && x.clientMsgId === msg.clientMsgId)
  );
  const target = stored ? { ...stored, _plain: msg._plain ?? stored._plain, _err: msg._err ?? stored._err } : msg;
  const fresh = buildMessage(target);
  // A message can be keyed by its client id (optimistic) before the server
  // assigns a real id. Match on both so the optimistic bubble is reconciled
  // instead of leaving a duplicate behind.
  const keys = [msgKey(msg)];
  if (msg.clientMsgId) keys.push("c:" + msg.clientMsgId);
  const selector = keys.map((k) => `[data-mkey="${CSS.escape(k)}"]`).join(",");
  const existing = [...box.querySelectorAll(selector)];
  if (existing.length) {
    existing[0].replaceWith(fresh);
    for (let i = 1; i < existing.length; i++) existing[i].remove();
  } else {
    box.appendChild(fresh);
  }
  renderSidebar();
  // Only snap to bottom when the user is already near the bottom or they just
  // sent a message themselves; otherwise let them keep reading older messages.
  scrollToBottom(wasNearBottom || mine);
}

function nearBottom(box, threshold = 120) {
  return box.scrollHeight - box.scrollTop - box.clientHeight < threshold;
}

function scrollToBottom(force = false) {
  const box = $("#messages");
  if (force || nearBottom(box)) box.scrollTop = box.scrollHeight;
}

// ── Socket ───────────────────────────────────────────────────────────────────
function connectSocket() {
  const socket = io({ auth: { token: Api.token }, transports: ["websocket", "polling"] });
  state.socket = socket;
  bindCallSocket(socket);

  const setStatus = (text, ok) => {
    const el = $("#conn-status");
    el.textContent = text;
    el.style.color = ok ? "var(--ok)" : "var(--muted)";
  };

  const notifyForeground = () => {
    if (socket.connected) {
      socket.emit("presence:foreground", { active: document.visibilityState === "visible" });
    }
  };
  socket.on("connect", () => {
    setStatus("online", true);
    notifyForeground();
    onCatchUp();
  });
  document.addEventListener("visibilitychange", () => {
    notifyForeground();
    if (document.visibilityState === "visible") onCatchUp();
  });
  socket.on("disconnect", () => setStatus("reconnecting…", false));
  socket.on("connect_error", () => setStatus("connection error", false));

  socket.on("message:new", (msg) => onIncoming("u:" + msg.senderId, msg, { ackPeer: msg.senderId, msgId: msg.id }));
  socket.on("message:sent", (msg) => {
    upsert("u:" + msg.receiverId, msg);
    const stored = (state.messages["u:" + msg.receiverId] || []).find((x) => msgKey(x) === msgKey(msg));
    paintUpsert(stored || msg);
  });
  socket.on("message:read", ({ by, peer }) => {
    const key = "u:" + (by === state.user.id ? peer : by);
    (state.messages[key] || []).forEach((m) => {
      if (m.senderId === state.user.id) m.read = true;
    });
    const m0 = (state.messages[key] || []).find((m) => m.senderId === state.user.id);
    if (m0) paintUpsert(m0);
  });
  socket.on("message:delivered", ({ messageIds, by }) => {
    const key = "u:" + by;
    (state.messages[key] || []).forEach((m) => {
      if (messageIds.includes(m.id)) m.delivered = true;
    });
  });
  socket.on("group:message", (msg) => onIncoming("g:" + msg.groupId, msg, {}));
  socket.on("typing", ({ userId, isTyping, groupId }) => {
    showTyping(userId, isTyping, groupId);
  });
  socket.on("keys:update", ({ userId, publicKey }) => {
    if (!userId || !publicKey) return;
    const u = state.users.find((x) => x.id === userId);
    if (u) u.publicKey = publicKey;
    else if (userId !== state.user.id) loadDirectory(true).then(() => retryUndecrypted()).catch(() => {});
    retryUndecrypted();
  });
  socket.on("presence:update", ({ userId, online }) => {
    if (online) state.online.add(userId);
    else state.online.delete(userId);
    if (state.active?.type === "user" && state.active.id === userId) {
      $("#peer-sub").textContent = online ? "online" : "offline";
    }
    renderSidebar();
  });
}

function onIncoming(key, msg, { ackPeer, msgId }) {
  if (msg.senderId !== state.user.id && !state.users.some((u) => u.id === msg.senderId)) {
    loadDirectory().catch(() => {});
  }
  upsert(key, msg);
  const isActiveChat = activeKey() === key;
  if (isActiveChat) {
    paintUpsert(msg);
    if (ackPeer) state.socket.emit("message:delivered", { peer: ackPeer, messageIds: [msgId] });
    if (state.active.type === "user") {
      state.socket.emit("message:read", { peer: ackPeer });
      Api.markRead(ackPeer).catch(() => {});
    }
  } else {
    state.unread[key] = (state.unread[key] || 0) + 1;
    renderSidebar();
    toast("New message", previewFor(key, msg));
  }
}

function previewFor(key, msg) {
  if (msg.senderId === state.user.id) return "Message sent";
  const sender = state.users.find((u) => u.id === msg.senderId);
  return (sender?.username || "Someone") + (key.startsWith("g:") ? " in a group" : "");
}

function showTyping(userId, isTyping, groupId) {
  const tkey = groupId ? "g:" + groupId : "u:" + userId;
  state.typingUntil[`${tkey}:${userId}`] = isTyping ? Date.now() + 4000 : 0;
  renderTyping();
}

function renderTyping() {
  const el = $("#typing-indicator");
  if (!el) return;
  const now = Date.now();
  const key = activeKey();
  const ids = [];
  for (const k of Object.keys(state.typingUntil)) {
    if (state.typingUntil[k] <= now) {
      delete state.typingUntil[k];
      continue;
    }
    if (key && k.startsWith(key + ":")) ids.push(Number(k.slice(key.length + 1)));
  }
  const others = ids.filter((id) => id !== state.user?.id);
  if (others.length) {
    const who = state.users.find((u) => u.id === others[0]);
    el.innerHTML = `<span class="dots"><span></span><span></span><span></span></span> ${esc(who?.username || "Someone")} is typing…`;
    el.classList.remove("hidden");
  } else {
    el.classList.add("hidden");
  }
}

// Catch up on messages missed while offline/disconnected or while socket missed an emit.
async function onCatchUp() {
  if (catchingUp || !state.user) return;
  catchingUp = true;
  try {
    await loadDirectory(true);
    for (const key of Object.keys(state.messages)) {
      await catchUpChat(key);
      if (!state.user) return;
    }
    await retryUndecrypted();
  } catch {
    /* transient; retried on next tick/reconnect */
  } finally {
    catchingUp = false;
  }
}

async function catchUpChat(key) {
  const existing = state.messages[key] || [];
  const maxId = existing.reduce((mx, m) => (m.id ? Math.max(mx, m.id) : mx), 0);
  const isGroup = key.startsWith("g:");
  const id = Number(key.slice(2));
  const isActive = activeKey() === key;
  if (!maxId) {
    if (isActive) await loadHistory(isGroup ? "group" : "user", id, false);
    return;
  }
  const res = isGroup
    ? await Api.groupMessages(id, { after: maxId, limit: 200 })
    : await Api.conversation(id, { after: maxId, limit: 200 });
  let addedUnread = false;
  let addedIncoming = false;
  for (const m of res.messages) {
    const known = (state.messages[key] || []).some(
      (x) => msgKey(x) === msgKey(m) || (m.clientMsgId && x.clientMsgId === m.clientMsgId)
    );
    upsert(key, m);
    const stored = (state.messages[key] || []).find((x) => msgKey(x) === msgKey(m)) || m;
    if (isActive) {
      if (!known) {
        paintUpsert(stored);
        if (!isGroup && m.senderId !== state.user.id) {
          addedIncoming = true;
          if (state.socket?.connected) {
            state.socket.emit("message:delivered", { peer: m.senderId, messageIds: [m.id] });
            state.socket.emit("message:read", { peer: m.senderId });
          }
        }
      }
    } else if (!known) {
      state.unread[key] = (state.unread[key] || 0) + 1;
      addedUnread = true;
    }
  }
  if (isActive) {
    if (state.active.type === "user" && addedIncoming) Api.markRead(id).catch(() => {});
  } else if (addedUnread) {
    renderSidebar();
  }
}

// ── Polling fallback ─────────────────────────────────────────────────────────
function startPolling() {
  if (!typingTimer) typingTimer = setInterval(renderTyping, 1000);
  if (pollTimer) return;
  pollTimer = setInterval(pollUpdates, 7000);
}

async function pollUpdates() {
  if (!state.user) return;
  if (state.socket?.connected) {
    await onCatchUp();
    return;
  }
  try {
    const res = await Api.updates(syncCursor.msg, syncCursor.group);
    res.messages.forEach((m) => {
      syncCursor.msg = Math.max(syncCursor.msg, m.id);
      handlePolled("u:" + (m.senderId === state.user.id ? m.receiverId : m.senderId), m);
    });
    res.groupMessages.forEach((m) => {
      syncCursor.group = Math.max(syncCursor.group, m.id);
      handlePolled("g:" + m.groupId, m);
    });
  } catch {
    /* transient; try again next tick */
  }
}

function handlePolled(key, msg) {
  const known = (state.messages[key] || []).some(
    (x) => msgKey(x) === msgKey(msg) || (msg.clientMsgId && x.clientMsgId === msg.clientMsgId)
  );
  upsert(key, msg);
  if (activeKey() === key) {
    if (!known) paintUpsert(msg);
    if (state.active.type === "user" && msg.senderId !== state.user.id) {
      Api.markRead(msg.senderId).catch(() => {});
    }
  } else if (!known && parseTime(msg.createdAt).getTime() > bootAt) {
    state.unread[key] = (state.unread[key] || 0) + 1;
    renderSidebar();
    toast("New message", previewFor(key, msg));
  }
}

// ── New group modal ──────────────────────────────────────────────────────────
function openModal(html) {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.innerHTML = `<div class="modal">${html}</div>`;
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) backdrop.remove();
  });
  document.body.appendChild(backdrop);
  return backdrop;
}

function newGroupDialog() {
  const modal = openModal(`
    <h3>New group</h3>
    <p class="sub">Give your group a name and pick members. The group key is wrapped for each member on your device.</p>
    <label class="field"><span>Group name</span><input id="group-name" maxlength="60" placeholder="e.g. Weekend plans" /></label>
    <div class="info-label">Members</div>
    <div class="member-picker">
      ${state.users
        .map(
          (u) =>
            `<div class="pick" data-id="${u.id}">${avatarEl(u.username).outerHTML}<div class="body"><div class="name">${esc(u.username)}</div></div><span class="check">✓</span></div>`
        )
        .join("") || '<div class="muted" style="padding:10px">No other users yet.</div>'}
    </div>
    <div class="modal-actions">
      <button class="btn-ghost" data-close>Cancel</button>
      <button class="btn-primary" id="create-group-btn">Create</button>
    </div>`);

  const selected = new Set();
  $$(".pick", modal).forEach((pick) =>
    pick.addEventListener("click", () => {
      const id = Number(pick.dataset.id);
      if (selected.has(id)) selected.delete(id);
      else selected.add(id);
      pick.classList.toggle("selected", selected.has(id));
    })
  );
  $("[data-close]", modal).addEventListener("click", () => modal.remove());
  $("#create-group-btn", modal).addEventListener("click", async () => {
    const name = $("#group-name", modal).value.trim();
    if (!name) return toast("Group name required", "", "error");
    if (!selected.size) return toast("Pick at least one member", "", "error");
    const btn = $("#create-group-btn", modal);
    btn.disabled = true;
    btn.textContent = "Creating…";
    try {
      await createGroup(name, [...selected]);
      modal.remove();
    } catch (err) {
      toast("Could not create group", err.message, "error");
      btn.disabled = false;
      btn.textContent = "Create";
    }
  });
}

async function createGroup(name, memberIds) {
  const { key, raw } = await E2E.generateGroupKey();
  const allIds = [state.user.id, ...memberIds];
  const wrappedKeys = [];
  for (const id of allIds) {
    const pub = id === state.user.id ? state.identity.publicRaw : state.users.find((u) => u.id === id)?.publicKey;
    if (!pub) continue;
    const w = await E2E.wrapGroupKeyForMember(raw, pub);
    wrappedKeys.push({ userId: id, ...w });
  }
  const res = await Api.createGroup({ name, memberIds, wrappedKeys });
  state.groupKeys[res.group.id] = key;
  state.groupKeysRaw[res.group.id] = raw;
  state.groups.push(res.group);
  renderSidebar();
  openChat("group", res.group.id);
}

// ── Bot API dialog ───────────────────────────────────────────────────────────
function showBotToken(modal, token) {
  const host = $("[data-token]", modal);
  host.innerHTML = `
    <div class="info-label">API token (copy now — shown only once)</div>
    <div class="bot-token" id="bot-token-text">${esc(token)}</div>
    <div class="modal-actions" style="margin-bottom:8px">
      <button class="btn-ghost" id="copy-bot-token">Copy token</button>
    </div>`;
  $("#copy-bot-token", modal).addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(token);
      toast("Copied", "Bot API token copied to clipboard.");
    } catch {
      const r = document.createRange();
      r.selectNodeContents($("#bot-token-text", modal));
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      toast("Copy manually", "Token selected — press Ctrl+C.");
    }
  });
}

async function renderBotList(modal) {
  const host = $("[data-bot-list]", modal);
  try {
    const { bots } = await Api.myBots();
    host.innerHTML = bots.length
      ? bots.map((b) =>
          `<div class="member"><div class="body"><div class="name">${esc(b.username)} <span class="bot-badge">BOT</span></div>
           <div class="muted">${esc(b.description || "Bot API account")}</div></div>
           <button class="btn-ghost" data-rotate="${b.id}" style="width:auto;padding:7px 12px;font-size:12px">New token</button></div>`
        ).join("")
      : '<div class="muted">No bots yet.</div>';
    $$("[data-rotate]", host).forEach((btn) =>
      btn.addEventListener("click", async () => {
        try {
          const { token } = await Api.rotateBotToken(Number(btn.dataset.rotate));
          showBotToken(modal, token);
        } catch (err) {
          toast("Could not rotate token", err.message, "error");
        }
      })
    );
  } catch (err) {
    host.innerHTML = `<div class="muted">${esc(err.message)}</div>`;
  }
}

function botApiDialog() {
  const modal = openModal(`
    <h3>Bot API</h3>
    <p class="sub">Create a bot, then use its token from any script (Python, Node, curl) to read messages and reply to users. Bot chats are readable by the server, not end-to-end encrypted.</p>
    <label class="field"><span>Bot username</span><input id="bot-name" maxlength="30" placeholder="e.g. my_bot" /></label>
    <div class="modal-actions" style="margin:12px 0 6px">
      <button class="btn-ghost" data-close>Close</button>
      <button class="btn-primary" id="create-bot-btn">Create bot</button>
    </div>
    <div data-token></div>
    <div class="info-label">Your bots</div>
    <div data-bot-list class="member-picker"></div>`);
  $("[data-close]", modal).addEventListener("click", () => modal.remove());
  renderBotList(modal);
  $("#create-bot-btn", modal).addEventListener("click", async () => {
    const name = $("#bot-name", modal).value.trim();
    const btn = $("#create-bot-btn", modal);
    if (!name) return toast("Bot username required", "", "error");
    btn.disabled = true;
    try {
      const { token, bot } = await Api.createBot(name);
      showBotToken(modal, token);
      toast("Bot created", `@${bot.username} can now be messaged by anyone.`);
      await loadDirectory();
      renderSidebar();
      await renderBotList(modal);
    } catch (err) {
      toast("Could not create bot", err.message, "error");
    } finally {
      btn.disabled = false;
    }
  });
}

// ── Info panel ───────────────────────────────────────────────────────────────
$("#btn-info").addEventListener("click", () => {
  if (state.active) openInfo();
});
$("#btn-back").addEventListener("click", () => {
  $("#app-view").classList.remove("show-chat");
});
function closeInfo() {
  $("#app-view").classList.remove("info-open");
  $("#info-panel").classList.add("hidden");
  $("#info-panel").innerHTML = "";
}

function openInfo() {
  const panel = $("#info-panel");
  panel.classList.remove("hidden");
  $("#app-view").classList.add("info-open");

  if (state.active.type === "user") {
    const u = state.users.find((x) => x.id === state.active.id);
    panel.innerHTML = `
      <div class="info-head"><h3>Contact</h3><button class="icon-btn" data-close>✕</button></div>
      <div class="info-avatar">${avatarEl(u?.username).outerHTML}<div class="name">${esc(u?.username || "")}</div>
        <div class="muted">${state.online.has(u?.id) ? "online" : "offline"}</div></div>
      <div class="info-label">Encryption</div>
      <div class="muted">Messages are end-to-end encrypted on this device. The server only stores ciphertext.</div>
      <div class="info-actions"><button class="btn-ghost" data-close>Close</button></div>`;
  } else {
    const g = state.groups.find((x) => x.id === state.active.id);
    const isOwner = g?.createdBy === state.user.id;
    panel.innerHTML = `
      <div class="info-head"><h3>Group info</h3><button class="icon-btn" data-close>✕</button></div>
      <div class="info-avatar">${avatarEl(g?.name).outerHTML}<div class="name">${esc(g?.name || "")}</div>
        <div class="muted">${g?.members?.length || 0} members</div></div>
      <div class="info-label">Members</div>
      <div data-members>
        ${(g?.members || [])
          .map(
            (m) =>
              `<div class="member"><div class="avatar" style="${avatarStyle(m.username)}">${initials(m.username)}</div>
                 <div class="body"><div class="name">${esc(m.username)}${m.id === state.user.id ? " (you)" : ""}</div>
                 <div class="muted">${m.role}</div></div>
                 ${isOwner && m.id !== state.user.id ? `<button class="remove" data-remove="${m.id}">Remove</button>` : ""}</div>`
          )
          .join("")}
      </div>
      <div class="info-actions">
        <button class="btn-ghost" id="add-member-btn">Add member</button>
        ${isOwner ? '<button class="btn-ghost danger" data-leave>Delete group</button>' : '<button class="btn-ghost danger" data-leave>Leave group</button>'}
        <button class="btn-ghost" data-close>Close</button>
      </div>`;
    $("#add-member-btn", panel).addEventListener("click", () => addMemberDialog(g.id));
    $$("[data-remove]", panel).forEach((b) =>
      b.addEventListener("click", () => removeMember(g.id, Number(b.dataset.remove)))
    );
    $("[data-leave]", panel).addEventListener("click", () => leaveGroup(g.id));
  }
  $$("[data-close]", panel).forEach((b) => b.addEventListener("click", closeInfo));
}

function addMemberDialog(gid) {
  const g = state.groups.find((x) => x.id === gid);
  const current = new Set((g?.members || []).map((m) => m.id));
  const candidates = state.users.filter((u) => !current.has(u.id));
  if (!candidates.length) return toast("Everyone is already in this group");

  const modal = openModal(`
    <h3>Add member</h3>
    <p class="sub">The group key will be wrapped for the new member on your device.</p>
    <div class="member-picker">
      ${candidates
        .map(
          (u) =>
            `<div class="pick" data-id="${u.id}">${avatarEl(u.username).outerHTML}<div class="body"><div class="name">${esc(u.username)}</div></div><span class="check">+</span></div>`
        )
        .join("")}
    </div>
    <div class="modal-actions"><button class="btn-ghost" data-close>Cancel</button></div>`);
  $("[data-close]", modal).addEventListener("click", () => modal.remove());
  $$(".pick", modal).forEach((pick) =>
    pick.addEventListener("click", async () => {
      const uid = Number(pick.dataset.id);
      try {
        const raw = state.groupKeysRaw[gid];
        const u = state.users.find((x) => x.id === uid);
        const w = await E2E.wrapGroupKeyForMember(raw, u.publicKey);
        const res = await Api.addMember(gid, { userId: uid, ...w });
        g.members = res.members;
        state.socket?.emit("group:join", { groupId: gid });
        toast("Member added", u.username);
        modal.remove();
        renderSidebar();
        openInfo();
      } catch (err) {
        toast("Could not add member", err.message, "error");
      }
    })
  );
}

async function removeMember(gid, userId) {
  try {
    const res = await Api.removeMember(gid, userId);
    const g = state.groups.find((x) => x.id === gid);
    if (g) g.members = res.members;
    renderSidebar();
    openInfo();
  } catch (err) {
    toast("Could not remove member", err.message, "error");
  }
}

async function leaveGroup(gid) {
  const g = state.groups.find((x) => x.id === gid);
  const isOwner = g?.createdBy === state.user.id;
  try {
    await Api.removeMember(gid, state.user.id);
    state.groups = state.groups.filter((x) => x.id !== gid);
    closeInfo();
    state.active = null;
    $("#chat-inner").classList.add("hidden");
    $("#chat-empty").classList.remove("hidden");
    renderSidebar();
    toast(isOwner ? "Group deleted" : "Left group");
  } catch (err) {
    toast("Action failed", err.message, "error");
  }
}

// ── Top bar buttons ──────────────────────────────────────────────────────────
$("#btn-new-group").addEventListener("click", newGroupDialog);
$("#empty-new-group").addEventListener("click", newGroupDialog);
$("#btn-apps").addEventListener("click", botApiDialog);

$("#btn-notify").addEventListener("click", async () => {
  try {
    await enablePush();
    $("#btn-notify").classList.add("active");
    toast("Notifications enabled", "You'll be alerted when offline.");
    Api.testPush().catch(() => {});
  } catch (err) {
    toast("Notifications", err.message, "error");
  }
});

$("#btn-logout").addEventListener("click", () => {
  state.socket?.disconnect();
  localStorage.removeItem("sc_token");
  localStorage.removeItem("sc_user");
  location.reload();
});

// ── Secure-context guard ─────────────────────────────────────────────────────
// Web Crypto (crypto.subtle), service workers and push only exist over HTTPS
// or on localhost. Fail with a helpful message instead of a cryptic crash.
function secureContextOk() {
  return window.isSecureContext && !!(window.crypto && window.crypto.subtle);
}

function showSecureContextNotice() {
  const card = document.querySelector(".auth-card");
  if (!card) return;
  card.innerHTML = `
    <h3 style="margin:0 0 10px">Secure context required</h3>
    <p class="muted" style="line-height:1.6;margin:0 0 6px">
      SecureChat's end-to-end encryption uses the browser Web Crypto API, which is only
      available over <b>HTTPS</b> or on <b>localhost</b>.
    </p>
    <p class="muted" style="line-height:1.6">
      You are on <code>${esc(location.origin)}</code>, so encryption and notifications are disabled.
    </p>
    <ul class="auth-features" style="margin:18px 0 0">
      <li><span>•</span> Open <b>http://localhost:5000</b> on this computer, or</li>
      <li><span>•</span> Run <b>start-https.bat</b> for a self-signed HTTPS server, or</li>
      <li><span>•</span> In Chrome, enable
        <code>chrome://flags/#unsafely-treat-insecure-origin-as-secure</code> for this origin.</li>
    </ul>`;
}

// ── Resume session ───────────────────────────────────────────────────────────
(async function init() {
  if (!secureContextOk()) {
    $("#auth-view").classList.remove("hidden");
    showSecureContextNotice();
    return;
  }
  const token = localStorage.getItem("sc_token");
  const userJson = localStorage.getItem("sc_user");
  if (token && userJson) {
    try {
      Api.setToken(token);
      const { user } = await Api.me();
      state.user = user;
      await boot();
      return;
    } catch {
      localStorage.removeItem("sc_token");
      localStorage.removeItem("sc_user");
    }
  }
  $("#auth-view").classList.remove("hidden");
})();

// ── Calls ────────────────────────────────────────────────────────────────────
initCalls({ getSocket: () => state.socket, getUser: () => state.user, toast });
function callActive(video) {
  if (state.active?.type !== "user") return;
  const peer = state.users.find((u) => u.id === state.active.id);
  if (peer) startCall(peer, video);
}
$("#btn-call-voice").addEventListener("click", () => callActive(false));
$("#btn-call-video").addEventListener("click", () => callActive(true));
