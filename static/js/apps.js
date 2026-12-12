// Apps & Games for SecureChat
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

let runnerCleanup = null;

function esc(s) { return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

function openApps() {
  $("#apps-view").classList.remove("hidden");
}
function closeApps() {
  $("#apps-view").classList.add("hidden");
}
function openRunner(title, launch) {
  $("#runner-title").textContent = title;
  const body = $("#runner-body");
  body.innerHTML = "";
  $("#app-runner").classList.remove("hidden");
  $("#apps-view").classList.add("hidden");
  if (runnerCleanup) { try { runnerCleanup(); } catch (e) {} runnerCleanup = null; }
  runnerCleanup = launch(body) || null;
}
function closeRunner() {
  if (runnerCleanup) { try { runnerCleanup(); } catch (e) {} runnerCleanup = null; }
  $("#runner-body").innerHTML = "";
  $("#app-runner").classList.add("hidden");
  $("#apps-view").classList.remove("hidden");
}

// ── Wire UI ──
function initAppsUI() {
  $("#btn-apps")?.addEventListener("click", openApps);
  $("#btn-apps-chat")?.addEventListener("click", openApps);
  $("#btn-apps-close")?.addEventListener("click", closeApps);
  $("#btn-runner-close")?.addEventListener("click", closeRunner);
  renderGrid();
}

function renderGrid() {
  const grid = $("#apps-grid");
  if (!grid) return;
  grid.innerHTML = "";
  APPS.forEach((a) => {
    const card = document.createElement("div");
    card.className = "app-card";
    card.innerHTML = `<div class="app-icon">${a.icon}</div><div class="app-name">${esc(a.name)}</div><div class="app-desc">${esc(a.desc)}</div>`;
    card.addEventListener("click", () => openRunner(a.name, a.launch));
    grid.appendChild(card);
  });
}

// ── Helpers for canvas games ──
function makeCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  c.className = "game-canvas";
  return c;
}
function gameShell(container, canvas, infoText, controls = []) {
  container.innerHTML = "";
  if (infoText) {
    const info = document.createElement("div");
    info.className = "game-info";
    info.textContent = infoText;
    container.appendChild(info);
  }
  container.appendChild(canvas);
  if (controls.length) {
    const row = document.createElement("div");
    row.className = "game-controls";
    controls.forEach((btn) => row.appendChild(btn));
    container.appendChild(row);
  }
  return container;
}

// ════════════════════════════════════════════════════════════════
// 1. Morse Code
// ════════════════════════════════════════════════════════════════
const MORSE = {
  A: ".-", B: "-...", C: "-.-.", D: "-..", E: ".", F: "..-.", G: "--.", H: "....",
  I: "..", J: ".---", K: "-.-", L: ".-..", M: "--", N: "-.", O: "---", P: ".--.",
  Q: "--.-", R: ".-.", S: "...", T: "-", U: "..-", V: "...-", W: ".--", X: "-..-",
  Y: "-.--", Z: "--..",
  "0": "-----", "1": ".----", "2": "..---", "3": "...--", "4": "....-", "5": ".....",
  "6": "-....", "7": "--...", "8": "---..", "9": "----.",
  ".": ".-.-.-", ",": "--..--", "?": "..--..", "!": "-.-.--", " ": "/",
};
const MORSE_REV = {};
for (const k in MORSE) MORSE_REV[MORSE[k]] = k;

function launchMorse(container) {
  container.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "morse-wrap";
  wrap.innerHTML = `
    <label class="muted" style="font-weight:600">Text</label>
    <textarea id="morse-text" placeholder="Type a message…"></textarea>
    <div class="row">
      <button class="primary" id="morse-enc">Text → Morse</button>
      <button id="morse-dec">Morse → Text</button>
      <button id="morse-clear">Clear</button>
    </div>
    <label class="muted" style="font-weight:600">Result</label>
    <div class="morse-result" id="morse-res"></div>
  `;
  container.appendChild(wrap);
  const text = wrap.querySelector("#morse-text");
  const res = wrap.querySelector("#morse-res");
  wrap.querySelector("#morse-enc").addEventListener("click", () => {
    const out = text.value.toUpperCase().split("").map((ch) => MORSE[ch] ?? ch).join(" ");
    res.textContent = out;
  });
  wrap.querySelector("#morse-dec").addEventListener("click", () => {
    const out = text.value.trim().split(/\s*\/\s*/).map((w) =>
      w.trim().split(/\s+/).map((c) => MORSE_REV[c] ?? "?").join("")
    ).join(" ");
    res.textContent = out;
  });
  wrap.querySelector("#morse-clear").addEventListener("click", () => { text.value = ""; res.textContent = ""; });
  return () => {};
}

