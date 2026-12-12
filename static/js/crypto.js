// End-to-end encryption using the Web Crypto API.
// - Identity: ECDH P-256 key pair (private key never leaves the device)
// - 1:1 messages: static-static ECDH -> HKDF -> AES-256-GCM
// - Group messages: random AES-256 group key, ECIES-wrapped per member
const te = new TextEncoder();
const td = new TextDecoder();

const HKDF_SALT = te.encode("securechat-hkdf-salt-v1");
const INFO_MSG = te.encode("securechat-e2e-v1");
const INFO_GROUP = te.encode("securechat-group-key-v1");

export function b64url(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(str) {
  let s = (str || "").replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function rand(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

// ── Identity ────────────────────────────────────────────────────────────────
export async function generateIdentity() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  );
  const pubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { privateKey: pair.privateKey, publicRaw: b64url(pubRaw) };
}

async function importPublic(rawB64) {
  return crypto.subtle.importKey(
    "raw",
    fromB64url(rawB64),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
}

async function deriveAes(privateKey, peerPublicKey, info) {
  const bits = await crypto.subtle.deriveBits(
    { name: "ECDH", public: peerPublicKey },
    privateKey,
    256
  );
  const hkdf = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function conversationKey(peerPublicRawB64, privateKey) {
  return deriveAes(privateKey, await importPublic(peerPublicRawB64), INFO_MSG);
}

export async function encryptWithKey(aesKey, plaintext) {
  const iv = rand(12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aesKey, te.encode(plaintext));
  return { ciphertext: b64url(new Uint8Array(ct)), iv: b64url(iv) };
}

export async function decryptWithKey(aesKey, ciphertextB64, ivB64) {
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromB64url(ivB64) },
    aesKey,
    fromB64url(ciphertextB64)
  );
  return td.decode(pt);
}

// ── Group keys (ECIES wrapping) ──────────────────────────────────────────────
export async function generateGroupKey() {
  const raw = rand(32);
  const key = await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
  return { key, raw };
}

export async function wrapGroupKeyForMember(groupRaw, memberPublicRawB64) {
  const eph = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  );
  const ephRaw = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
  const aes = await deriveAes(eph.privateKey, await importPublic(memberPublicRawB64), INFO_GROUP);
  const iv = rand(12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, groupRaw);
  return {
    wrappedKey: b64url(new Uint8Array(ct)),
    ephemeralPublic: b64url(ephRaw),
    iv: b64url(iv),
  };
}

export async function unwrapGroupKey(wrappedKeyB64, ephemeralPublicB64, ivB64, myPrivateKey) {
  const aes = await deriveAes(myPrivateKey, await importPublic(ephemeralPublicB64), INFO_GROUP);
  const raw = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromB64url(ivB64) },
      aes,
      fromB64url(wrappedKeyB64)
    )
  );
  const key = await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
  return { key, raw };
}

// ── Local key vault (IndexedDB) ──────────────────────────────────────────────
const DB_NAME = "securechat-vault";
const STORE = "identity";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveIdentity(userId, identity) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(
      { privateKey: identity.privateKey, publicRaw: identity.publicRaw },
      "id:" + userId
    );
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadIdentity(userId) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get("id:" + userId);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}
