const adsEnabled = false;
const guestNames = ["Guest", "Player", "Gamer"];
const routes = {
  "/play-with-computer": "offline",
  "/multiplayer-tic-tac-toe": "online",
  "/tic-tac-toe-online": "home"
};

const state = {
  user: null,
  guest: loadGuest(),
  mode: "home",
  board: Array(9).fill(""),
  current: "X",
  human: "X",
  opponent: "Computer",
  timer: 15,
  timerId: null,
  pointsId: null,
  pollId: null,
  active: false,
  earnedSeconds: 0,
  onlineGame: null
};

const $ = (selector) => document.querySelector(selector);
const app = $("#app");

function loadGuest() {
  const stored = localStorage.getItem("ttt_guest");
  if (stored) return JSON.parse(stored);
  const username = `${guestNames[Math.floor(Math.random() * guestNames.length)]}_${Math.floor(10 + Math.random() * 890)}`;
  const guest = { username, points: 0 };
  localStorage.setItem("ttt_guest", JSON.stringify(guest));
  return guest;
}

function saveGuest() {
  localStorage.setItem("ttt_guest", JSON.stringify(state.guest));
}

function profile() {
  return state.user || state.guest;
}

function setPoints(points) {
  if (state.user) state.user.points = points;
  else {
    state.guest.points = points;
    saveGuest();
  }
  renderHeader();
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

async function syncPoints(amount) {
  if (!amount) return;
  if (!state.user) return setPoints(profile().points + amount);
  const data = await api("/api/points", { amount });
  state.user = data.user;
  renderHeader();
}

function renderHeader() {
  $("#pointsDisplay").textContent = `Points: ${profile().points || 0}`;
  $("#usernameDisplay").textContent = profile().username;
  $("#authButton").textContent = state.user ? "Logout" : "Login";
  $("#authButton").onclick = state.user ? logout : () => navigate("/login");
}

function navigate(path) {
  history.pushState(null, "", path);
  render();
}

function routeMode() {
  if (location.pathname === "/login") return "login";
  if (location.pathname === "/signup") return "signup";
  if (location.pathname === "/privacy") return "privacy";
  if (location.pathname === "/terms") return "terms";
  return routes[location.pathname] || "home";
}

function adSlot(id) {
  return `<div id="${id}" class="ad">${adsEnabled ? "" : "Ad placeholder"}</div>`;
}

function renderHome() {
  stopGameLoops();
  app.innerHTML = `
    <section class="hero">
      ${adSlot("ad-top")}
      <div class="hero-copy">
        <h1>Play Tic Tac Toe online for free</h1>
        <p class="lede">Challenge players or AI. Fast and simple timepass game. Earn +1 point per second while playing.</p>
      </div>
      <div class="actions">
        <button class="button" id="playOnline">Play Online</button>
        <button class="button secondary" id="playOffline">Play Offline</button>
        ${state.user ? "" : '<button class="button warn" id="loginReminder">Login to sync points</button>'}
      </div>
      ${adSlot("ad-bottom")}
    </section>
  `;
  $("#playOnline").onclick = () => navigate("/multiplayer-tic-tac-toe");
  $("#playOffline").onclick = () => navigate("/play-with-computer");
  const reminder = $("#loginReminder");
  if (reminder) reminder.onclick = () => navigate("/login");
}

function renderAuth(type) {
  stopGameLoops();
  const signup = type === "signup";
  app.innerHTML = `
    <section class="screen panel">
      <h1>${signup ? "Sign Up" : "Login"}</h1>
      <form class="form" id="authForm">
        ${signup ? '<label class="field"><span>Username</span><input name="username" autocomplete="username" required></label>' : ""}
        <label class="field"><span>Email</span><input name="email" type="email" autocomplete="email" required></label>
        <label class="field"><span>Password</span><input name="password" type="password" autocomplete="${signup ? "new-password" : "current-password"}" required></label>
        ${signup ? '<label class="field"><span>Confirm Password</span><input name="confirmPassword" type="password" autocomplete="new-password" required></label>' : ""}
        <div class="error" id="formError"></div>
        <button class="button" type="submit">${signup ? "Create Account" : "Login"}</button>
        <button class="link-button" type="button" id="switchAuth">${signup ? "Go to Login" : "Go to Signup"}</button>
      </form>
    </section>
  `;
  $("#switchAuth").onclick = () => navigate(signup ? "/login" : "/signup");
  $("#authForm").onsubmit = async (event) => {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.target));
    form.guestPoints = state.guest.points || 0;
    try {
      const data = await api(signup ? "/api/signup" : "/api/login", form);
      state.user = data.user;
      state.guest.points = 0;
      saveGuest();
      renderHeader();
      navigate("/");
    } catch (error) {
      $("#formError").textContent = error.message;
    }
  };
}