// ════════════════════════════════════════════════════════════════
// 2. Snake
// ════════════════════════════════════════════════════════════════
function launchSnake(container) {
  const W = 400, H = 400, G = 20;
  const canvas = makeCanvas(W, H);
  const startBtn = document.createElement("button");
  startBtn.textContent = "Restart";
  let snake, dir, food, score, alive, timer, raf;
  function reset() {
    snake = [{ x: 10, y: 10 }, { x: 9, y: 10 }, { x: 8, y: 10 }];
    dir = { x: 1, y: 0 };
    placeFood();
    score = 0;
    alive = true;
    updateInfo();
  }
  function placeFood() {
    food = { x: Math.floor(Math.random() * (W / G)), y: Math.floor(Math.random() * (H / G)) };
    if (snake.some((s) => s.x === food.x && s.y === food.y)) placeFood();
  }
  function updateInfo() { info.textContent = `Score: ${score}  (Arrow keys / WASD)`; }
  const info = document.createElement("div");
  info.className = "game-info";
  gameShell(container, canvas, "", [startBtn]);
  // reorder: info above canvas
  container.insertBefore(info, canvas);
  const ctx = canvas.getContext("2d");
  function draw() {
    ctx.fillStyle = "#0a0e1a"; ctx.fillRect(0, 0, W, H);
    // grid
    ctx.strokeStyle = "rgba(255,255,255,0.04)";
    for (let i = 0; i <= W; i += G) { ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, H); ctx.stroke(); ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(W, i); ctx.stroke(); }
    // food
    ctx.fillStyle = "#ff6b6b"; ctx.beginPath(); ctx.arc(food.x * G + G / 2, food.y * G + G / 2, G / 2 - 2, 0, Math.PI * 2); ctx.fill();
    // snake
    snake.forEach((s, i) => {
      ctx.fillStyle = i === 0 ? "#22d3ee" : "#6d5efc";
      ctx.fillRect(s.x * G + 1, s.y * G + 1, G - 2, G - 2);
    });
    if (!alive) {
      ctx.fillStyle = "rgba(0,0,0,0.6)"; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#fff"; ctx.font = "bold 28px sans-serif"; ctx.textAlign = "center";
      ctx.fillText("Game Over", W / 2, H / 2 - 10);
      ctx.font = "16px sans-serif"; ctx.fillText(`Score: ${score}`, W / 2, H / 2 + 20);
    }
  }
  function step() {
    if (!alive) return;
    const head = { x: snake[0].x + dir.x, y: snake[0].y + dir.y };
    if (head.x < 0 || head.y < 0 || head.x >= W / G || head.y >= H / G || snake.some((s) => s.x === head.x && s.y === head.y)) {
      alive = false; updateInfo(); draw(); return;
    }
    snake.unshift(head);
    if (head.x === food.x && head.y === food.y) { score++; placeFood(); updateInfo(); }
    else snake.pop();
    draw();
  }
  function keyHandler(e) {
    const map = { ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 }, ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
      w: { x: 0, y: -1 }, s: { x: 0, y: 1 }, a: { x: -1, y: 0 }, d: { x: 1, y: 0 } };
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const nd = map[k];
    if (nd && (nd.x !== -dir.x || nd.y !== -dir.y)) { dir = nd; e.preventDefault(); }
  }
  window.addEventListener("keydown", keyHandler);
  // Touch controls (swipe)
  let sx = 0, sy = 0;
  function ts(e) { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }
  function te(e) {
    const dx = e.changedTouches[0].clientX - sx;
    const dy = e.changedTouches[0].clientY - sy;
    if (Math.abs(dx) > Math.abs(dy)) {
      if (dx > 20 && dir.x !== -1) dir = { x: 1, y: 0 };
      else if (dx < -20 && dir.x !== 1) dir = { x: -1, y: 0 };
    } else {
      if (dy > 20 && dir.y !== -1) dir = { x: 0, y: 1 };
      else if (dy < -20 && dir.y !== 1) dir = { x: 0, y: -1 };
    }
  }
  canvas.addEventListener("touchstart", ts, { passive: true });
  canvas.addEventListener("touchend", te, { passive: true });
  reset(); draw();
  timer = setInterval(step, 120);
  startBtn.addEventListener("click", () => { clearInterval(timer); reset(); draw(); timer = setInterval(step, 120); });
  return () => { clearInterval(timer); window.removeEventListener("keydown", keyHandler); canvas.removeEventListener("touchstart", ts); canvas.removeEventListener("touchend", te); };
}

