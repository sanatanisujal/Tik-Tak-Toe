import base64
import hashlib
import hmac
import http.cookies
import json
import mimetypes
import os
import random
import re
import secrets
import threading
import time
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).parent
PUBLIC = ROOT / "public"
DATA = ROOT / "data"
DB_FILE = DATA / "db.json"
PORT = int(os.environ.get("PORT", "4173"))
COOKIE = "ttt_session"
TURN_SECONDS = 15

lock = threading.Lock()
waiting = None
games = {}


def ensure_db():
    DATA.mkdir(exist_ok=True)
    if not DB_FILE.exists():
        DB_FILE.write_text(json.dumps({"users": [], "sessions": {}}, indent=2), encoding="utf-8")


def read_db():
    ensure_db()
    return json.loads(DB_FILE.read_text(encoding="utf-8"))


def write_db(db):
    DB_FILE.write_text(json.dumps(db, indent=2), encoding="utf-8")


def new_id():
    return secrets.token_hex(18)


def hash_password(password, salt=None):
    salt = salt or secrets.token_hex(16)
    digest = hashlib.scrypt(password.encode(), salt=salt.encode(), n=16384, r=8, p=1, dklen=64)
    return f"{salt}:{digest.hex()}"


def verify_password(password, stored):
    salt, original = stored.split(":", 1)
    trial = hash_password(password, salt).split(":", 1)[1]
    return hmac.compare_digest(original, trial)


def public_user(user):
    if not user:
        return None
    return {
        "id": user["id"],
        "username": user["username"],
        "email": user["email"],
        "points": user["points"],
        "stats": user.get("stats", {"wins": 0, "losses": 0, "draws": 0, "games": 0}),
    }


def lines():
    return ((0, 1, 2), (3, 4, 5), (6, 7, 8), (0, 3, 6), (1, 4, 7), (2, 5, 8), (0, 4, 8), (2, 4, 6))


def winner(board):
    for a, b, c in lines():
        if board[a] and board[a] == board[b] == board[c]:
            return board[a]
    return "draw" if all(board) else ""


def low_move(board):
    for index in (4, 0, 2, 6, 8, 1, 3, 5, 7):
        if not board[index]:
            return index
    return None


def touch_timer(game):
    if game.get("finished"):
        return
    elapsed = int(time.time() - game["turnStarted"])
    if elapsed >= TURN_SECONDS:
        index = low_move(game["board"])
        if index is not None:
            mark = game["players"][game["turn"]]["mark"]
            game["board"][index] = mark
            game["message"] = "Time's up! Auto move played."
            after_move(game)
    else:
        game["timeLeft"] = TURN_SECONDS - elapsed


def after_move(game):
    result = winner(game["board"])
    if result:
        game["finished"] = True
        game["result"] = result
        game["timeLeft"] = 0
        return
    game["turn"] = 1 - game["turn"]
    game["turnStarted"] = time.time()
    game["timeLeft"] = TURN_SECONDS