async function logout() {
  await api("/api/logout", {});
  state.user = null;
  renderHeader();
  navigate("/");
}

function renderModePicker() {
  app.innerHTML = `
    <section class="screen panel">
      <h1>Play Offline</h1>
      <label class="field"><span>Difficulty</span>
        <select id="difficulty">
          <option value="easy">Easy</option>
          <option value="normal" selected>Normal</option>
          <option value="hard">Hard</option>
        </select>
      </label>
      <label class="field"><span>Points to use for first move</span><input id="bid" type="number" min="0" max="${profile().points || 0}" value="0"></label>
      <div class="actions">
        <button class="button" id="startOffline">Start Game</button>
        <button class="button secondary" id="home">Home</button>
      </div>
    </section>
  `;
  $("#startOffline").onclick = () => startOffline($("#difficulty").value, Number($("#bid").value || 0));
  $("#home").onclick = () => navigate("/");
}

function renderOnlineStart() {
  app.innerHTML = `
    <section class="screen panel">
      <h1>Play Online</h1>
      <p class="lede">Searching runs for 3-5 seconds. If no player is available, an AI opponent joins.</p>
      <label class="field"><span>Points to use for first move</span><input id="bid" type="number" min="0" max="${profile().points || 0}" value="0"></label>
      <div class="status" id="status"></div>
      <div class="actions">
        <button class="button" id="findMatch">Find Match</button>
        <button class="button secondary" id="home">Home</button>
      </div>
    </section>
  `;
  $("#findMatch").onclick = startOnline;
  $("#home").onclick = () => navigate("/");
}

function startOffline(difficulty, bid) {
  const aiBid = bid > 0 ? Math.floor(5 + Math.random() * 6) : 0;
  const humanFirst = bid > aiBid || (bid === aiBid && Math.random() > 0.5);
  state.mode = "offline";
  state.difficulty = difficulty;
  state.board = Array(9).fill("");
  state.human = humanFirst ? "X" : "O";
  state.current = "X";
  state.opponent = "Computer";
  state.bids = { you: bid, opponent: aiBid };
  renderGame();
  startGameLoops();
  if (state.current !== state.human) setTimeout(aiTurn, 800);
}

function startOnline() {
  const bid = Number($("#bid").value || 0);
  $("#status").textContent = "Searching...";
  api("/api/match", { username: profile().username, bid })
    .then((data) => {
      if (data.status === "game") return applyOnlineState(data.game);
      pollMatch(data.playerId, bid);
    })
    .catch((error) => $("#status").textContent = error.message);
}

function pollMatch(playerId, bid) {
  clearInterval(state.pollId);
  state.pollId = setInterval(async () => {
    const res = await fetch(`/api/match/status/${playerId}`);
    const data = await res.json();
    if (data.status === "game") {
      clearInterval(state.pollId);
      applyOnlineState(data.game);
    }
    if (data.status === "fallback") {
      clearInterval(state.pollId);
      startFallback(data.username, bid);
    }
  }, 700);
}

function startFallback(username, bid) {
  const aiBid = bid > 0 ? Math.floor(5 + Math.random() * 6) : 0;
  state.mode = "fallback";
  state.difficulty = "normal";
  state.board = Array(9).fill("");
  state.human = bid > aiBid || (bid === aiBid && Math.random() > 0.5) ? "X" : "O";
  state.current = "X";
  state.opponent = username;
  state.bids = { you: bid, opponent: aiBid };
  renderGame("AI opponent joined.");
  startGameLoops();
  if (state.current !== state.human) setTimeout(aiTurn, 1200 + Math.random() * 1800);
}