// ════════════════════════════════════════════════════════════════
// 3. Flappy Bird
// ════════════════════════════════════════════════════════════════
function launchFlappy(container) {
  const W = 360, H = 480;
  const canvas = makeCanvas(W, H);
  const restartBtn = document.createElement("button");
  restartBtn.textContent = "Restart";
  let bird, pipes, score, alive, started, raf, gravity = 0.5, jump = -8;
  function reset() {
    bird = { x: 60, y: H / 2, v: 0 };
    pipes = [];
    score = 0; alive = true; started = false;
    updateInfo();
  }
  function updateInfo() { info.textContent = `Score: ${score}  (Space / Click to flap)`; }
  const info = document.createElement("div");
  info.className = "game-info";
  gameShell(container, canvas, "", [restartBtn]);
  container.insertBefore(info, canvas);
  const ctx = canvas.getContext("2d");
  function spawnPipe() {
    const gap = 130;
    const top = 60 + Math.random() * (H - gap - 120);
    pipes.push({ x: W, top, gap, passed: false });
  }
  let pipeTimer = 0;
  function update() {
    if (!started) { draw(); raf = requestAnimationFrame(update); return; }
    if (!alive) { draw(); return; }
    bird.v += gravity; bird.y += bird.v;
    pipeTimer++;
    if (pipeTimer > 90) { spawnPipe(); pipeTimer = 0; }
    pipes.forEach((p) => { p.x -= 2.5; });
    pipes = pipes.filter((p) => p.x > -60);
    // collision
    if (bird.y + 12 > H || bird.y - 12 < 0) alive = false;
    pipes.forEach((p) => {
      if (bird.x + 12 > p.x && bird.x - 12 < p.x + 50) {
        if (bird.y - 12 < p.top || bird.y + 12 > p.top + p.gap) alive = false;
      }
      if (!p.passed && p.x + 50 < bird.x) { p.passed = true; score++; updateInfo(); }
    });
    draw();
    if (alive) raf = requestAnimationFrame(update);
    else { draw(); }
  }
  function draw() {
    // sky
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, "#1e3a8a"); grad.addColorStop(1, "#0b0f1a");
    ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);
    // pipes
    pipes.forEach((p) => {
      ctx.fillStyle = "#34d399";
      ctx.fillRect(p.x, 0, 50, p.top);
      ctx.fillRect(p.x, p.top + p.gap, 50, H - p.top - p.gap);
      ctx.fillStyle = "#22c55e";
      ctx.fillRect(p.x - 3, p.top - 18, 56, 18);
      ctx.fillRect(p.x - 3, p.top + p.gap, 56, 18);
    });
    // bird
    ctx.fillStyle = "#fbbf24"; ctx.beginPath(); ctx.arc(bird.x, bird.y, 12, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#f59e0b"; ctx.beginPath(); ctx.arc(bird.x + 4, bird.y - 3, 3, 0, Math.PI * 2); ctx.fill();
    // ground
    ctx.fillStyle = "#1f2937"; ctx.fillRect(0, H - 20, W, 20);
    if (!started) {
      ctx.fillStyle = "rgba(0,0,0,0.5)"; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#fff"; ctx.font = "bold 22px sans-serif"; ctx.textAlign = "center";
      ctx.fillText("Click / Space to start", W / 2, H / 2);
    }
    if (!alive && started) {
      ctx.fillStyle = "rgba(0,0,0,0.6)"; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#fff"; ctx.font = "bold 26px sans-serif"; ctx.textAlign = "center";
      ctx.fillText("Game Over", W / 2, H / 2 - 10);
      ctx.font = "16px sans-serif"; ctx.fillText(`Score: ${score}`, W / 2, H / 2 + 20);
    }
  }
  function flap() {
    if (!alive) return;
    if (!started) { started = true; }
    bird.v = jump;
  }
  function keyHandler(e) {
    if (e.code === "Space") { flap(); e.preventDefault(); }
  }
  function clickHandler() { flap(); }
  window.addEventListener("keydown", keyHandler);
  canvas.addEventListener("click", clickHandler);
  canvas.addEventListener("touchstart", (e) => { flap(); e.preventDefault(); }, { passive: false });
  reset(); draw();
  raf = requestAnimationFrame(update);
  restartBtn.addEventListener("click", () => { cancelAnimationFrame(raf); reset(); draw(); raf = requestAnimationFrame(update); });
  return () => { cancelAnimationFrame(raf); window.removeEventListener("keydown", keyHandler); canvas.removeEventListener("click", clickHandler); };
}

// ════════════════════════════════════════════════════════════════
// 4. Tic-Tac-Toe
// ════════════════════════════════════════════════════════════════
function launchTTT(container) {
  container.innerHTML = "";
  const info = document.createElement("div");
  info.className = "game-info";
  info.textContent = "You are X. Click a cell.";
  const grid = document.createElement("div");
  grid.className = "ttt-grid";
  const restart = document.createElement("button");
  restart.textContent = "Restart";
  restart.className = "game-controls".includes("") ? "" : "";
  const wrap = document.createElement("div");
  wrap.style.display = "flex"; wrap.style.flexDirection = "column"; wrap.style.alignItems = "center"; wrap.style.gap = "12px";
  wrap.appendChild(info); wrap.appendChild(grid);
  const ctrl = document.createElement("div"); ctrl.className = "game-controls"; ctrl.appendChild(restart); wrap.appendChild(ctrl);
  container.appendChild(wrap);

  let board = Array(9).fill(null);
  let turn = "X", over = false;
  function checkWin(b) {
    const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
    for (const [a,c,d] of lines) if (b[a] && b[a] === b[c] && b[a] === b[d]) return b[a];
    return b.every(Boolean) ? "draw" : null;
  }
  function aiMove() {
    // simple: win if possible, block if needed, else center/corner/random
    const avail = board.map((v,i)=>v?null:i).filter(v=>v!==null);
    // try win
    for (const i of avail) { const t=[...board]; t[i]="O"; if (checkWin(t)==="O") { board[i]="O"; return; } }
    // block
    for (const i of avail) { const t=[...board]; t[i]="X"; if (checkWin(t)==="X") { board[i]="O"; return; } }
    if (avail.includes(4)) { board[4]="O"; return; }
    const corners = [0,2,6,8].filter(i=>avail.includes(i));
    if (corners.length) { board[corners[Math.floor(Math.random()*corners.length)]]="O"; return; }
    board[avail[Math.floor(Math.random()*avail.length)]] = "O";
  }
  function render() {
    grid.innerHTML = "";
    board.forEach((v, i) => {
      const cell = document.createElement("div");
      cell.className = "ttt-cell";
      cell.textContent = v || "";
      cell.addEventListener("click", () => {
        if (over || board[i] || turn !== "X") return;
        board[i] = "X"; turn = "O";
        const r = checkWin(board);
        if (r) { finish(r); return; }
        aiMove(); turn = "X";
        const r2 = checkWin(board);
        if (r2) finish(r2);
        render();
      });
      grid.appendChild(cell);
    });
  }
  function finish(r) {
    over = true;
    info.textContent = r === "draw" ? "Draw!" : (r === "X" ? "You win! 🎉" : "Computer wins!");
    render();
  }
  function reset() { board = Array(9).fill(null); turn = "X"; over = false; info.textContent = "You are X. Click a cell."; render(); }
  restart.addEventListener("click", reset);
  reset();
  return () => {};
}

