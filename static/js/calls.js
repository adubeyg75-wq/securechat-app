// 1:1 voice & video calls over WebRTC.
// Media flows peer-to-peer (or via TURN relay) and is encrypted by WebRTC
// itself (DTLS-SRTP). The server only relays signaling (SDP + ICE).
import { Api } from "./api.js";

const RING_TIMEOUT_MS = 45000;

let ctx = null; // { getSocket, getUser, toast }
let iceCache = null;
let call = null; // active call state

const $ = (sel, root = document) => root.querySelector(sel);

// ── UI ─────────────────────────────────────────────────────────────────────
function buildOverlay() {
  if ($("#call-overlay")) return;
  const o = document.createElement("div");
  o.id = "call-overlay";
  o.className = "call-overlay hidden";
  o.innerHTML = `
    <video id="call-remote-video" class="call-remote" autoplay playsinline></video>
    <audio id="call-remote-audio" autoplay></audio>
    <video id="call-local-video" class="call-local hidden" autoplay playsinline muted></video>
    <div class="call-info">
      <div class="call-avatar" id="call-avatar">?</div>
      <div class="call-name" id="call-name"></div>
      <div class="call-status" id="call-status"></div>
    </div>
    <div class="call-controls">
      <button type="button" class="call-btn" id="call-mute" title="Mute">🎤</button>
      <button type="button" class="call-btn" id="call-cam" title="Camera">📷</button>
      <button type="button" class="call-btn accept hidden" id="call-accept" title="Accept">📞</button>
      <button type="button" class="call-btn hangup" id="call-hangup" title="End call">✕</button>
    </div>`;
  document.body.appendChild(o);
  $("#call-hangup").addEventListener("click", () => (call?.state === "incoming" ? reject() : hangup("ended")));
  $("#call-accept").addEventListener("click", accept);
  $("#call-mute").addEventListener("click", toggleMute);
  $("#call-cam").addEventListener("click", toggleCam);
}

function showOverlay(name, status, { incoming = false, video = false } = {}) {
  const o = $("#call-overlay");
  o.classList.remove("hidden");
  o.classList.toggle("video", video);
  $("#call-name").textContent = name || "Unknown";
  $("#call-avatar").textContent = (name || "?").slice(0, 1).toUpperCase();
  setStatus(status);
  $("#call-accept").classList.toggle("hidden", !incoming);
  $("#call-mute").classList.toggle("hidden", incoming);
  $("#call-cam").classList.toggle("hidden", incoming || !video);
}

function setStatus(text) {
  const el = $("#call-status");
  if (el) el.textContent = text;
}

function hideOverlay() {
  const o = $("#call-overlay");
  if (!o) return;
  o.classList.add("hidden");
  o.classList.remove("video", "connected");
  ["#call-remote-video", "#call-local-video", "#call-remote-audio"].forEach((s) => ($(s).srcObject = null));
  $("#call-local-video").classList.add("hidden");
  $("#call-mute").classList.remove("off");
  $("#call-cam").classList.remove("off");
}

// Simple ringtone with WebAudio (no audio files needed).
let ringTimer = null;
function startRing() {
  stopRing();
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const beep = () => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.frequency.value = 480;
      gain.gain.value = 0.08;
      osc.connect(gain).connect(ac.destination);
      osc.start();
      osc.stop(ac.currentTime + 0.4);
    };
    beep();
    ringTimer = { id: setInterval(beep, 1500), ac };
  } catch {
    /* autoplay blocked: silent ring */
  }
}
function stopRing() {
  if (!ringTimer) return;
  clearInterval(ringTimer.id);
  ringTimer.ac.close().catch(() => {});
  ringTimer = null;
}

// ── WebRTC helpers ───────────────────────────────────────────────────────────
async function getIceServers() {
  if (iceCache && iceCache.exp > Date.now()) return iceCache.servers;
  try {
    const res = await Api.iceServers();
    iceCache = { servers: res.iceServers, exp: Date.now() + 30 * 60 * 1000 };
    return res.iceServers;
  } catch {
    return [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];
  }
}

