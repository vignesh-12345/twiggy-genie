"""Persistence, session ownership and atomic operations shared by the web UI and API."""

import base64
import hashlib
import hmac
import json
import math
import os
import re
import secrets
from collections import defaultdict, deque
from contextlib import contextmanager
from threading import RLock
from urllib.parse import urlsplit

from cryptography.fernet import Fernet, InvalidToken
from pydantic import Field
from sqlalchemy import create_engine
from sqlalchemy.engine import URL
from sqlalchemy.exc import IntegrityError
from sqlalchemy.pool import StaticPool

from agent import YES, respond
from commerce import (
    TOOLS,
    Params,
    Profile,
    RuleError,
    allowed,
    cart,
    now,
    require,
    reset_cart,
    run,
    status,
)
from planner import normalize


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


class Unauthorized(RuleError):
    pass


class Duplicate(RuleError):
    pass


class Limited(RuleError):
    pass


class Join(Params):
    code: str = Field(pattern=r"^[a-f0-9]{64}$")
    dish_id: str | None = None
    nickname: str = Field(default="Guest", min_length=1, max_length=28)
    quantity: int = Field(default=1, ge=1, le=5)


def check_origin(scope):
    headers = dict(scope["headers"])
    origin = headers.get(b"origin")
    if not origin:
        return True
    try:
        return urlsplit(origin).netloc.lower() == headers.get(b"host", b"").lower()
    except ValueError:
        return False


def profile(data):
    return Profile.model_validate(data).model_dump(exclude_none=True)


def version(u):
    return digest(u["pending"]["confirmation_id"]) if u.get("pending") else None


def state(u):
    g = u.get("group")
    return dict(
        snapshot=now(),
        profile=u["profile"],
        cart=cart(u),
        orders=[dict(o, status=status(o)) for o in u["orders"][:10]],
        pending=bool(u.get("pending") and u["pending"]["expires_at"] > now()),
        previewVersion=version(u),
        filters=u.get("filters", {}),
        sharing={k: g[k] for k in ("expires", "contributions")} if g and g["expires"] > now() else None,
    )


def chat(u, body):
    message = body.get("message")
    require(
        isinstance(message, str) and 0 < len(message.strip()) <= 500,
        "Enter a message of 1–500 characters",
    )
    if (
        "previewVersion" in body
        and body["previewVersion"] != version(u)
        and re.fullmatch(YES, normalize(message))
    ):
        return dict(
            kind="clarify",
            message="The preview changed. Please review the current cart again.",
            trace=[],
            state=state(u),
        )
    return dict(respond(u, message), state=state(u))


def start_group(u):
    items = cart(u)["items"]
    require(items, "Start with a dish in your cart.")
    code = secrets.token_hex(32)
    expires = now() + 30 * 60000
    u["group"] = dict(
        hash=digest(code), expires=expires, restaurant_id=items[0]["restaurant_id"], contributions=[]
    )
    return dict(code=code, expires=expires)


def join_group(u, visitor, params):
    group = u.get("group")
    require(
        group and group["hash"] == digest(params.code) and group["expires"] > now(), "Invite expired."
    )
    info = run(
        u, "get_menu", dict(restaurant_id=group["restaurant_id"], **u["filters"].get("constraints", {}))
    )
    remaining = u["filters"].get("limit", math.inf) - cart(u)["total"]
    menu = [d for d in info["dishes"] if allowed(d, visitor["profile"]) and d["price"] <= remaining]
    if params.dish_id:
        dish = next((d for d in menu if d["id"] == params.dish_id), None)
        require(
            dish and len(group["contributions"]) < 30 and params.nickname.strip(),
            "Cannot add this item.",
        )
        run(
            u,
            "add_to_cart",
            dict(dish_id=dish["id"], quantity=params.quantity, restaurant_id=group["restaurant_id"]),
        )
        group["contributions"].append(
            dict(
                nickname=params.nickname.strip(),
                name=dish["name"],
                quantity=params.quantity,
                amount=dish["price"] * params.quantity,
            )
        )
    c = cart(u)
    return dict(
        restaurant=info["restaurant"],
        menu=menu,
        total=c["total"],
        items=[{k: d[k] for k in ("name", "quantity", "price")} for d in c["items"]],
    )