// ════════════════════════════════════════════════════════════════
// 5. Memory Match
// ════════════════════════════════════════════════════════════════
function launchMemory(container) {
  container.innerHTML = "";
  const emojis = ["🍎","🍌","🍇","🍓","🍒","🥝","🍑","🍍"];
  const cards = [...emojis, ...emojis].sort(() => Math.random() - 0.5);
  const info = document.createElement("div");
  info.className = "game-info";
  info.textContent = "Find all pairs";
  const grid = document.createElement("div");
  grid.className = "mem-grid";
  const restart = document.createElement("button"); restart.textContent = "Restart";
  const ctrl = document.createElement("div"); ctrl.className = "game-controls"; ctrl.appendChild(restart);
  const wrap = document.createElement("div");
  wrap.style.display="flex";wrap.style.flexDirection="column";wrap.style.alignItems="center";wrap.style.gap="12px";
  wrap.appendChild(info); wrap.appendChild(grid); wrap.appendChild(ctrl);
  container.appendChild(wrap);

  let flipped = [], matched = new Set(), lock = false, moves = 0;
  function render() {
    grid.innerHTML = "";
    cards.forEach((e, i) => {
      const c = document.createElement("div");
      c.className = "mem-card";
      if (flipped.includes(i) || matched.has(i)) { c.classList.add("flipped"); c.textContent = e; }
      if (matched.has(i)) c.classList.add("matched");
      c.addEventListener("click", () => {
        if (lock || flipped.includes(i) || matched.has(i)) return;
        flipped.push(i); render();
        if (flipped.length === 2) {
          lock = true; moves++;
          setTimeout(() => {
            if (cards[flipped[0]] === cards[flipped[1]]) {
              matched.add(flipped[0]); matched.add(flipped[1]);
              if (matched.size === cards.length) info.textContent = `You won in ${moves} moves! 🎉`;
              else info.textContent = `Moves: ${moves}`;
            } else {
              info.textContent = `Moves: ${moves}`;
            }
            flipped = []; lock = false; render();
          }, 700);
        }
      });
      grid.appendChild(c);
    });
  }
  restart.addEventListener("click", () => { flipped=[]; matched=new Set(); lock=false; moves=0; info.textContent="Find all pairs"; render(); });
  render();
  return () => {};
}

// ════════════════════════════════════════════════════════════════
// 6. Breakout
// ════════════════════════════════════════════════════════════════
function launchBreakout(container) {
  const W = 480, H = 360;
  const canvas = makeCanvas(W, H);
  const restartBtn = document.createElement("button"); restartBtn.textContent = "Restart";
  const info = document.createElement("div"); info.className = "game-info";
  gameShell(container, canvas, "", [restartBtn]);
  container.insertBefore(info, canvas);
  const ctx = canvas.getContext("2d");
  let ball, paddle, bricks, score, lives, alive, raf, keys = {};
  function reset() {
    ball = { x: W/2, y: H-60, vx: 3, vy: -4, r: 7 };
    paddle = { x: W/2 - 50, y: H - 20, w: 100, h: 12 };
    bricks = [];
    for (let r = 0; r < 5; r++)
      for (let c = 0; c < 8; c++)
        bricks.push({ x: c*60+2, y: r*24+40, w: 56, h: 20, alive: true, color: ["#ff6b6b","#fbbf24","#34d399","#6d5efc","#22d3ee"][r] });
    score = 0; lives = 3; alive = true; updateInfo();
  }
  function updateInfo() { info.textContent = `Score: ${score}  Lives: ${lives}  (Mouse/Arrow keys)`; }
  function update() {
    if (!alive) return;
    // paddle
    if (keys.ArrowLeft) paddle.x -= 6;
    if (keys.ArrowRight) paddle.x += 6;
    paddle.x = Math.max(0, Math.min(W - paddle.w, paddle.x));
    // ball
    ball.x += ball.vx; ball.y += ball.vy;
    if (ball.x - ball.r < 0 || ball.x + ball.r > W) ball.vx *= -1;
    if (ball.y - ball.r < 0) ball.vy *= -1;
    if (ball.y + ball.r > H) { lives--; if (lives <= 0) { alive = false; } else { ball.x = W/2; ball.y = H-60; ball.vx = 3; ball.vy = -4; } updateInfo(); }
    // paddle collision
    if (ball.y + ball.r > paddle.y && ball.x > paddle.x && ball.x < paddle.x + paddle.w && ball.vy > 0) {
      ball.vy *= -1;
      ball.vx = (ball.x - (paddle.x + paddle.w/2)) * 0.12;
    }
    // bricks
    bricks.forEach((b) => {
      if (!b.alive) return;
      if (ball.x + ball.r > b.x && ball.x - ball.r < b.x + b.w && ball.y + ball.r > b.y && ball.y - ball.r < b.y + b.h) {
        b.alive = false; ball.vy *= -1; score += 10; updateInfo();
      }
    });
    if (bricks.every((b) => !b.alive)) { alive = false; info.textContent = `You win! Score: ${score}`; }
    draw();
    if (alive) raf = requestAnimationFrame(update);
  }
  function draw() {
    ctx.fillStyle = "#0a0e1a"; ctx.fillRect(0, 0, W, H);
    bricks.forEach((b) => {
      if (!b.alive) return;
      ctx.fillStyle = b.color; ctx.fillRect(b.x, b.y, b.w, b.h);
      ctx.strokeStyle = "rgba(0,0,0,0.3)"; ctx.strokeRect(b.x, b.y, b.w, b.h);
    });
    ctx.fillStyle = "#22d3ee"; ctx.fillRect(paddle.x, paddle.y, paddle.w, paddle.h);
    ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(ball.x, ball.y, ball.r, 0, Math.PI*2); ctx.fill();
    if (!alive && lives <= 0) {
      ctx.fillStyle = "rgba(0,0,0,0.6)"; ctx.fillRect(0,0,W,H);
      ctx.fillStyle="#fff"; ctx.font="bold 26px sans-serif"; ctx.textAlign="center";
      ctx.fillText("Game Over", W/2, H/2);
    }
  }
  function keyDown(e) { keys[e.key] = true; }
  function keyUp(e) { keys[e.key] = false; }
  function mouseMove(e) {
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) * (W / rect.width);
    paddle.x = x - paddle.w/2;
    paddle.x = Math.max(0, Math.min(W - paddle.w, paddle.x));
  }
  window.addEventListener("keydown", keyDown);
  window.addEventListener("keyup", keyUp);
  canvas.addEventListener("mousemove", mouseMove);
  function touchMove(e) { e.preventDefault(); const rect = canvas.getBoundingClientRect(); const x = (e.touches[0].clientX - rect.left) * (W / rect.width); paddle.x = x - paddle.w/2; paddle.x = Math.max(0, Math.min(W - paddle.w, paddle.x)); }
  canvas.addEventListener("touchmove", touchMove, { passive: false });
  canvas.addEventListener("touchstart", touchMove, { passive: false });
  reset(); raf = requestAnimationFrame(update);
  restartBtn.addEventListener("click", () => { cancelAnimationFrame(raf); reset(); raf = requestAnimationFrame(update); });
  return () => { cancelAnimationFrame(raf); window.removeEventListener("keydown", keyDown); window.removeEventListener("keyup", keyUp); canvas.removeEventListener("mousemove", mouseMove); canvas.removeEventListener("touchmove", touchMove); canvas.removeEventListener("touchstart", touchMove); };
}