def serialize_game(game, player_id):
    touch_timer(game)
    return {
        "id": game["id"],
        "playerId": player_id,
        "board": game["board"],
        "turn": game["turn"],
        "players": game["players"],
        "timeLeft": game["timeLeft"],
        "message": game.get("message", ""),
        "finished": game.get("finished", False),
        "result": game.get("result", ""),
    }


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        print("%s - %s" % (self.address_string(), fmt % args))

    def read_json(self):
        length = int(self.headers.get("content-length", "0"))
        if not length:
            return {}
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def send_json(self, status, body, headers=None):
        payload = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(payload)

    def cookies(self):
        cookie = http.cookies.SimpleCookie(self.headers.get("Cookie", ""))
        return {key: morsel.value for key, morsel in cookie.items()}

    def auth_user(self):
        token = self.cookies().get(COOKIE)
        if not token:
            return None
        db = read_db()
        user_id = db["sessions"].get(token)
        return next((user for user in db["users"] if user["id"] == user_id), None)

    def set_session(self, user_id):
        db = read_db()
        token = new_id()
        db["sessions"][token] = user_id
        write_db(db)
        return {"Set-Cookie": f"{COOKIE}={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000"}

    def clear_session(self):
        token = self.cookies().get(COOKIE)
        db = read_db()
        if token in db["sessions"]:
            del db["sessions"][token]
            write_db(db)
        return {"Set-Cookie": f"{COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"}

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/me":
            return self.send_json(200, {"user": public_user(self.auth_user()), "adsEnabled": False})
        if path.startswith("/api/match/status/"):
            return self.match_status(path.rsplit("/", 1)[1])
        if path.startswith("/api/game/"):
            return self.game_state(path.rsplit("/", 1)[1])
        self.static(path)

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/signup":
            return self.signup()
        if path == "/api/login":
            return self.login()
        if path == "/api/logout":
            return self.send_json(200, {"ok": True}, self.clear_session())
        if path == "/api/points":
            return self.points()
        if path == "/api/match":
            return self.match_join()
        if path == "/api/game/move":
            return self.game_move()
        self.send_json(404, {"error": "Not found."})

    def signup(self):
        body = self.read_json()
        username = str(body.get("username", "")).strip()
        email = str(body.get("email", "")).strip().lower()
        password = str(body.get("password", ""))
        if not re.match(r"^[A-Za-z0-9_]{3,18}$", username):
            return self.send_json(400, {"error": "Username must be 3-18 letters, numbers, or underscores."})
        if not re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", email):
            return self.send_json(400, {"error": "Enter a valid email."})
        if len(password) < 6:
            return self.send_json(400, {"error": "Password must be at least 6 characters."})
        if password != body.get("confirmPassword"):
            return self.send_json(400, {"error": "Passwords do not match."})
        db = read_db()
        if any(user["email"] == email for user in db["users"]):
            return self.send_json(409, {"error": "Email is already registered."})
        guest_points = max(0, int(body.get("guestPoints") or 0))
        user = {"id": new_id(), "username": username, "email": email, "passwordHash": hash_password(password), "points": guest_points, "stats": {"wins": 0, "losses": 0, "draws": 0, "games": 0}}
        db["users"].append(user)
        write_db(db)
        self.send_json(201, {"user": public_user(user)}, self.set_session(user["id"]))

    def login(self):
        body = self.read_json()
        email = str(body.get("email", "")).strip().lower()
        db = read_db()
        user = next((item for item in db["users"] if item["email"] == email), None)
        if not user or not verify_password(str(body.get("password", "")), user["passwordHash"]):
            return self.send_json(401, {"error": "Invalid email or password."})
        user["points"] += max(0, int(body.get("guestPoints") or 0))
        write_db(db)
        self.send_json(200, {"user": public_user(user)}, self.set_session(user["id"]))

    def points(self):
        user = self.auth_user()
        if not user:
            return self.send_json(401, {"error": "Login required."})
        amount = max(0, min(30, int(self.read_json().get("amount") or 0)))
        db = read_db()
        fresh = next(item for item in db["users"] if item["id"] == user["id"])
        fresh["points"] += amount
        write_db(db)
        self.send_json(200, {"user": public_user(fresh)})

    def match_join(self):
        global waiting
        body = self.read_json()
        player = {"id": new_id(), "username": str(body.get("username") or "Guest"), "bid": max(0, int(body.get("bid") or 0)), "mark": ""}
        with lock:
            if waiting:
                other = waiting
                waiting = None
                players = [other, player]
                first = 0 if other["bid"] > player["bid"] else 1 if player["bid"] > other["bid"] else random.randint(0, 1)
                players[first]["mark"] = "X"
                players[1 - first]["mark"] = "O"
                game = {"id": new_id(), "players": players, "board": [""] * 9, "turn": first, "turnStarted": time.time(), "timeLeft": TURN_SECONDS, "finished": False, "message": "Player found."}
                games[game["id"]] = game
                return self.send_json(200, {"status": "game", "game": serialize_game(game, player["id"])})
            waiting = {**player, "waitingSince": time.time()}
            self.send_json(200, {"status": "waiting", "playerId": player["id"]})

    def match_status(self, player_id):
        global waiting
        with lock:
            for game in games.values():
                if any(player["id"] == player_id for player in game["players"]):
                    return self.send_json(200, {"status": "game", "game": serialize_game(game, player_id)})
            if waiting and waiting["id"] == player_id and time.time() - waiting["waitingSince"] >= 5:
                waiting = None
                return self.send_json(200, {"status": "fallback", "username": f"AI_{random.randint(100, 999)}"})
        self.send_json(200, {"status": "waiting"})

    def game_state(self, game_id):
        player_id = self.headers.get("X-Player-Id", "")
        game = games.get(game_id)
        if not game:
            return self.send_json(404, {"error": "Game not found."})
        self.send_json(200, {"game": serialize_game(game, player_id)})

    def game_move(self):
        body = self.read_json()
        game = games.get(str(body.get("gameId", "")))
        player_id = str(body.get("playerId", ""))
        index = int(body.get("index", -1))
        if not game:
            return self.send_json(404, {"error": "Game not found."})
        touch_timer(game)
        current = game["players"][game["turn"]]
        if game.get("finished") or current["id"] != player_id or index < 0 or index > 8 or game["board"][index]:
            return self.send_json(400, {"error": "Invalid move."})
        game["board"][index] = current["mark"]
        game["message"] = ""
        after_move(game)
        self.send_json(200, {"game": serialize_game(game, player_id)})

    def static(self, path):
        seo = {"/", "/tic-tac-toe-online", "/play-with-computer", "/multiplayer-tic-tac-toe", "/login", "/signup", "/privacy", "/terms"}
        file_path = PUBLIC / ("index.html" if path in seo else path.lstrip("/"))
        if not file_path.exists() or not file_path.is_file():
            return self.send_error(404)
        content = file_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(file_path)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)


if __name__ == "__main__":
    ensure_db()
    print(f"Tic Tac Toe running at http://127.0.0.1:{PORT}")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