class Store:
    def __init__(self, path, recovery_secret=None):
        self.lock = RLock()
        self.recovery = None
        if recovery_secret:
            if len(recovery_secret) < 32:
                raise ValueError("PROFILE_RECOVERY_SECRET must be at least 32 characters")
            key = hashlib.sha256(b"twiggy-profile-v1:" + recovery_secret.encode()).digest()
            self.recovery = Fernet(base64.urlsafe_b64encode(key))
        self.hits = defaultdict(deque)
        self.engine = create_engine(
            URL.create("sqlite", database=path),
            poolclass=StaticPool,
            connect_args={"check_same_thread": False},
        )
        with self.transaction() as sql:
            sql(
                "CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,email TEXT UNIQUE,salt TEXT,password BLOB,data TEXT NOT NULL)"
            )
            sql("CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,uid INTEGER,expires INTEGER)")
            sql("CREATE INDEX IF NOT EXISTS invite ON users(json_extract(data,'$.group.hash'))")

    @contextmanager
    def transaction(self):
        # Single SQLite connection. A failed operation rolls back the entire turn.
        with self.lock, self.engine.begin() as conn:
            conn.exec_driver_sql("BEGIN IMMEDIATE")
            yield conn.exec_driver_sql

    def limit(self, key):
        with self.lock:
            current = now()
            if len(self.hits) > 2000:
                self.hits = defaultdict(
                    deque, {k: v for k, v in self.hits.items() if v and v[-1] > current - 60000}
                )
            hits = self.hits[key]
            while hits and hits[0] <= current - 60000:
                hits.popleft()
            if len(hits) >= 100:
                raise Limited("Please wait a minute before trying again.")
            hits.append(current)

    def recovery_slot(self, token):
        with self.transaction() as sql:
            uid = self.owner(sql, token)
            email = sql("SELECT email FROM users WHERE id=?", (uid,)).scalar()
            return digest(email) if email else None

    def backup(self, token):
        """Opt-in browser recovery. Never include sessions, order history or checkout state."""
        if self.recovery is None:
            return None
        with self.transaction() as sql:
            uid = self.owner(sql, token)
            row = sql("SELECT email,salt,password,data FROM users WHERE id=?", (uid,)).one()
            if not row.email:
                return None
            payload = dict(
                email=row.email,
                salt=row.salt,
                verifier=row.password.hex(),
                profile=json.loads(row.data)["profile"],
            )
        return self.recovery.encrypt(json.dumps(payload).encode()).decode()

    def restore_candidate(self, email, backup):
        if self.recovery is None or not isinstance(backup, str) or not 1 <= len(backup) <= 8192:
            return None
        try:
            record = json.loads(self.recovery.decrypt(backup.encode(), ttl=60 * 86400))
        except InvalidToken:
            return None
        return record if record["email"] == email else None

    def account(self, mode, body, client, *, backup=None):
        self.limit(("guest" if mode == "eval/token" else "account", client))
        email = salt = key = None
        saved = None
        if mode != "eval/token":
            email = body.get("email", "")
            password = body.get("password", "")
            require(
                isinstance(email, str)
                and len(email) <= 200
                and re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email.strip()),
                "Enter a valid email",
            )
            require(
                isinstance(password, str) and 8 <= len(password) <= 120,
                "Use 8–120 characters for the password",
            )
            email = email.strip().lower()
            with self.transaction() as sql:
                row = sql("SELECT id,salt,password FROM users WHERE email=?", (email,)).first()
            # Only consider a sealed record when the live account is absent.
            if mode == "login" and not row:
                saved = self.restore_candidate(email, backup)
            salt = row.salt if row else saved["salt"] if saved else secrets.token_hex(32)
            # Matches the earlier app's stored scrypt settings.
            key = hashlib.scrypt(password.encode(), salt=salt.encode(), n=16384, r=8, p=1, dklen=64)
            expected = row.password if row else bytes.fromhex(saved["verifier"]) if saved else bytes(64)
            if mode == "login" and (not hmac.compare_digest(expected, key) or not (row or saved)):
                raise Unauthorized("Invalid login")
            if mode == "signup" and row:
                raise Duplicate("Email already registered")
        with self.transaction() as sql:
            if mode == "login" and not saved:
                uid = row.id
            else:
                fields = (
                    saved["profile"]
                    if saved
                    else body.get(
                        "profile", {k: v for k, v in body.items() if k not in ("email", "password")}
                    )
                )
                data = json.dumps(dict(profile=profile(fields), cart={}, orders=[], filters={}))
                try:
                    uid = sql(
                        "INSERT INTO users(email,salt,password,data) VALUES(?,?,?,?)",
                        (email, salt, key, data),
                    ).lastrowid
                except IntegrityError as exc:
                    raise Duplicate("Email already registered") from exc
            token = secrets.token_hex(32)
            sql("DELETE FROM sessions WHERE expires<=?", (now(),))
            sql("INSERT INTO sessions VALUES(?,?,?)", (digest(token), uid, now() + 7 * 86400000))
        return {"token": token, **({"restored": True} if saved else {})}

    @staticmethod
    def owner(sql, token):
        uid = sql("SELECT uid FROM sessions WHERE hash=? AND expires>?", (digest(token), now())).scalar()
        if uid is None:
            raise Unauthorized("Sign in again")
        return uid

    def authenticate(self, token):
        with self.transaction() as sql:
            return self.owner(sql, token)

    def request(self, token, path, body=None):
        with self.transaction() as sql:
            uid = self.owner(sql, token)
            if path == "logout":
                sql("DELETE FROM sessions WHERE hash=?", (digest(token),))
                return {"ok": True}
            u = json.loads(sql("SELECT data FROM users WHERE id=?", (uid,)).scalar_one())
            if path == "state":
                return state(u)
            if path == "profile":
                u["profile"] = profile(body)
                reset_cart(u)
                result = state(u)
            elif path == "chat":
                result = chat(u, body)
            elif path == "group/start":
                result = start_group(u)
            elif path == "group/end":
                u["group"] = None
                result = state(u)
            elif path == "group/join":
                self.limit(("join", uid))
                params = Join.model_validate(body)
                host = sql(
                    "SELECT id,data FROM users WHERE json_extract(data,'$.group.hash')=?",
                    (digest(params.code),),
                ).first()
                require(host, "This invite is closed.")
                uid, visitor, u = host.id, u, json.loads(host.data)
                result = join_group(u, visitor, params)
                if not params.dish_id:
                    return result
            elif path.startswith("tools/"):
                name = path[6:]
                value = run(u, name, body)
                result = TOOLS[name][1].model_validate(value).model_dump(exclude_none=True)
                if name in ("search_restaurants", "get_menu", "view_cart", "track_order"):
                    return result
            else:
                raise RuleError("Unknown operation")
            sql("UPDATE users SET data=? WHERE id=?", (json.dumps(u), uid))
            return result


store = Store(os.environ.get("DB_PATH") or "genie.sqlite", os.getenv("PROFILE_RECOVERY_SECRET"))
