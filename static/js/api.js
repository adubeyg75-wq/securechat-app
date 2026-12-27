// Thin REST client. All endpoints return { ok, ... } JSON.
export const Api = {
  token: null,
  setToken(t) {
    this.token = t;
  },
  async req(path, { method = "GET", body } = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.token) headers["Authorization"] = "Bearer " + this.token;
    const res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let data = {};
    try {
      data = await res.json();
    } catch {
      /* non-JSON (e.g. 500 page) */
    }
    if (!res.ok) {
      const err = new Error(data.error || "Request failed (" + res.status + ")");
      err.status = res.status;
      throw err;
    }
    return data;
  },
  register: (username, password, publicKey) =>
    Api.req("/api/auth/register", { method: "POST", body: { username, password, publicKey } }),
  login: (username, password) =>
    Api.req("/api/auth/login", { method: "POST", body: { username, password } }),
  me: () => Api.req("/api/auth/me"),
  setKeys: (publicKey) => Api.req("/api/auth/keys", { method: "POST", body: { publicKey } }),
  users: () => Api.req("/api/users"),
  conversation: (peer, { after = 0, before = 0, limit = 200 } = {}) =>
    Api.req(`/api/messages/conversation?peer=${peer}&after=${after}&before=${before}&limit=${limit}`),
  sendMessage: (payload) => Api.req("/api/messages/send", { method: "POST", body: payload }),
  sendBotMessage: (peer, text, clientMsgId) =>
    Api.req("/api/messages/bot-send", { method: "POST", body: { peer, text, clientMsgId } }),
  createBot: (name, description = "") =>
    Api.req("/api/bot/create", { method: "POST", body: { name, description } }),
  myBots: () => Api.req("/api/bot/mine"),
  rotateBotToken: (id) => Api.req(`/api/bot/${id}/token`, { method: "POST" }),
  markRead: (peer) => Api.req("/api/messages/read", { method: "POST", body: { peer } }),
  updates: (after = 0, gafter = 0) =>
    Api.req(`/api/messages/updates?after=${after}&gafter=${gafter}`),
  groups: () => Api.req("/api/groups"),
  createGroup: (payload) => Api.req("/api/groups", { method: "POST", body: payload }),
  groupKey: (id) => Api.req(`/api/groups/${id}/key`),
  groupMessages: (id, { after = 0, before = 0, limit = 200 } = {}) =>
    Api.req(`/api/groups/${id}/messages?after=${after}&before=${before}&limit=${limit}`),
  addMember: (id, payload) => Api.req(`/api/groups/${id}/members`, { method: "POST", body: payload }),
  removeMember: (id, userId) =>
    Api.req(`/api/groups/${id}/members/${userId}`, { method: "DELETE" }),
  iceServers: () => Api.req("/api/calls/ice"),
  pushKey: () => Api.req("/api/push/key"),
  subscribePush: (sub) => Api.req("/api/push/subscribe", { method: "POST", body: sub }),
  unsubscribePush: (endpoint) =>
    Api.req("/api/push/unsubscribe", { method: "POST", body: { endpoint } }),
  testPush: () => Api.req("/api/push/test", { method: "POST" }),
};