// ════════════════════════════════════════════════════════════════
// 7. Pong
// ════════════════════════════════════════════════════════════════
function launchPong(container) {
  const W = 480, H = 320;
  const canvas = makeCanvas(W, H);
  const restartBtn = document.createElement("button"); restartBtn.textContent = "Restart";
  const info = document.createElement("div"); info.className = "game-info";
  gameShell(container, canvas, "", [restartBtn]);
  container.insertBefore(info, canvas);
  const ctx = canvas.getContext("2d");
  let p1, p2, ball, score1, score2, raf, keys = {};
  function reset() {
    p1 = { x: 10, y: H/2 - 40, w: 12, h: 80, v: 0 };
    p2 = { x: W - 22, y: H/2 - 40, w: 12, h: 80, v: 0 };
    ball = { x: W/2, y: H/2, vx: 4, vy: 3, r: 7 };
    score1 = 0; score2 = 0; updateInfo();
  }
  function updateInfo() { info.textContent = `You: ${score1}  CPU: ${score2}  (W/S or Arrow keys)`; }
  function update() {
    // player
    if (keys.w || keys.ArrowUp) p1.y -= 5;
    if (keys.s || keys.ArrowDown) p1.y += 5;
    p1.y = Math.max(0, Math.min(H - p1.h, p1.y));
    // cpu
    const target = ball.y - p2.h/2;
    if (p2.y < target) p2.y += 3.5; else if (p2.y > target) p2.y -= 3.5;
    p2.y = Math.max(0, Math.min(H - p2.h, p2.y));
    // ball
    ball.x += ball.vx; ball.y += ball.vy;
    if (ball.y - ball.r < 0 || ball.y + ball.r > H) ball.vy *= -1;
    // collisions
    if (ball.x - ball.r < p1.x + p1.w && ball.y > p1.y && ball.y < p1.y + p1.h && ball.vx < 0) { ball.vx *= -1.05; ball.vy += (ball.y - (p1.y + p1.h/2)) * 0.05; }
    if (ball.x + ball.r > p2.x && ball.y > p2.y && ball.y < p2.y + p2.h && ball.vx > 0) { ball.vx *= -1.05; ball.vy += (ball.y - (p2.y + p2.h/2)) * 0.05; }
    if (ball.x < 0) { score2++; resetBall(); updateInfo(); }
    if (ball.x > W) { score1++; resetBall(); updateInfo(); }
    draw();
    raf = requestAnimationFrame(update);
  }
  function resetBall() { ball.x = W/2; ball.y = H/2; ball.vx = (Math.random() > 0.5 ? 1 : -1) * 4; ball.vy = (Math.random() - 0.5) * 6; }
  function draw() {
    ctx.fillStyle = "#0a0e1a"; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(255,255,255,0.15)"; ctx.setLineDash([6, 8]);
    ctx.beginPath(); ctx.moveTo(W/2, 0); ctx.lineTo(W/2, H); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = "#fff"; ctx.fillRect(p1.x, p1.y, p1.w, p1.h); ctx.fillRect(p2.x, p2.y, p2.w, p2.h);
    ctx.beginPath(); ctx.arc(ball.x, ball.y, ball.r, 0, Math.PI*2); ctx.fill();
    ctx.font = "bold 24px sans-serif"; ctx.textAlign = "center";
    ctx.fillText(score1, W/2 - 40, 30); ctx.fillText(score2, W/2 + 40, 30);
  }
  function keyDown(e) { keys[e.key] = true; if (["ArrowUp","ArrowDown","w","s"].includes(e.key)) e.preventDefault(); }
  function keyUp(e) { keys[e.key] = false; }
  window.addEventListener("keydown", keyDown);
  window.addEventListener("keyup", keyUp);
  // Touch controls
  function pongTouch(e) { e.preventDefault(); const rect = canvas.getBoundingClientRect(); const y = (e.touches[0].clientY - rect.top) * (H / rect.height); p1.y = y - p1.h/2; p1.y = Math.max(0, Math.min(H - p1.h, p1.y)); }
  canvas.addEventListener("touchmove", pongTouch, { passive: false });
  canvas.addEventListener("touchstart", pongTouch, { passive: false });
  reset(); raf = requestAnimationFrame(update);
  restartBtn.addEventListener("click", () => { cancelAnimationFrame(raf); reset(); raf = requestAnimationFrame(update); });
  return () => { cancelAnimationFrame(raf); window.removeEventListener("keydown", keyDown); window.removeEventListener("keyup", keyUp); canvas.removeEventListener("touchmove", pongTouch); canvas.removeEventListener("touchstart", pongTouch); };
}