async function getMedia(video) {
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: video ? { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" } : false,
  });
}

async function createPeer() {
  const pc = new RTCPeerConnection({ iceServers: await getIceServers() });
  pc.onicecandidate = (e) => {
    if (e.candidate && call) ctx.getSocket()?.emit("call:ice", { peer: call.peerId, candidate: e.candidate });
  };
  pc.ontrack = (e) => {
    const stream = e.streams[0];
    if (!stream) return;
    $("#call-remote-audio").srcObject = stream;
    if (call?.video) $("#call-remote-video").srcObject = stream;
  };
  pc.onconnectionstatechange = () => {
    if (!call) return;
    const s = pc.connectionState;
    if (s === "connected") {
      call.state = "active";
      call.startedAt = call.startedAt || Date.now();
      $("#call-overlay").classList.add("connected");
      tickTimer();
    } else if (s === "disconnected") {
      setStatus("Reconnecting…");
    } else if (s === "failed") {
      ctx.toast("Call failed", "Couldn't connect. A TURN server may be needed on this network.", "error");
      hangup("failed");
    }
  };
  return pc;
}

function attachLocal(stream) {
  stream.getTracks().forEach((t) => call.pc.addTrack(t, stream));
  if (call.video) {
    const lv = $("#call-local-video");
    lv.srcObject = stream;
    lv.classList.remove("hidden");
  }
}

async function flushIce() {
  for (const c of call.pendingIce.splice(0)) {
    await call.pc.addIceCandidate(c).catch(() => {});
  }
}

function tickTimer() {
  if (!call || call.state !== "active") return;
  const s = Math.floor((Date.now() - call.startedAt) / 1000);
  setStatus(`${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`);
  call.timer = setTimeout(tickTimer, 1000);
}

function cleanup() {
  stopRing();
  if (!call) return;
  clearTimeout(call.ringTimeout);
  clearTimeout(call.timer);
  call.local?.getTracks().forEach((t) => t.stop());
  try {
    call.pc?.close();
  } catch {}
  call = null;
  hideOverlay();
}

// ── Actions ──────────────────────────────────────────────────────────────────
function mediaErrorText(err, video) {
  const kind = video ? "Camera/microphone" : "Microphone";
  switch (err?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Permission denied. Allow microphone/camera access in your browser settings and try again.";
    case "NotFoundError":
      return video
        ? "No camera (or microphone) found on this device. Try a voice call instead."
        : "No microphone found on this device. Check that a microphone is plugged in and enabled.";
    case "OverconstrainedError":
      return `${kind} doesn't support the requested settings. Try a voice call or another device.`;
    case "NotReadableError":
    case "AbortError":
      return `${kind} couldn't start — it may be used by another app (like Zoom or Teams). Close it and retry.`;
    default:
      return err?.message || `${kind} access failed.`;
  }
}

export async function startCall(peer, video = false) {
  if (call) return ctx.toast("Already in a call");
  if (!navigator.mediaDevices?.getUserMedia) return ctx.toast("Calls not supported", "This browser can't access the microphone.", "error");
  const socket = ctx.getSocket();
  if (!socket?.connected) return ctx.toast("Offline", "Can't call while disconnected.", "error");

  call = { peerId: peer.id, peerName: peer.username, video, state: "outgoing", pendingIce: [] };
  showOverlay(peer.username, "Calling…", { video });
  try {
    call.local = await getMedia(video);
    call.pc = await createPeer();
    attachLocal(call.local);
    const offer = await call.pc.createOffer();
    await call.pc.setLocalDescription(offer);
    socket.emit("call:offer", { peer: peer.id, sdp: call.pc.localDescription, callType: video ? "video" : "voice" });
    call.ringTimeout = setTimeout(() => {
      if (call?.state === "outgoing") {
        ctx.toast("No answer", `${peer.username} didn't pick up.`);
        hangup("no-answer");
      }
    }, RING_TIMEOUT_MS);
  } catch (err) {
    ctx.toast("Call failed", mediaErrorText(err, video), "error");
    hangup("error");
  }
}