function applyOnlineState(data) {
  const me = data.players.find((p) => p.id === data.playerId);
  const other = data.players.find((p) => p.id !== data.playerId);
  state.mode = "online";
  state.onlineGame = data;
  state.board = data.board;
  state.human = me.mark;
  state.current = data.players[data.turn].mark;
  state.opponent = other.username;
  state.bids = { you: me.bid, opponent: other.bid };
  state.timer = data.timeLeft;
  renderGame(data.message);
  startPointsOnly();
  if (data.finished) return onlineResult(data);
  pollGame(data.id, data.playerId);
}

function pollGame(gameId, playerId) {
  clearInterval(state.pollId);
  state.pollId = setInterval(async () => {
    const res = await fetch(`/api/game/${gameId}`, { headers: { "X-Player-Id": playerId } });
    const data = await res.json();
    if (data.game) applyOnlineState(data.game);
  }, 800);
}

function onlineResult(game) {
  clearInterval(state.pollId);
  const raw = game.result;
  const outcome = raw === "draw" ? "draw" : raw === state.human ? "win" : "lose";
  state.board = game.board;
  finish(outcome);
}

function renderGame(message = "") {
  app.innerHTML = `
    <section class="screen">
      <div class="game-head">
        <h2>${profile().username} vs ${state.opponent}</h2>
        <div class="status" id="turnStatus">${turnText()}</div>
        <div class="status" id="timer">Time Left: ${state.timer}s</div>
        <div class="status" id="message">${message}</div>
      </div>
      <div class="board" id="board">
        ${state.board.map((mark, index) => `<button class="cell ${mark.toLowerCase()}" data-index="${index}" ${mark ? "disabled" : ""}>${mark}</button>`).join("")}
      </div>
      <div class="meta-grid">
        <div class="meta"><strong>Points Used</strong>You: ${state.bids?.you || 0} | Opponent: ${state.bids?.opponent || 0}</div>
        <div class="meta"><strong>Active Bonus</strong>+1/sec</div>
      </div>
      <div class="actions">
        <button class="button secondary" id="restart">Restart</button>
        <button class="button secondary" id="home">Home</button>
      </div>
    </section>
  `;
  $("#board").onclick = (event) => {
    const cell = event.target.closest(".cell");
    if (cell) humanMove(Number(cell.dataset.index));
  };
  $("#restart").onclick = () => state.mode === "online" ? navigate("/multiplayer-tic-tac-toe") : renderModePicker();
  $("#home").onclick = () => navigate("/");
}

function turnText() {
  return state.current === state.human ? `Your turn: ${state.human}` : `${state.opponent}'s turn`;
}

function humanMove(index) {
  if (state.board[index] || state.current !== state.human) return;
  if (state.mode === "online") return api("/api/game/move", { gameId: state.onlineGame.id, playerId: state.onlineGame.playerId, index }).then((data) => applyOnlineState(data.game));
  state.board[index] = state.human;
  afterMove();
}

function afterMove(message = "") {
  const result = evaluate();
  if (result) return finish(result);
  state.current = state.current === "X" ? "O" : "X";
  renderGame(message);
  resetTurnTimer();
  if (state.current !== state.human) setTimeout(aiTurn, state.mode === "fallback" ? 1000 + Math.random() * 2000 : 650);
}

function aiTurn() {
  if (state.current === state.human || evaluate()) return;
  const mark = state.current;
  const move = chooseMove(mark, state.difficulty, state.mode === "fallback");
  state.board[move] = mark;
  afterMove();
}

function chooseMove(mark, difficulty, sloppy = false) {
  const empty = state.board.map((v, i) => v ? null : i).filter((v) => v !== null);
  if (sloppy && Math.random() < 0.22) return empty[Math.floor(Math.random() * empty.length)];
  if (difficulty === "easy") return empty[Math.floor(Math.random() * empty.length)];
  if (difficulty === "hard") return minimaxBest(mark);
  return tacticalMove(mark) ?? empty[Math.floor(Math.random() * empty.length)];
}

function tacticalMove(mark) {
  const other = mark === "X" ? "O" : "X";
  return findLineMove(mark) ?? findLineMove(other) ?? (state.board[4] ? null : 4);
}

function findLineMove(mark) {
  return lines().map((line) => {
    const values = line.map((i) => state.board[i]);
    return values.filter((v) => v === mark).length === 2 && values.includes("") ? line[values.indexOf("")] : null;
  }).find((v) => v !== null);
}