// ════════════════════════════════════════════════════════════════
// 8. Snakes & Ladders (DOM board)
// ════════════════════════════════════════════════════════════════
function launchSnakesLadders(container) {
  container.innerHTML = "";
  const snakes = { 16: 6, 47: 26, 49: 11, 56: 53, 62: 19, 64: 60, 87: 24, 93: 73, 95: 75, 98: 78 };
  const ladders = { 1: 38, 4: 14, 9: 31, 21: 42, 28: 84, 36: 44, 51: 67, 71: 91, 80: 100 };
  let pos = [0, 0]; // 0 = off board (start), 1..100
  let turn = 0;
  const info = document.createElement("div"); info.className = "game-info";
  const board = document.createElement("div");
  board.style.display = "grid"; board.style.gridTemplateColumns = "repeat(10, 34px)"; board.style.gap = "3px";
  board.style.justifyContent = "center";
  const btn = document.createElement("button"); btn.textContent = "Roll Dice 🎲";
  const ctrl = document.createElement("div"); ctrl.className = "game-controls"; ctrl.appendChild(btn);
  const wrap = document.createElement("div");
  wrap.style.display="flex";wrap.style.flexDirection="column";wrap.style.alignItems="center";wrap.style.gap="12px";
  wrap.appendChild(info); wrap.appendChild(board); wrap.appendChild(ctrl);
  container.appendChild(wrap);

  function cellColor(n) {
    if (snakes[n]) return "rgba(255,107,107,0.25)";
    if (ladders[n]) return "rgba(52,211,153,0.25)";
    return "rgba(255,255,255,0.05)";
  }
  function renderBoard() {
    board.innerHTML = "";
    // board goes 100 at top-left? We'll render 100..1 rows
    for (let row = 9; row >= 0; row--) {
      const cells = [];
      for (let c = 0; c < 10; c++) {
        let n;
        if (row % 2 === 0) n = row * 10 + c + 1; // left-to-right on even rows from bottom? We'll just use row*10+c+1
        else n = row * 10 + (9 - c) + 1;
        cells.push(n);
      }
      cells.forEach((n) => {
        const cell = document.createElement("div");
        cell.style.width = "34px"; cell.style.height = "34px"; cell.style.borderRadius = "6px";
        cell.style.background = cellColor(n); cell.style.border = "1px solid var(--border)";
        cell.style.fontSize = "10px"; cell.style.display = "flex"; cell.style.alignItems = "center";
        cell.style.justifyContent = "center"; cell.style.position = "relative"; cell.style.color = "var(--muted)";
        cell.textContent = n;
        // tokens
        const toks = [];
        pos.forEach((p, i) => { if (p === n) toks.push(i === 0 ? "🔴" : "🔵"); });
        if (toks.length) {
          const t = document.createElement("div");
          t.style.position = "absolute"; t.style.fontSize = "14px"; t.textContent = toks.join("");
          cell.appendChild(t);
        }
        board.appendChild(cell);
      });
    }
  }
  function roll() {
    const dice = 1 + Math.floor(Math.random() * 6);
    let p = pos[turn] + dice;
    if (p > 100) p = pos[turn]; // must land exactly? we'll allow bounce? Standard: need exact 100. We'll require exact-ish: if overshoot, stay
    // Actually standard: must land exactly on 100. If overshoot, no move.
    if (pos[turn] + dice > 100) {
      info.textContent = `Player ${turn + 1} rolled ${dice} — need exact roll to finish. Turn passes.`;
      turn = 1 - turn; renderBoard(); return;
    }
    p = pos[turn] + dice;
    if (snakes[p]) p = snakes[p];
    if (ladders[p]) p = ladders[p];
    pos[turn] = p;
    if (p === 100) {
      info.textContent = `Player ${turn + 1} rolled ${dice} and wins! 🎉`;
      btn.disabled = true;
    } else {
      info.textContent = `Player ${turn + 1} rolled ${dice} → ${p}. ${turn === 0 ? "Blue" : "Red"}'s turn.`;
      turn = 1 - turn;
    }
    renderBoard();
  }
  btn.addEventListener("click", roll);
  info.textContent = "Red's turn. Roll the dice!";
  renderBoard();
  return () => {};
}