async function accept() {
  if (!call || call.state !== "incoming") return;
  stopRing();
  clearTimeout(call.ringTimeout);
  call.state = "connecting";
  showOverlay(call.peerName, "Connecting…", { video: call.video });
  try {
    call.local = await getMedia(call.video);
    call.pc = await createPeer();
    attachLocal(call.local);
    await call.pc.setRemoteDescription(call.offer);
    await flushIce();
    const answer = await call.pc.createAnswer();
    await call.pc.setLocalDescription(answer);
    ctx.getSocket()?.emit("call:answer", { peer: call.peerId, sdp: call.pc.localDescription });
  } catch (err) {
    ctx.toast("Call failed", mediaErrorText(err, call?.video), "error");
    hangup("error");
  }
}

function reject() {
  if (!call) return;
  ctx.getSocket()?.emit("call:reject", { peer: call.peerId });
  cleanup();
}

export function hangup(reason = "ended") {
  if (!call) return;
  ctx.getSocket()?.emit("call:end", { peer: call.peerId, reason });
  cleanup();
}

function toggleMute() {
  const track = call?.local?.getAudioTracks()[0];
  if (!track) return;
  track.enabled = !track.enabled;
  $("#call-mute").classList.toggle("off", !track.enabled);
}

function toggleCam() {
  const track = call?.local?.getVideoTracks()[0];
  if (!track) return;
  track.enabled = !track.enabled;
  $("#call-cam").classList.toggle("off", !track.enabled);
}

// ── Socket wiring ────────────────────────────────────────────────────────────
export function bindCallSocket(socket) {
  socket.on("call:incoming", ({ callerId, callerUsername, sdp, callType }) => {
    if (call) {
      // Busy: auto-reject the second caller.
      socket.emit("call:reject", { peer: callerId });
      return;
    }
    call = {
      peerId: callerId,
      peerName: callerUsername,
      video: callType === "video",
      state: "incoming",
      offer: sdp,
      pendingIce: [],
    };
    showOverlay(callerUsername, call.video ? "Incoming video call" : "Incoming voice call", { incoming: true, video: call.video });
    startRing();
    if (document.hidden && "Notification" in window && Notification.permission === "granted") {
      try {
        new Notification("Incoming call", { body: `${callerUsername} is calling you` });
      } catch {}
    }
    call.ringTimeout = setTimeout(() => call?.state === "incoming" && reject(), RING_TIMEOUT_MS);
  });

  socket.on("call:accepted", async ({ calleeId, sdp }) => {
    if (!call || call.peerId !== calleeId || call.state !== "outgoing") return;
    clearTimeout(call.ringTimeout);
    call.state = "connecting";
    setStatus("Connecting…");
    await call.pc.setRemoteDescription(sdp).catch(() => hangup("error"));
    await flushIce();
  });

  socket.on("call:ice", async ({ userId, candidate }) => {
    if (!call || call.peerId !== userId || !candidate) return;
    if (call.pc?.remoteDescription) await call.pc.addIceCandidate(candidate).catch(() => {});
    else call.pendingIce.push(candidate);
  });

  socket.on("call:rejected", ({ userId }) => {
    if (!call || call.peerId !== userId) return;
    ctx.toast("Call declined", `${call.peerName} is busy or declined.`);
    cleanup();
  });

  socket.on("call:ended", ({ userId }) => {
    if (!call || call.peerId !== userId) return;
    if (call.state === "incoming") ctx.toast("Missed call", `from ${call.peerName}`);
    cleanup();
  });

  window.addEventListener("beforeunload", () => hangup("left"));
}

export function initCalls(options) {
  ctx = options;
  buildOverlay();
}