function minimaxBest(mark) {
  let best = -Infinity;
  let move = null;
  state.board.forEach((cell, index) => {
    if (!cell) {
      state.board[index] = mark;
      const score = minimax(mark, false);
      state.board[index] = "";
      if (score > best) {
        best = score;
        move = index;
      }
    }
  });
  return move;
}

function minimax(ai, maximizing) {
  const result = evaluateRaw();
  if (result) return result === "draw" ? 0 : result === ai ? 10 : -10;
  const mark = maximizing ? ai : (ai === "X" ? "O" : "X");
  const scores = [];
  state.board.forEach((cell, index) => {
    if (!cell) {
      state.board[index] = mark;
      scores.push(minimax(ai, !maximizing));
      state.board[index] = "";
    }
  });
  return maximizing ? Math.max(...scores) : Math.min(...scores);
}

function lines() {
  return [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
}

function evaluateRaw() {
  for (const [a, b, c] of lines()) {
    if (state.board[a] && state.board[a] === state.board[b] && state.board[a] === state.board[c]) return state.board[a];
  }
  return state.board.every(Boolean) ? "draw" : "";
}

function evaluate() {
  const raw = evaluateRaw();
  if (!raw) return "";
  if (raw === "draw") return "draw";
  return raw === state.human ? "win" : "lose";
}

function startGameLoops() {
  stopGameLoops();
  state.active = true;
  state.timer = 15;
  startPointsOnly();
  resetTurnTimer();
}

function startPointsOnly() {
  if (state.pointsId) clearInterval(state.pointsId);
  state.pointsId = setInterval(() => {
    if (document.visibilityState === "visible" && state.active) {
      state.earnedSeconds += 1;
      syncPoints(1);
    }
  }, 1000);
}

function resetTurnTimer() {
  clearInterval(state.timerId);
  state.timer = 15;
  state.timerId = setInterval(() => {
    state.timer -= 1;
    const timer = $("#timer");
    if (timer) timer.textContent = `Time Left: ${state.timer}s`;
    if (state.timer <= 0) autoMove();
  }, 1000);
}

function autoMove() {
  if (state.mode === "online") return;
  const move = [4, 0, 2, 6, 8, 1, 3, 5, 7].find((index) => !state.board[index]);
  if (move === undefined) return;
  state.board[move] = state.current;
  afterMove("Time's up! Auto move played.");
}

function stopGameLoops() {
  state.active = false;
  clearInterval(state.timerId);
  clearInterval(state.pointsId);
  clearInterval(state.pollId);
}

async function finish(result) {
  stopGameLoops();
  const bonus = result === "win" ? 20 : result === "draw" ? 5 : 0;
  await syncPoints(bonus);
  app.innerHTML = `
    <section class="screen panel">
      <h1>${result === "win" ? "Win" : result === "lose" ? "Lose" : "Draw"}</h1>
      <p class="lede">Points earned: +${bonus}</p>
      <p class="lede">Updated total: ${profile().points}</p>
      <div class="actions">
        <button class="button" id="again">Play Again</button>
        <button class="button secondary" id="home">Home</button>
      </div>
    </section>
  `;
  $("#again").onclick = () => navigate(state.mode === "online" ? "/multiplayer-tic-tac-toe" : "/play-with-computer");
  $("#home").onclick = () => navigate("/");
}

function renderLegal(type) {
  stopGameLoops();
  app.innerHTML = `
    <section class="panel legal">
      <h1>${type === "privacy" ? "Privacy Policy" : "Terms & Conditions"}</h1>
      <p>We store account username, email, hashed password, points, basic gameplay stats, and session cookies needed to keep you logged in.</p>
      <p>Guest progress is stored in localStorage on this device. If you log in, guest points are transferred to your account.</p>
      <p>Ad placeholders are present for future advertising, but ads are disabled and no ad scripts are loaded in this phase.</p>
      <p>Gameplay points are awarded only while the game screen is active and for completed game results.</p>
    </section>
  `;
}

async function boot() {
  try {
    const data = await api("/api/me");
    state.user = data.user;
  } catch {}
  renderHeader();
  render();
}

function render() {
  const mode = routeMode();
  if (mode === "login" || mode === "signup") return renderAuth(mode);
  if (mode === "privacy" || mode === "terms") return renderLegal(mode);
  if (mode === "offline") return renderModePicker();
  if (mode === "online") return renderOnlineStart();
  renderHome();
}

window.addEventListener("popstate", render);
boot();