// ════════════════════════════════════════════════════════════════
// 9. Ludo (simplified race)
// ════════════════════════════════════════════════════════════════
function launchLudo(container) {
  container.innerHTML = "";
  const TRACK = 30;
  const info = document.createElement("div"); info.className = "game-info";
  const track = document.createElement("div");
  track.style.display = "grid"; track.style.gridTemplateColumns = "repeat(10, 34px)"; track.style.gap = "3px"; track.style.justifyContent = "center";
  const btn = document.createElement("button"); btn.textContent = "Roll Dice 🎲";
  const ctrl = document.createElement("div"); ctrl.className = "game-controls"; ctrl.appendChild(btn);
  const wrap = document.createElement("div");
  wrap.style.display="flex";wrap.style.flexDirection="column";wrap.style.alignItems="center";wrap.style.gap="12px";
  wrap.appendChild(info); wrap.appendChild(track); wrap.appendChild(ctrl);
  container.appendChild(wrap);

  let pos = [0, 0]; // 0..TRACK, TRACK = finish
  let turn = 0;
  function render() {
    track.innerHTML = "";
    for (let i = 0; i <= TRACK; i++) {
      const cell = document.createElement("div");
      cell.style.width = "34px"; cell.style.height = "34px"; cell.style.borderRadius = "6px";
      cell.style.background = i === TRACK ? "rgba(52,211,153,0.3)" : "rgba(255,255,255,0.05)";
      cell.style.border = "1px solid var(--border)"; cell.style.fontSize = "10px";
      cell.style.display = "flex"; cell.style.alignItems = "center"; cell.style.justifyContent = "center";
      cell.style.position = "relative"; cell.style.color = "var(--muted)";
      cell.textContent = i === 0 ? "START" : (i === TRACK ? "FINISH" : i);
      const toks = [];
      pos.forEach((p, idx) => { if (p === i) toks.push(idx === 0 ? "🔴" : "🔵"); });
      if (toks.length) { const t = document.createElement("div"); t.style.position="absolute"; t.style.fontSize="14px"; t.textContent=toks.join(""); cell.appendChild(t); }
      track.appendChild(cell);
    }
  }
  function roll() {
    const dice = 1 + Math.floor(Math.random() * 6);
    let p = pos[turn] + dice;
    // capture: if land on opponent, send them to start
    if (p <= TRACK) {
      if (p === pos[1 - turn] && p !== 0) { pos[1 - turn] = 0; info.textContent = `Player ${turn+1} rolled ${dice} and captured! Opponent sent to start.`; }
      else info.textContent = `Player ${turn+1} rolled ${dice} → ${p}.`;
      pos[turn] = p;
      if (p === TRACK) { info.textContent = `Player ${turn+1} wins! 🎉`; btn.disabled = true; }
    } else {
      info.textContent = `Player ${turn+1} rolled ${dice} — overshoot, stay.`;
    }
    turn = 1 - turn;
    if (!btn.disabled) info.textContent += `  ${turn === 0 ? "Red" : "Blue"}'s turn.`;
    render();
  }
  btn.addEventListener("click", roll);
  info.textContent = "Red's turn. Roll the dice!";
  render();
  return () => {};
}

