"""SQLite storage: central ``app.db`` (users) + one database per user.

Layout (``docs/ACCOUNT_SYNC.md`` §1.2)::

    <data_dir>/app.db                 users(id, openid, nickname, avatar, region_key, mode,
                                            created_at, updated_at, last_login_at)
    <data_dir>/users/<uid>.db         profile(key,value) / plots / records / activities / settings
    <data_dir>/avatars/<uid>.<ext>    uploaded avatar images (jpg|png|webp)
    <data_dir>/.auth_secret           generated HMAC secret (when AUTH_SECRET is not set)

Only stdlib ``sqlite3``; a fresh connection per call keeps the store safe for the
FastAPI threadpool.  Nothing here touches the network.
"""

from __future__ import annotations

import json
import os
import secrets
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any, Iterator

DEFAULT_NICKNAME = "果农"
AVATAR_EXTS = ("jpg", "png", "webp")
PROFILE_KEYS = ("nickname", "avatar", "regionKey")


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


# --------------------------------------------------------------------------- #
# paths
# --------------------------------------------------------------------------- #
def central_path(data_dir: Path) -> Path:
    return Path(data_dir) / "app.db"


def users_dir(data_dir: Path) -> Path:
    return Path(data_dir) / "users"


def user_db_path(data_dir: Path, uid: int) -> Path:
    return users_dir(data_dir) / f"{int(uid)}.db"


def avatars_dir(data_dir: Path) -> Path:
    return Path(data_dir) / "avatars"


# --------------------------------------------------------------------------- #
# connection helpers
# --------------------------------------------------------------------------- #
@contextmanager
def _db(path: Path) -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(str(path), timeout=10.0)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
    finally:
        conn.close()


_CENTRAL_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    openid TEXT UNIQUE NOT NULL,
    nickname TEXT NOT NULL DEFAULT '果农',
    avatar TEXT NOT NULL DEFAULT '',
    region_key TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'dev',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_login_at TEXT NOT NULL,
    username TEXT,
    password_hash TEXT,
    password_salt TEXT
)
"""

# Round-6 migration: old databases were created without the credential columns.
# ALTER TABLE adds them in place; username uniqueness is enforced by a
# case-insensitive unique index (NULL = no username, many NULLs allowed).
_USER_COLUMNS = (
    ("username", "TEXT"),
    ("password_hash", "TEXT"),
    ("password_salt", "TEXT"),
)
_USERNAME_INDEX = "CREATE UNIQUE INDEX IF NOT EXISTS ux_users_username ON users (username COLLATE NOCASE)"

_USER_SCHEMA = """
CREATE TABLE IF NOT EXISTS profile (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS plots (
    id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS records (
    id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    created_at_ts REAL NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS activities (
    id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
    payload TEXT NOT NULL
);
"""


def _init_central(conn: sqlite3.Connection) -> None:
    """Create the users table and migrate older databases in place (idempotent)."""
    conn.execute(_CENTRAL_SCHEMA)
    existing = {row[1] for row in conn.execute("PRAGMA table_info(users)")}
    for column, declaration in _USER_COLUMNS:
        if column not in existing:
            conn.execute(f"ALTER TABLE users ADD COLUMN {column} {declaration}")
    conn.execute(_USERNAME_INDEX)
    conn.commit()


def _init_user(conn: sqlite3.Connection) -> None:
    conn.executescript(_USER_SCHEMA)
    conn.execute("PRAGMA user_version = 1")
    conn.commit()


# --------------------------------------------------------------------------- #
# central users table
# --------------------------------------------------------------------------- #
def count_users(data_dir: Path) -> int:
    """Number of registered users; never creates the database."""
    path = central_path(data_dir)
    if not path.is_file():
        return 0
    try:
        with _db(path) as conn:
            row = conn.execute("SELECT COUNT(*) AS n FROM users").fetchone()
            return int(row["n"]) if row else 0
    except sqlite3.Error:
        return 0


def _user_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    keys = row.keys()
    return {
        "id": int(row["id"]),
        "openid": str(row["openid"]),
        "username": str(row["username"] or "") if "username" in keys else "",
        "nickname": str(row["nickname"]),
        "avatar": str(row["avatar"]),
        "regionKey": str(row["region_key"]),
        "mode": str(row["mode"]),
        "createdAt": str(row["created_at"]),
        "updatedAt": str(row["updated_at"]),
        "lastLoginAt": str(row["last_login_at"]),
    }


def public_user(user: dict[str, Any] | None) -> dict[str, Any] | None:
    """Strip private columns (openid + password material) for API responses."""
    if user is None:
        return None
    return {
        "id": int(user["id"]),
        "username": user.get("username", ""),
        "nickname": user["nickname"],
        "avatar": user["avatar"],
        "regionKey": user["regionKey"],
        "mode": user["mode"],
        "createdAt": user["createdAt"],
        "lastLoginAt": user["lastLoginAt"],
    }


def get_user_by_openid(data_dir: Path, openid: str) -> dict[str, Any] | None:
    path = central_path(data_dir)
    if not path.is_file():
        return None
    with _db(path) as conn:
        _init_central(conn)
        row = conn.execute("SELECT * FROM users WHERE openid = ?", (openid,)).fetchone()
    return _user_dict(row)


def get_user(data_dir: Path, uid: int) -> dict[str, Any] | None:
    path = central_path(data_dir)
    if not path.is_file():
        return None
    try:
        with _db(path) as conn:
            _init_central(conn)
            row = conn.execute("SELECT * FROM users WHERE id = ?", (int(uid),)).fetchone()
    except sqlite3.Error:
        return None
    return _user_dict(row)


def get_or_create_user(
    data_dir: Path,
    openid: str,
    mode: str,
    nickname: str | None = None,
) -> tuple[dict[str, Any], bool]:
    """Return ``(user, is_new)``; a new user gets the default nickname 「果农」."""
    data_dir = Path(data_dir)
    data_dir.mkdir(parents=True, exist_ok=True)
    ts = now_iso()
    display = (nickname or "").strip() or DEFAULT_NICKNAME
    with _db(central_path(data_dir)) as conn:
        _init_central(conn)
        row = conn.execute("SELECT * FROM users WHERE openid = ?", (openid,)).fetchone()
        if row is not None:
            return _user_dict(row), False  # existing profile is never overwritten
        try:
            with conn:
                cur = conn.execute(
                    "INSERT INTO users (openid, nickname, avatar, region_key, mode, created_at, updated_at, last_login_at) "
                    "VALUES (?, ?, '', '', ?, ?, ?, ?)",
                    (openid, display, mode, ts, ts, ts),
                )
            row = conn.execute("SELECT * FROM users WHERE id = ?", (int(cur.lastrowid),)).fetchone()
            return _user_dict(row), True
        except sqlite3.IntegrityError:
            # concurrent first login: another request inserted the same openid
            row = conn.execute("SELECT * FROM users WHERE openid = ?", (openid,)).fetchone()
            if row is None:
                raise
            return _user_dict(row), False


def get_user_by_username(data_dir: Path, username: str) -> dict[str, Any] | None:
    """Case-insensitive lookup by username (None when no account has it)."""
    if not username:
        return None
    path = central_path(data_dir)
    if not path.is_file():
        return None
    with _db(path) as conn:
        _init_central(conn)
        row = conn.execute("SELECT * FROM users WHERE username = ? COLLATE NOCASE", (username,)).fetchone()
    return _user_dict(row)


def get_password_material(data_dir: Path, uid: int) -> tuple[str, str] | None:
    """``(password_hash, password_salt)`` for a user, or None when no password is set.

    Kept separate from :func:`_user_dict` so hashes can never leak into an API
    response by accident.
    """
    path = central_path(data_dir)
    if not path.is_file():
        return None
    try:
        with _db(path) as conn:
            _init_central(conn)
            row = conn.execute(
                "SELECT password_hash, password_salt FROM users WHERE id = ?", (int(uid),)
            ).fetchone()
    except sqlite3.Error:
        return None
    if row is None or not row["password_hash"] or not row["password_salt"]:
        return None
    return str(row["password_hash"]), str(row["password_salt"])


def create_password_user(
    data_dir: Path,
    username: str,
    password_hash: str,
    password_salt: str,
    nickname: str | None = None,
    mode: str = "password",
) -> tuple[dict[str, Any] | None, bool]:
    """Insert a username/password account; ``(None, False)`` if the username is taken.

    Password accounts have no WeChat openid, so an internal synthetic value
    (``password:<random>``) fills the NOT NULL/UNIQUE ``openid`` column; it is
    never returned by the API.
    """
    data_dir = Path(data_dir)
    data_dir.mkdir(parents=True, exist_ok=True)
    ts = now_iso()
    display = (nickname or "").strip() or DEFAULT_NICKNAME
    synthetic_openid = "password:" + secrets.token_hex(16)
    with _db(central_path(data_dir)) as conn:
        _init_central(conn)
        try:
            with conn:
                cur = conn.execute(
                    "INSERT INTO users (openid, username, password_hash, password_salt, nickname, avatar, "
                    "region_key, mode, created_at, updated_at, last_login_at) "
                    "VALUES (?, ?, ?, ?, ?, '', '', ?, ?, ?, ?)",
                    (synthetic_openid, username, password_hash, password_salt, display, mode, ts, ts, ts),
                )
        except sqlite3.IntegrityError:
            return None, False  # username (case-insensitive) already taken
        row = conn.execute("SELECT * FROM users WHERE id = ?", (int(cur.lastrowid),)).fetchone()
    return _user_dict(row), True


def set_credentials(
    data_dir: Path,
    uid: int,
    username: str,
    password_hash: str,
    password_salt: str,
    mode: str | None = None,
) -> dict[str, Any] | None:
    """Bind/replace username+password on an existing account (uid/DB/openid kept).

    Raises ``sqlite3.IntegrityError`` when the username already belongs to a
    different account.
    """
    sets = ["username = ?", "password_hash = ?", "password_salt = ?", "updated_at = ?"]
    values: list[Any] = [username, password_hash, password_salt, now_iso()]
    if mode:
        sets.append("mode = ?")
        values.append(mode)
    values.append(int(uid))
    with _db(central_path(data_dir)) as conn:
        _init_central(conn)
        with conn:
            conn.execute(f"UPDATE users SET {', '.join(sets)} WHERE id = ?", values)
        row = conn.execute("SELECT * FROM users WHERE id = ?", (int(uid),)).fetchone()
    return _user_dict(row)


def touch_login(data_dir: Path, uid: int, ts: str | None = None) -> None:
    """Login only updates ``last_login_at`` (never nickname/avatar)."""
    stamp = ts or now_iso()
    with _db(central_path(data_dir)) as conn:
        _init_central(conn)
        with conn:
            conn.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (stamp, int(uid)))


def update_user(data_dir: Path, uid: int, fields: dict[str, Any], ts: str | None = None) -> dict[str, Any] | None:
    """Update allowed profile columns; returns the refreshed user or None."""
    allowed = {"nickname": "nickname", "avatar": "avatar", "regionKey": "region_key"}
    sets, values = [], []
    for key, value in fields.items():
        column = allowed.get(key)
        if column is None:
            continue
        sets.append(f"{column} = ?")
        values.append(value)
    if not sets:
        return get_user(data_dir, uid)
    stamp = ts or now_iso()
    sets.append("updated_at = ?")
    values.append(stamp)
    values.append(int(uid))
    with _db(central_path(data_dir)) as conn:
        _init_central(conn)
        with conn:
            conn.execute(f"UPDATE users SET {', '.join(sets)} WHERE id = ?", values)
        row = conn.execute("SELECT * FROM users WHERE id = ?", (int(uid),)).fetchone()
    return _user_dict(row)


# --------------------------------------------------------------------------- #
# per-user database
# --------------------------------------------------------------------------- #
def ensure_user_db(data_dir: Path, uid: int) -> Path:
    """Create the user's personal database (empty tables) if it does not exist."""
    path = user_db_path(data_dir, uid)
    path.parent.mkdir(parents=True, exist_ok=True)
    with _db(path) as conn:
        _init_user(conn)
    return path


def sync_profile(data_dir: Path, uid: int, values: dict[str, str]) -> None:
    """Mirror nickname/avatar/regionKey into the user DB ``profile`` table."""
    ensure_user_db(data_dir, uid)
    with _db(user_db_path(data_dir, uid)) as conn:
        with conn:
            for key in PROFILE_KEYS:
                if key in values:
                    conn.execute(
                        "INSERT INTO profile (key, value) VALUES (?, ?) "
                        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                        (key, str(values[key] or "")),
                    )


def _loads(payload: str | None, default: Any) -> Any:
    if not payload:
        return default
    try:
        value = json.loads(payload)
    except (TypeError, ValueError):
        return default
    return value if isinstance(value, type(default)) else default


def get_user_data(data_dir: Path, uid: int) -> dict[str, Any]:
    """Full snapshot read for ``GET /api/auth/me`` (empty structures for new users)."""
    ensure_user_db(data_dir, uid)
    with _db(user_db_path(data_dir, uid)) as conn:
        plots = [_loads(r["payload"], {}) for r in conn.execute("SELECT payload FROM plots ORDER BY rowid")]
        records = [_loads(r["payload"], {}) for r in conn.execute("SELECT payload FROM records ORDER BY rowid")]
        activities = [
            _loads(r["payload"], {}) for r in conn.execute("SELECT payload FROM activities ORDER BY rowid")
        ]
        row = conn.execute("SELECT payload FROM settings LIMIT 1").fetchone()
    settings: dict[str, Any] = {}
    voice_config: dict[str, Any] = {}
    updated_at = ""
    if row is not None:
        stored = _loads(row["payload"], {})
        settings = stored.get("settings") if isinstance(stored.get("settings"), dict) else {}
        voice_config = stored.get("voiceConfig") if isinstance(stored.get("voiceConfig"), dict) else {}
        updated_at = str(stored.get("updatedAt") or "")
    return {
        "plots": plots,
        "records": records,
        "activities": activities,
        "settings": settings,
        "voiceConfig": voice_config,
        "updatedAt": updated_at,
    }


def _record_ts(item: dict[str, Any]) -> float:
    """Best-effort epoch seconds from common record timestamp fields."""
    for key in ("createdAtTs", "createdAt", "ts", "timestamp"):
        value = item.get(key)
        if value is None or value == "":
            continue
        try:
            number = float(value)
        except (TypeError, ValueError):
            try:
                return datetime.fromisoformat(str(value)).timestamp()
            except (ValueError, OverflowError):
                continue
        if not number:
            return 0.0
        if number > 1e12:  # milliseconds
            return number / 1000.0
        if number > 1e9:
            return number
        return number  # already small / seconds-like value
    return 0.0


def replace_user_data(
    data_dir: Path,
    uid: int,
    plots: list[dict[str, Any]],
    records: list[dict[str, Any]],
    activities: list[dict[str, Any]],
    settings: dict[str, Any],
    voice_config: dict[str, Any],
    updated_at: str | None = None,
) -> str:
    """Replace the whole per-user snapshot atomically; returns ``updatedAt``."""
    stamp = updated_at or now_iso()
    ensure_user_db(data_dir, uid)
    with _db(user_db_path(data_dir, uid)) as conn:
        with conn:
            conn.execute("DELETE FROM plots")
            conn.execute("DELETE FROM records")
            conn.execute("DELETE FROM activities")
            conn.execute("DELETE FROM settings")
            for item in plots:
                conn.execute(
                    "INSERT INTO plots (id, payload, updated_at) VALUES (?, ?, ?)",
                    (str(item["id"]), json.dumps(item, ensure_ascii=False), stamp),
                )
            for item in records:
                conn.execute(
                    "INSERT INTO records (id, payload, created_at_ts, updated_at) VALUES (?, ?, ?, ?)",
                    (str(item["id"]), json.dumps(item, ensure_ascii=False), _record_ts(item), stamp),
                )
            for item in activities:
                conn.execute(
                    "INSERT INTO activities (id, payload, updated_at) VALUES (?, ?, ?)",
                    (str(item["id"]), json.dumps(item, ensure_ascii=False), stamp),
                )
            conn.execute(
                "INSERT INTO settings (payload) VALUES (?)",
                (
                    json.dumps(
                        {"settings": settings, "voiceConfig": voice_config, "updatedAt": stamp},
                        ensure_ascii=False,
                    ),
                ),
            )
    return stamp


# --------------------------------------------------------------------------- #
# avatars
# --------------------------------------------------------------------------- #
def find_avatar(data_dir: Path, uid: int) -> tuple[Path, str] | None:
    for ext in AVATAR_EXTS:
        path = avatars_dir(data_dir) / f"{int(uid)}.{ext}"
        if path.is_file():
            return path, ext
    return None


def save_avatar(data_dir: Path, uid: int, raw: bytes, ext: str) -> Path:
    """Atomically store the avatar and remove any previous format file."""
    if ext not in AVATAR_EXTS:
        raise ValueError(f"unsupported avatar extension: {ext}")
    directory = avatars_dir(data_dir)
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f"{int(uid)}.{ext}"
    tmp = directory / f".{int(uid)}.{ext}.{os.getpid()}.{time.time_ns()}.tmp"
    try:
        with open(tmp, "wb") as handle:
            handle.write(raw)
        os.replace(tmp, target)
    finally:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
    for other in AVATAR_EXTS:
        if other == ext:
            continue
        try:
            (directory / f"{int(uid)}.{other}").unlink(missing_ok=True)
        except OSError:
            pass
    return target