// ════════════════════════════════════════════════════════════════
// 10. Pac-Man (simplified)
// ════════════════════════════════════════════════════════════════
function launchPacman(container) {
  const W = 420, H = 420;
  const canvas = makeCanvas(W, H);
  const restartBtn = document.createElement("button"); restartBtn.textContent = "Restart";
  const info = document.createElement("div"); info.className = "game-info";
  gameShell(container, canvas, "", [restartBtn]);
  container.insertBefore(info, canvas);
  const ctx = canvas.getContext("2d");
  const G = 30;
  const cols = W / G, rows = H / G;
  // maze: 1 = wall, 0 = path with pellet
  const maze = [
    "11111111111111",
    "10000000000001",
    "10111011101101",
    "10000010100001",
    "10111010101101",
    "10000000000001",
    "10111011101101",
    "10000010000001",
    "10111011101101",
    "10000000000001",
    "10111011101101",
    "10000000000001",
    "10111011101101",
    "10000000000001",
  ];
  // ensure dimensions
  let pellets = [];
  let pacman, ghost, score, alive, raf, keys = {}, dir = { x: 0, y: 0 }, nextDir = { x: 0, y: 0 };
  function isWall(cx, cy) {
    if (cy < 0 || cy >= rows || cx < 0 || cx >= cols) return true;
    return maze[cy][cx] === "1";
  }
  function reset() {
    pacman = { x: 1, y: 1 };
    ghost = { x: cols - 2, y: rows - 2, dx: -1, dy: 0 };
    pellets = [];
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < cols; x++)
        if (maze[y][x] === "0") pellets.push({ x, y });
    score = 0; alive = true; dir = { x: 0, y: 0 }; nextDir = { x: 0, y: 0 };
    updateInfo();
  }
  function updateInfo() { info.textContent = `Score: ${score}  Pellets left: ${pellets.length}  (Arrow keys)`; }
  let moveTimer = 0;
  function update() {
    if (!alive) { draw(); return; }
    // input direction change
    // try nextDir
    // move pacman every 8 frames
    moveTimer++;
    if (moveTimer >= 6) {
      moveTimer = 0;
      // apply nextDir if possible
      const nx = pacman.x + nextDir.x, ny = pacman.y + nextDir.y;
      if (!isWall(nx, ny)) { dir = { ...nextDir }; }
      const px = pacman.x + dir.x, py = pacman.y + dir.y;
      if (!isWall(px, py)) { pacman.x = px; pacman.y = py; }
      // eat pellet
      const idx = pellets.findIndex((p) => p.x === pacman.x && p.y === pacman.y);
      if (idx >= 0) { pellets.splice(idx, 1); score += 10; updateInfo(); }
      // ghost move (simple chase)
      // move ghost toward pacman
      const gx = ghost.x, gy = ghost.y;
      const options = [{x:1,y:0},{x:-1,y:0},{x:0,y:1},{x:0,y:-1}].filter((d) => !isWall(gx + d.x, gy + d.y));
      // pick option minimizing distance to pacman
      let best = options[0], bestD = Infinity;
      options.forEach((d) => {
        const nx2 = gx + d.x, ny2 = gy + d.y;
        const dd = Math.abs(nx2 - pacman.x) + Math.abs(ny2 - pacman.y);
        if (dd < bestD) { bestD = dd; best = d; }
      });
      if (best) { ghost.x += best.x; ghost.y += best.y; }
      // collision
      if (ghost.x === pacman.x && ghost.y === pacman.y) { alive = false; }
      if (pellets.length === 0) { alive = false; info.textContent = `You win! Score: ${score}`; }
    }
    draw();
    if (alive) raf = requestAnimationFrame(update);
  }
  function draw() {
    ctx.fillStyle = "#0a0e1a"; ctx.fillRect(0, 0, W, H);
    // walls
    for (let y = 0; y < rows; y++)
      for (let x = 0; x < cols; x++) {
        if (maze[y][x] === "1") {
          ctx.fillStyle = "#1e3a8a"; ctx.fillRect(x * G, y * G, G, G);
          ctx.strokeStyle = "#3b82f6"; ctx.strokeRect(x * G + 1, y * G + 1, G - 2, G - 2);
        }
      }
    // pellets
    ctx.fillStyle = "#fbbf24";
    pellets.forEach((p) => { ctx.beginPath(); ctx.arc(p.x * G + G/2, p.y * G + G/2, 3, 0, Math.PI*2); ctx.fill(); });
    // pacman
    ctx.fillStyle = "#fde047";
    ctx.beginPath(); ctx.arc(pacman.x * G + G/2, pacman.y * G + G/2, G/2 - 2, 0.25 * Math.PI, 1.75 * Math.PI); ctx.lineTo(pacman.x * G + G/2, pacman.y * G + G/2); ctx.fill();
    // ghost
    ctx.fillStyle = "#ef4444";
    ctx.beginPath(); ctx.arc(ghost.x * G + G/2, ghost.y * G + G/2, G/2 - 2, Math.PI, 0); ctx.lineTo(ghost.x * G + G - 2, ghost.y * G + G/2 + 6); ctx.lineTo(ghost.x * G + 2, ghost.y * G + G/2 + 6); ctx.fill();
    if (!alive && pellets.length > 0) {
      ctx.fillStyle = "rgba(0,0,0,0.6)"; ctx.fillRect(0,0,W,H);
      ctx.fillStyle = "#fff"; ctx.font = "bold 24px sans-serif"; ctx.textAlign = "center";
      ctx.fillText("Game Over", W/2, H/2);
    }
  }
  function keyDown(e) {
    const map = { ArrowUp: {x:0,y:-1}, ArrowDown: {x:0,y:1}, ArrowLeft: {x:-1,y:0}, ArrowRight: {x:1,y:0} };
    if (map[e.key]) { nextDir = map[e.key]; e.preventDefault(); }
  }
  window.addEventListener("keydown", keyDown);
  // Touch controls (swipe)
  let px0 = 0, py0 = 0;
  function pts(e) { px0 = e.touches[0].clientX; py0 = e.touches[0].clientY; }
  function pte(e) {
    const dx = e.changedTouches[0].clientX - px0;
    const dy = e.changedTouches[0].clientY - py0;
    if (Math.abs(dx) > Math.abs(dy)) {
      nextDir = dx > 0 ? { x: 1, y: 0 } : { x: -1, y: 0 };
    } else {
      nextDir = dy > 0 ? { x: 0, y: 1 } : { x: 0, y: -1 };
    }
  }
  canvas.addEventListener("touchstart", pts, { passive: true });
  canvas.addEventListener("touchend", pte, { passive: true });
  reset(); raf = requestAnimationFrame(update);
  restartBtn.addEventListener("click", () => { cancelAnimationFrame(raf); reset(); raf = requestAnimationFrame(update); });
  return () => { cancelAnimationFrame(raf); window.removeEventListener("keydown", keyDown); canvas.removeEventListener("touchstart", pts); canvas.removeEventListener("touchend", pte); };
}

// ════════════════════════════════════════════════════════════════
// App catalog
// ════════════════════════════════════════════════════════════════
const APPS = [
  { id: "morse", name: "Morse Code", desc: "Encode & decode text to Morse code", icon: "🔤", launch: launchMorse },
  { id: "snake", name: "Snake", desc: "Classic snake — eat apples, don't crash", icon: "🐍", launch: launchSnake },
  { id: "flappy", name: "Flappy Bird", desc: "Tap to flap, avoid the pipes", icon: "🐦", launch: launchFlappy },
  { id: "ttt", name: "Tic-Tac-Toe", desc: "You vs computer", icon: "❌", launch: launchTTT },
  { id: "memory", name: "Memory Match", desc: "Flip cards, find all pairs", icon: "🧠", launch: launchMemory },
  { id: "breakout", name: "Breakout", desc: "Smash all the bricks", icon: "🧱", launch: launchBreakout },
  { id: "pong", name: "Pong", desc: "You vs CPU", icon: "🏓", launch: launchPong },
  { id: "snl", name: "Snakes & Ladders", desc: "Roll the dice, climb & slide", icon: "🪜", launch: launchSnakesLadders },
  { id: "ludo", name: "Ludo (Race)", desc: "Roll, race, capture", icon: "🎲", launch: launchLudo },
  { id: "pacman", name: "Pac-Man", desc: "Eat pellets, dodge the ghost", icon: "👻", launch: launchPacman },
];

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initAppsUI);
} else {
  initAppsUI();
}