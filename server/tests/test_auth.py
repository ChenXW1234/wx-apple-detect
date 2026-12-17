"""Tests for accounts: dev/WeChat login, HMAC tokens, per-user SQLite, profile,
data snapshot, avatar, isolation and the 401/200-failure contract.

Every test runs against a throw-away ``APPLE_DATA_DIR`` under the workspace
``.tmp`` directory (never ``server/data``) with a missing env file, so real
users / real ``server/.env`` keys are never touched.  The WeChat upstream is
faked by monkeypatching ``auth.wechat.jscode2session`` / ``integrations.http.get_json``
- no test performs a real network call.
"""

from __future__ import annotations

import base64
import io
import json
import logging
import re
import shutil
import sqlite3
import sys
import time
import uuid
from pathlib import Path

import pytest
from PIL import Image

SERVER_DIR = Path(__file__).resolve().parents[1]
TESTS_DIR = Path(__file__).resolve().parent
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from auth import service as auth_service  # noqa: E402
from auth import tokens as auth_tokens  # noqa: E402
from auth import wechat as auth_wechat  # noqa: E402
from integrations import http as integration_http  # noqa: E402

MISSING_ENV_FILE = str(TESTS_DIR / "missing-test.env")
AVATAR_URL_RE = re.compile(r"^/api/avatar/(\d+)\?v=\d+$")
USER_KEYS = {"id", "username", "nickname", "avatar", "regionKey", "mode", "createdAt", "lastLoginAt"}
DATA_KEYS = {"plots", "records", "activities", "settings", "voiceConfig", "updatedAt"}
PASSWORD_MISMATCH = "用户名或密码错误"
PBKDF2_ITERATIONS_MIN = 120_000


# --------------------------------------------------------------------------- #
# fixtures / helpers
# --------------------------------------------------------------------------- #
@pytest.fixture()
def auth_env(monkeypatch):
    """Isolated data dir + deterministic dev-mode env (no real .env, no network)."""
    run_dir = (SERVER_DIR.parent / ".tmp" / "auth-tests" / f"run-{uuid.uuid4().hex[:12]}").resolve()
    run_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("APPLE_DATA_DIR", str(run_dir))
    monkeypatch.setenv("APPLE_ENV_FILE", MISSING_ENV_FILE)
    monkeypatch.setenv("AUTH_MODE", "dev")
    for name in ("WECHAT_APPID", "WECHAT_SECRET", "AUTH_SECRET", "AUTH_MODE_OVERRIDE"):
        if name != "AUTH_MODE":
            monkeypatch.delenv(name, raising=False)
    auth_service.reset_runtime()
    try:
        yield run_dir
    finally:
        auth_service.reset_runtime()
        shutil.rmtree(run_dir, ignore_errors=True)


@pytest.fixture()
def wechat_env(auth_env, monkeypatch):
    monkeypatch.setenv("WECHAT_APPID", "wx-test-appid-not-real")
    monkeypatch.setenv("WECHAT_SECRET", "wx-test-secret-not-real")
    monkeypatch.setenv("AUTH_MODE", "auto")
    auth_service.reset_runtime()
    yield auth_env


def bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def do_login(client, client_id: str, **extra):
    response = client.post("/api/auth/login", json={"clientId": client_id, **extra})
    assert response.status_code == 200, response.text
    return response.json()


def new_token(client, client_id: str, **extra) -> str:
    body = do_login(client, client_id, **extra)
    assert body["ok"] is True, body
    return body["token"]


def make_image(fmt: str = "PNG", size=(16, 16), color=(200, 60, 40)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format=fmt)
    return buf.getvalue()


def decode_token_payload(token: str) -> dict:
    payload_b64 = token.split(".", 1)[0]
    padded = payload_b64 + "=" * (-len(payload_b64) % 4)
    return json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))


def read_secret(data_dir: Path) -> str:
    return (data_dir / ".auth_secret").read_text(encoding="utf-8").strip()


def sample_snapshot() -> dict:
    return {
        "plots": [
            {"id": "plot_a", "name": "东坡3号园", "lat": 35.42, "lon": 109.58, "regionKey": "luochuan"},
            {"id": "plot_b", "name": "南山坡", "lat": 35.5, "lon": 109.6},
        ],
        "records": [
            {"id": "rec_a", "plotId": "plot_a", "total": 12, "mature": 8, "createdAt": 1765000000000},
            {"id": "rec_b", "plotId": "plot_b", "total": 5, "mature": 2, "createdAt": 1765003600000},
        ],
        "activities": [{"id": "act_a", "plotId": "plot_a", "type": "prune", "date": "2026-12-10"}],
        "settings": {"activePlotId": "plot_a", "nickname": "老王", "regionKey": "luochuan"},
        "voiceConfig": {"detect": True, "weather": False, "price": True},
    }


# --------------------------------------------------------------------------- #
# dev login / auto registration / token
# --------------------------------------------------------------------------- #
def test_dev_login_auto_register_and_empty_me(client, auth_env):
    body = do_login(client, "client-abc-123")
    assert body["ok"] is True
    assert body["mode"] == "dev"
    assert body["isNew"] is True
    assert isinstance(body["token"], str) and body["token"].count(".") == 1
    user = body["user"]
    assert set(user) == USER_KEYS
    assert user["id"] >= 1
    assert user["nickname"] == "果农"  # default nickname
    assert user["avatar"] == ""
    assert user["regionKey"] == ""
    assert user["mode"] == "dev"
    assert "openid" not in json.dumps(body)

    payload = decode_token_payload(body["token"])
    assert payload["uid"] == user["id"]
    assert payload["mode"] == "dev"
    assert payload["exp"] - payload["iat"] == 30 * 24 * 60 * 60  # 30 days

    me = client.get("/api/auth/me", headers=bearer(body["token"]))
    assert me.status_code == 200
    me_body = me.json()
    assert me_body["ok"] is True
    assert me_body["user"] == user
    assert set(me_body["data"]) == DATA_KEYS
    assert me_body["data"] == {
        "plots": [],
        "records": [],
        "activities": [],
        "settings": {},
        "voiceConfig": {},
        "updatedAt": "",
    }
    assert "openid" not in me.text and "dev:" not in me.text

    # central DB + per-user DB were created, per-user DB has the empty tables
    assert (auth_env / "app.db").is_file()
    user_db = auth_env / "users" / f"{user['id']}.db"
    assert user_db.is_file()
    conn = sqlite3.connect(str(auth_env / "app.db"))
    try:
        cols = [row[1] for row in conn.execute("PRAGMA table_info(users)")]
        assert cols == [
            "id", "openid", "nickname", "avatar", "region_key", "mode",
            "created_at", "updated_at", "last_login_at",
            "username", "password_hash", "password_salt",
        ]
        row = conn.execute("SELECT openid, nickname, mode FROM users WHERE id = ?", (user["id"],)).fetchone()
        assert row == ("dev:client-abc-123", "果农", "dev")
    finally:
        conn.close()
    conn = sqlite3.connect(str(user_db))
    try:
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        assert {"profile", "plots", "records", "activities", "settings"} <= tables
        assert conn.execute("SELECT COUNT(*) FROM plots").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM records").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM settings").fetchone()[0] == 0
    finally:
        conn.close()


def test_relogin_is_not_new_and_never_overwrites_profile(client, auth_env):
    first = do_login(client, "client-relogin-1", nickname="老李")
    assert first["isNew"] is True and first["user"]["nickname"] == "老李"
    token = first["token"]

    profile = client.put(
        "/api/auth/profile", headers=bearer(token), json={"nickname": " 老王 ", "regionKey": "luochuan"}
    ).json()
    assert profile["ok"] is True
    assert profile["user"]["nickname"] == "老王"
    assert profile["user"]["regionKey"] == "luochuan"

    second = do_login(client, "client-relogin-1", nickname="别的名字")
    assert second["isNew"] is False
    assert second["user"]["id"] == first["user"]["id"]
    assert second["user"]["nickname"] == "老王"  # existing profile preserved
    assert second["user"]["regionKey"] == "luochuan"
    assert "openid" not in json.dumps(second)

    # only last_login_at changed in the central row; updated_at/nickname stay put
    conn = sqlite3.connect(str(auth_env / "app.db"))
    try:
        rows = conn.execute("SELECT COUNT(*), MAX(updated_at), MAX(last_login_at) FROM users").fetchone()
    finally:
        conn.close()
    assert rows[0] == 1
    assert rows[1] == second["user"]["lastLoginAt"] or rows[1] <= rows[2]


def test_login_is_case_sensitive_and_client_ids_map_to_distinct_users(client, auth_env):
    a = do_login(client, "client-AAAA-1111")
    b = do_login(client, "client-aaaa-1111")
    assert a["user"]["id"] != b["user"]["id"]
    assert a["isNew"] is True and b["isNew"] is True


def test_login_nickname_rules(client, auth_env):
    trimmed = do_login(client, "client-nick-0001", nickname="  张三  ")
    assert trimmed["user"]["nickname"] == "张三"
    too_long = do_login(client, "client-nick-0002", nickname="这个昵称实在是太长超过十二个字了")
    assert too_long["user"]["nickname"] == "果农"
    blank = do_login(client, "client-nick-0003", nickname="   ")
    assert blank["user"]["nickname"] == "果农"
    non_string = do_login(client, "client-nick-0004", nickname=123)
    assert non_string["user"]["nickname"] == "果农"
    exact12 = do_login(client, "client-nick-0005", nickname="一二三四五六七八九十甲乙")
    assert exact12["user"]["nickname"] == "一二三四五六七八九十甲乙"


def test_client_id_validation(client, auth_env):
    cases = [
        {},
        {"clientId": ""},
        {"clientId": "short7"},  # 7 chars
        {"clientId": "x" * 65},
        {"clientId": "has space 123"},
        {"clientId": "客户端标识符一二三四"},
        {"clientId": 12345678},
    ]
    for payload in cases:
        response = client.post("/api/auth/login", json=payload)
        assert response.status_code == 200, payload
        body = response.json()
        assert body["ok"] is False, payload
        assert body["reason"], payload
        assert "token" not in body
    # 8 and 64 characters are accepted
    assert do_login(client, "a" * 8)["ok"] is True
    assert do_login(client, "b" * 64)["ok"] is True
    # dev mode ignores a stray WeChat code and still logs in via clientId
    with_code = do_login(client, "ok-id-123", code="ignored-in-dev")
    assert with_code["mode"] == "dev" and with_code["isNew"] is True


def test_login_bad_bodies_are_ok_false_not_500(client, auth_env):
    for raw in (b"{not json", b"[1,2,3]", b"null", b'"text"', b"\xff\xfe"):
        response = client.post("/api/auth/login", content=raw, headers={"Content-Type": "application/json"})
        assert response.status_code == 200, raw
        body = response.json()
        assert body["ok"] is False and body["reason"]
    assert client.post("/api/auth/login", content=b"", headers={"Content-Type": "application/json"}).json()["ok"] is False


# --------------------------------------------------------------------------- #
# 401 handling
# --------------------------------------------------------------------------- #
def test_missing_or_malformed_bearer_is_401(client, auth_env):
    for headers in ({}, {"Authorization": "Bearer "}, {"Authorization": "Basic abc"}, {"Authorization": "garbage"}):
        response = client.get("/api/auth/me", headers=headers)
        assert response.status_code == 401
        body = response.json()
        assert body["ok"] is False and body["reason"]
        assert set(body) == {"ok", "reason"}


def test_invalid_and_tampered_tokens_are_401(client, auth_env):
    token = new_token(client, "client-token-0001")
    bad_tokens = [
        "garbage",
        "garbage.token",
        token[:-2] + ("aa" if not token.endswith("aa") else "bb"),
        token.split(".")[0] + ".invalidsignature",
        "a" * 5000,
    ]
    for bad in bad_tokens:
        response = client.get("/api/auth/me", headers=bearer(bad))
        assert response.status_code == 401, bad[:30]
        assert response.json()["ok"] is False

    # a token signed with a different secret must be rejected
    uid = decode_token_payload(token)["uid"]
    forged = auth_tokens.issue(uid, "dev", "wrong-secret")
    assert client.get("/api/auth/me", headers=bearer(forged)).status_code == 401

    # every protected endpoint rejects an invalid token with 401
    for method, path, kwargs in (
        ("GET", "/api/auth/me", {}),
        ("PUT", "/api/auth/profile", {"json": {"nickname": "x"}}),
        ("PUT", "/api/auth/data", {"json": {}}),
        ("POST", "/api/auth/avatar", {"files": {"image": ("a.png", make_image(), "image/png")}}),
        ("POST", "/api/auth/credentials", {"json": {"username": "bind_user_x", "password": "secret123"}}),
        ("POST", "/api/auth/logout", {}),
    ):
        response = getattr(client, method.lower())(path, headers=bearer("bogus.token"), **kwargs)
        assert response.status_code == 401, path


def test_expired_token_is_401(client, auth_env):
    token = new_token(client, "client-expired-01")
    uid = decode_token_payload(token)["uid"]
    expired = auth_tokens.issue(uid, "dev", read_secret(auth_env), ttl=-60)
    response = client.get("/api/auth/me", headers=bearer(expired))
    assert response.status_code == 401
    body = response.json()
    assert body["ok"] is False
    assert "expired" in body["reason"]
    # a token for a user that does not exist is rejected too
    ghost = auth_tokens.issue(999_999, "dev", read_secret(auth_env))
    assert client.get("/api/auth/me", headers=bearer(ghost)).status_code == 401


def test_token_survives_restart_via_persisted_secret(client, auth_env):
    token = new_token(client, "client-persist-1")
    assert (auth_env / ".auth_secret").is_file()
    auth_service.reset_runtime()  # simulate a process restart: secret re-read from disk
    response = client.get("/api/auth/me", headers=bearer(token))
    assert response.status_code == 200 and response.json()["ok"] is True


def test_auth_secret_env_override_is_used_without_file(client, auth_env, monkeypatch):
    monkeypatch.setenv("AUTH_SECRET", "fixed-test-hmac-secret")
    auth_service.reset_runtime()
    body = do_login(client, "client-secret-01")
    assert body["ok"] is True
    assert not (auth_env / ".auth_secret").exists()
    info = auth_tokens.verify(body["token"], "fixed-test-hmac-secret")
    assert info.uid == body["user"]["id"]
    # the secret must never appear in API responses
    for path in ("/api/health", "/api/integrations", "/api/auth/me"):
        text = client.get(path, headers=bearer(body["token"])).text
        assert "fixed-test-hmac-secret" not in text


# --------------------------------------------------------------------------- #
# profile
# --------------------------------------------------------------------------- #
def test_profile_update_and_validation(client, auth_env):
    token = new_token(client, "client-profile-1")
    h = bearer(token)

    updated = client.put("/api/auth/profile", headers=h, json={"nickname": " 老王 "}).json()
    assert updated["ok"] is True and updated["user"]["nickname"] == "老王"

    too_long = client.put("/api/auth/profile", headers=h, json={"nickname": "苹" * 13})
    assert too_long.status_code == 200 and too_long.json()["ok"] is False
    assert "long" in too_long.json()["reason"]

    exact = client.put("/api/auth/profile", headers=h, json={"nickname": "一二三四五六七八九十甲乙"}).json()
    assert exact["ok"] is True and exact["user"]["nickname"] == "一二三四五六七八九十甲乙"

    blank = client.put("/api/auth/profile", headers=h, json={"nickname": "    "}).json()
    assert blank["ok"] is True and blank["user"]["nickname"] == "果农"  # empty -> default

    for bad in ({"nickname": 123}, {"avatar": 5}, {"regionKey": ["x"]}, {"regionKey": "r" * 200}):
        response = client.put("/api/auth/profile", headers=h, json=bad)
        assert response.status_code == 200 and response.json()["ok"] is False, bad

    avatar = client.put("/api/auth/profile", headers=h, json={"avatar": "https://example.test/a.png"}).json()
    assert avatar["ok"] is True and avatar["user"]["avatar"] == "https://example.test/a.png"
    region = client.put("/api/auth/profile", headers=h, json={"regionKey": " luochuan "}).json()
    assert region["ok"] is True and region["user"]["regionKey"] == "luochuan"

    # empty object = valid no-op; array body = ok:false
    noop = client.put("/api/auth/profile", headers=h, json={}).json()
    assert noop["ok"] is True and noop["user"]["nickname"] == "果农"
    non_object = client.put("/api/auth/profile", headers=h, json=["x"])
    assert non_object.status_code == 200 and non_object.json()["ok"] is False

    # per-user DB profile table mirrors the central profile
    conn = sqlite3.connect(str(auth_env / "users" / f"{region['user']['id']}.db"))
    try:
        rows = dict(conn.execute("SELECT key, value FROM profile").fetchall())
    finally:
        conn.close()
    assert rows["nickname"] == "果农"
    assert rows["avatar"] == "https://example.test/a.png"
    assert rows["regionKey"] == "luochuan"


# --------------------------------------------------------------------------- #
# data snapshot
# --------------------------------------------------------------------------- #
def test_data_snapshot_roundtrip_and_replace(client, auth_env):
    token = new_token(client, "client-data-0001")
    h = bearer(token)
    snapshot = sample_snapshot()

    saved = client.put("/api/auth/data", headers=h, json=snapshot)
    assert saved.status_code == 200
    saved_body = saved.json()
    assert saved_body["ok"] is True
    assert saved_body["counts"] == {"plots": 2, "records": 2, "activities": 1}
    assert saved_body["updatedAt"]

    me = client.get("/api/auth/me", headers=h).json()
    data = me["data"]
    assert data["plots"] == snapshot["plots"]
    assert data["records"] == snapshot["records"]
    assert data["activities"] == snapshot["activities"]
    assert data["settings"] == snapshot["settings"]
    assert data["voiceConfig"] == snapshot["voiceConfig"]
    assert data["updatedAt"] == saved_body["updatedAt"]

    # per-user DB holds the rows (id + payload + timestamps)
    conn = sqlite3.connect(str(auth_env / "users" / f"{me['user']['id']}.db"))
    try:
        record_rows = conn.execute("SELECT id, created_at_ts FROM records ORDER BY rowid").fetchall()
        settings_row = conn.execute("SELECT payload FROM settings").fetchone()
    finally:
        conn.close()
    assert [r[0] for r in record_rows] == ["rec_a", "rec_b"]
    assert record_rows[0][1] == 1765000000.0  # ms -> s
    stored = json.loads(settings_row[0])
    assert stored["settings"] == snapshot["settings"] and stored["voiceConfig"] == snapshot["voiceConfig"]

    # a second PUT replaces the whole snapshot (not merges)
    replacement = {
        "plots": [{"id": "plot_c", "name": "新地块"}],
        "records": [],
        "activities": [],
        "settings": {"activePlotId": "plot_c"},
        "voiceConfig": {},
    }
    saved2 = client.put("/api/auth/data", headers=h, json=replacement).json()
    assert saved2["ok"] is True
    assert saved2["counts"] == {"plots": 1, "records": 0, "activities": 0}
    data2 = client.get("/api/auth/me", headers=h).json()["data"]
    assert data2["plots"] == replacement["plots"]
    assert data2["records"] == [] and data2["activities"] == []
    assert data2["settings"] == {"activePlotId": "plot_c"}


def test_data_validation_limits_and_no_partial_write(client, auth_env):
    token = new_token(client, "client-data-0002")
    h = bearer(token)
    baseline = sample_snapshot()
    assert client.put("/api/auth/data", headers=h, json=baseline).json()["ok"] is True

    failures = [
        {"plots": "not-a-list"},
        {"records": {"id": "x"}},
        {"activities": None},
        {"settings": []},
        {"voiceConfig": "x"},
        {"plots": [{"name": "missing id"}]},
        {"plots": [{"id": ""}]},
        {"plots": [{"id": 7}]},
        {"plots": ["string-item"]},
        {"plots": [{"id": "dup"}, {"id": "dup"}]},
        {"records": [{"id": "r" * 200}]},
        {"plots": [{"id": f"p{i}"} for i in range(201)]},
        {"records": [{"id": f"r{i}"} for i in range(2001)]},
        {"activities": [{"id": f"a{i}"} for i in range(5001)]},
        {"plots": [{"id": "big", "blob": "x" * (4 * 1024 * 1024 + 64)}]},  # > 4 MB JSON
    ]
    for payload in failures:
        response = client.put("/api/auth/data", headers=h, json=payload)
        assert response.status_code == 200, str(payload)[:80]
        body = response.json()
        assert body["ok"] is False, str(payload)[:80]
        assert body["reason"], str(payload)[:80]

    # a failed PUT must not have touched the stored snapshot
    data = client.get("/api/auth/me", headers=h).json()["data"]
    assert data["plots"] == baseline["plots"] and data["records"] == baseline["records"]

    # NaN / invalid JSON / non-object bodies are ok:false (HTTP 200)
    raw_bad = [
        b'{"plots": NaN}',
        b"not json at all",
        b"[1, 2, 3]",
        b'"just a string"',
    ]
    for raw in raw_bad:
        response = client.put(
            "/api/auth/data", headers={**h, "Content-Type": "application/json"}, content=raw
        )
        assert response.status_code == 200, raw
        body = response.json()
        assert body["ok"] is False and body["reason"], raw

    # huge raw body (> 5 MB) is rejected without parsing
    huge = b'{"plots": [], "padding": "' + b"x" * (5 * 1024 * 1024 + 200) + b'"}'
    response = client.put("/api/auth/data", headers={**h, "Content-Type": "application/json"}, content=huge)
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert "too large" in body["reason"]

    # boundaries are inclusive
    max_plots = {"plots": [{"id": f"p{i}"} for i in range(200)], "records": [], "activities": []}
    assert client.put("/api/auth/data", headers=h, json=max_plots).json()["ok"] is True
    max_activities = {"plots": [], "records": [], "activities": [{"id": f"a{i}"} for i in range(5000)]}
    assert client.put("/api/auth/data", headers=h, json=max_activities).json()["ok"] is True


def test_two_users_are_isolated(client, auth_env):
    token_a = new_token(client, "client-iso-aaaa")
    token_b = new_token(client, "client-iso-bbbb")
    snap_a = sample_snapshot()
    assert client.put("/api/auth/data", headers=bearer(token_a), json=snap_a).json()["ok"] is True

    me_b = client.get("/api/auth/me", headers=bearer(token_b)).json()
    assert me_b["ok"] is True
    assert me_b["data"]["plots"] == [] and me_b["data"]["records"] == [] and me_b["data"]["settings"] == {}
    assert me_b["user"]["id"] != client.get("/api/auth/me", headers=bearer(token_a)).json()["user"]["id"]

    # B writes its own snapshot; A's data is untouched
    snap_b = {"plots": [{"id": "b_plot"}], "records": [], "activities": [], "settings": {"owner": "b"}}
    assert client.put("/api/auth/data", headers=bearer(token_b), json=snap_b).json()["ok"] is True
    data_a = client.get("/api/auth/me", headers=bearer(token_a)).json()["data"]
    assert data_a["plots"] == snap_a["plots"]
    assert data_a["settings"] == snap_a["settings"]
    data_b = client.get("/api/auth/me", headers=bearer(token_b)).json()["data"]
    assert data_b["plots"] == [{"id": "b_plot"}] and data_b["settings"] == {"owner": "b"}

    # profile updates are isolated too
    client.put("/api/auth/profile", headers=bearer(token_a), json={"nickname": "甲农"})
    assert client.get("/api/auth/me", headers=bearer(token_b)).json()["user"]["nickname"] == "果农"

    # separate per-user database files
    user_files = sorted(p.name for p in (auth_env / "users").glob("*.db"))
    assert len(user_files) == 2


# --------------------------------------------------------------------------- #
# avatar
# --------------------------------------------------------------------------- #
def test_avatar_upload_read_replace_and_limits(client, auth_env):
    token = new_token(client, "client-avatar-1")
    h = bearer(token)
    uid = client.get("/api/auth/me", headers=h).json()["user"]["id"]

    png = make_image("PNG", (20, 20), (10, 200, 30))
    uploaded = client.post(
        "/api/auth/avatar", headers=h, files={"image": ("avatar.png", png, "image/png")}
    )
    assert uploaded.status_code == 200
    body = uploaded.json()
    assert body["ok"] is True
    match = AVATAR_URL_RE.match(body["avatar"])
    assert match and int(match.group(1)) == uid

    # user.avatar updated; file stored at avatars/<uid>.png
    me = client.get("/api/auth/me", headers=h).json()
    assert me["user"]["avatar"] == body["avatar"]
    assert (auth_env / "avatars" / f"{uid}.png").read_bytes() == png

    # public read works without a token, long cache header, exact bytes
    path = body["avatar"].split("?", 1)[0]
    got = client.get(path)
    assert got.status_code == 200
    assert got.headers["content-type"] == "image/png"
    assert got.content == png
    assert "max-age" in got.headers.get("cache-control", "")
    assert "public" in got.headers.get("cache-control", "")

    # re-upload as JPEG replaces the PNG file and the URL version
    jpeg = make_image("JPEG", (24, 24), (220, 120, 30))
    uploaded2 = client.post(
        "/api/auth/avatar", headers=h, files={"image": ("avatar.jpg", jpeg, "image/jpeg")}
    ).json()
    assert uploaded2["ok"] is True
    assert uploaded2["avatar"] != body["avatar"]
    assert (auth_env / "avatars" / f"{uid}.jpg").read_bytes() == jpeg
    assert not (auth_env / "avatars" / f"{uid}.png").exists()
    got2 = client.get(uploaded2["avatar"].split("?", 1)[0])
    assert got2.status_code == 200 and got2.headers["content-type"] == "image/jpeg" and got2.content == jpeg

    # WEBP is accepted too
    webp = make_image("WEBP", (24, 24), (30, 30, 220))
    assert webp[:4] == b"RIFF" and webp[8:12] == b"WEBP"
    uploaded3 = client.post("/api/auth/avatar", headers=h, files={"image": ("a.webp", webp, "image/webp")}).json()
    assert uploaded3["ok"] is True
    assert client.get(uploaded3["avatar"].split("?", 1)[0]).headers["content-type"] == "image/webp"

    # login again must not overwrite the avatar
    relogin = do_login(client, "client-avatar-1")
    assert relogin["user"]["avatar"] == uploaded3["avatar"]

    # failure paths: all HTTP 200 ok:false
    too_big = b"\xff\xd8\xff" + b"\x00" * (500 * 1024 + 10)
    for files, expected in (
        ({"image": ("big.jpg", too_big, "image/jpeg")}, "too large"),
        ({"image": ("empty.png", b"", "image/png")}, "empty"),
        ({"image": ("x.png", b"plain text, not an image", "image/png")}, "must be JPEG"),
        ({"image": ("x.png", b"\x89PNG\r\n\x1a\n" + b"garbage", "image/png")}, "invalid image"),
    ):
        response = client.post("/api/auth/avatar", headers=h, files=files)
        assert response.status_code == 200, files["image"][0]
        body = response.json()
        assert body["ok"] is False and expected in body["reason"], (files["image"][0], body)
    missing = client.post("/api/auth/avatar", headers=h)
    assert missing.status_code == 200 and missing.json()["ok"] is False

    # unknown / non-numeric avatar ids -> 404
    assert client.get("/api/avatar/999999").status_code == 404
    assert client.get("/api/avatar/not-a-number").status_code == 404
    assert client.get("/api/avatar/999999").json()["ok"] is False


# --------------------------------------------------------------------------- #
# status / logout
# --------------------------------------------------------------------------- #
def test_auth_status_in_health_and_integrations(client, auth_env, monkeypatch):
    monkeypatch.setenv("AUTH_SECRET", "status-secret-must-not-leak")
    auth_service.reset_runtime()
    health = client.get("/api/health").json()
    assert health["auth"] == {"mode": "dev", "configured": False, "users": 0}
    integrations = client.get("/api/integrations").json()
    assert integrations["auth"] == {"mode": "dev", "configured": False, "users": 0}

    body = do_login(client, "client-status-01")
    health = client.get("/api/health", headers=bearer(body["token"]))
    assert health.json()["auth"] == {"mode": "dev", "configured": False, "users": 1}
    assert client.get("/api/integrations").json()["auth"]["users"] == 1
    text = health.text + client.get("/api/integrations").text
    for secret in ("status-secret-must-not-leak", "dev:client-status-01", "wx-test-secret-not-real"):
        assert secret not in text


def test_logout_requires_valid_token_and_is_stateless(client, auth_env):
    token = new_token(client, "client-logout-01")
    out = client.post("/api/auth/logout", headers=bearer(token))
    assert out.status_code == 200 and out.json() == {"ok": True}
    # stateless: the token stays cryptographically valid until it expires
    assert client.get("/api/auth/me", headers=bearer(token)).status_code == 200
    assert client.post("/api/auth/logout", headers=bearer("bad.token")).status_code == 401
    assert client.post("/api/auth/logout").status_code == 401


# --------------------------------------------------------------------------- #
# WeChat mode (fake upstream, never the network)
# --------------------------------------------------------------------------- #
def test_wechat_login_success_and_no_profile_overwrite(client, wechat_env, monkeypatch):
    calls = []

    def fake_exchange(appid, secret, code, api_base, timeout=8.0):
        calls.append({"appid": appid, "secret": secret, "code": code, "api_base": api_base})
        return auth_wechat.WechatResult(ok=True, openid="wx-openid-0001", unionid="union-1", errcode=0)

    monkeypatch.setattr(auth_wechat, "jscode2session", fake_exchange)

    first = client.post("/api/auth/login", json={"code": "code-001", "nickname": "微信果农"})
    assert first.status_code == 200
    body = first.json()
    assert body["ok"] is True
    assert body["mode"] == "wechat"
    assert body["isNew"] is True
    assert body["user"]["mode"] == "wechat"
    assert body["user"]["nickname"] == "微信果农"
    assert decode_token_payload(body["token"])["mode"] == "wechat"
    assert len(calls) == 1
    assert calls[0]["appid"] == "wx-test-appid-not-real"
    assert calls[0]["secret"] == "wx-test-secret-not-real"
    assert calls[0]["code"] == "code-001"
    # openid / secret must never appear in the response
    assert "wx-openid-0001" not in first.text and "wx-test-secret-not-real" not in first.text

    # second login (new code, same openid) keeps the profile
    second = client.post("/api/auth/login", json={"code": "code-002", "nickname": "想改名"})
    second_body = second.json()
    assert second_body["ok"] is True and second_body["isNew"] is False
    assert second_body["user"]["id"] == body["user"]["id"]
    assert second_body["user"]["nickname"] == "微信果农"
    assert calls[1]["code"] == "code-002"

    # token works on /me and the central row stores the wechat openid
    me = client.get("/api/auth/me", headers=bearer(body["token"])).json()
    assert me["ok"] is True and me["user"]["id"] == body["user"]["id"]
    assert me["data"]["plots"] == []
    conn = sqlite3.connect(str(wechat_env / "app.db"))
    try:
        row = conn.execute("SELECT openid, mode FROM users WHERE id = ?", (body["user"]["id"],)).fetchone()
    finally:
        conn.close()
    assert row == ("wx-openid-0001", "wechat")

    status = client.get("/api/health").json()["auth"]
    assert status == {"mode": "wechat", "configured": True, "users": 1}
    assert client.get("/api/integrations").json()["auth"]["configured"] is True


def test_wechat_failure_never_downgrades_to_dev(client, wechat_env, monkeypatch, auth_env):
    state = {"result": auth_wechat.WechatResult(ok=False, error="wechat error 40029: invalid code", errcode=40029)}
    monkeypatch.setattr(auth_wechat, "jscode2session", lambda *a, **k: state["result"])

    failed = client.post("/api/auth/login", json={"code": "bad-code"})
    assert failed.status_code == 200
    body = failed.json()
    assert body["ok"] is False
    assert "wechat login failed" in body["reason"] and "40029" in body["reason"]
    assert "token" not in body and "isNew" not in body
    # no user was registered, and dev credentials are NOT accepted in wechat mode
    assert client.get("/api/health").json()["auth"]["users"] == 0
    dev_attempt = client.post("/api/auth/login", json={"clientId": "client-dev-0001"})
    assert dev_attempt.json()["ok"] is False
    assert "code is required" in dev_attempt.json()["reason"]
    missing_code = client.post("/api/auth/login", json={})
    assert missing_code.json()["ok"] is False and "code is required" in missing_code.json()["reason"]

    # network-style failure surfaces as ok:false with the reason, still no downgrade
    state["result"] = auth_wechat.WechatResult(ok=False, error="timeout after 8s")
    timeout_body = client.post("/api/auth/login", json={"code": "slow-code"}).json()
    assert timeout_body["ok"] is False and "timeout" in timeout_body["reason"]
    assert client.get("/api/health").json()["auth"]["users"] == 0


def test_auth_mode_dev_overrides_configured_wechat(client, auth_env, monkeypatch):
    calls = []
    monkeypatch.setenv("WECHAT_APPID", "wx-test-appid-not-real")
    monkeypatch.setenv("WECHAT_SECRET", "wx-test-secret-not-real")
    monkeypatch.setenv("AUTH_MODE", "dev")
    monkeypatch.setattr(
        auth_wechat, "jscode2session", lambda *a, **k: calls.append(1) or auth_wechat.WechatResult(ok=True, openid="x")
    )
    auth_service.reset_runtime()

    body = do_login(client, "client-forced-dev")
    assert body["mode"] == "dev" and body["isNew"] is True
    assert calls == []  # wechat upstream not called
    status = client.get("/api/health").json()["auth"]
    assert status["mode"] == "dev" and status["configured"] is True and status["users"] == 1


def test_auth_mode_wechat_without_credentials_fails_closed(client, auth_env, monkeypatch):
    monkeypatch.setenv("AUTH_MODE", "wechat")
    monkeypatch.delenv("WECHAT_APPID", raising=False)
    monkeypatch.delenv("WECHAT_SECRET", raising=False)
    auth_service.reset_runtime()
    status = client.get("/api/health").json()["auth"]
    assert status == {"mode": "wechat", "configured": False, "users": 0}
    response = client.post("/api/auth/login", json={"code": "some-code"})
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False and "not configured" in body["reason"]
    # dev login is not a fallback here either
    assert client.post("/api/auth/login", json={"clientId": "client-dev-0002"}).json()["ok"] is False


def test_wechat_exchange_code_parsing_and_redaction(monkeypatch):
    secret = "wx-secret-value-123"
    captured = {}

    def fake_get_json(url, params=None, timeout=8.0, headers=None):
        captured["url"] = url
        captured["params"] = params
        return fake_get_json.result

    monkeypatch.setattr(integration_http, "get_json", fake_get_json)

    fake_get_json.result = integration_http.HttpResult.success({"openid": "o-1", "session_key": "sk", "errcode": 0})
    ok = auth_wechat.jscode2session("appid", secret, "code", "https://api.weixin.qq.com", 5.0)
    assert ok.ok is True and ok.openid == "o-1"
    assert captured["url"] == "https://api.weixin.qq.com/sns/jscode2session"
    assert captured["params"]["appid"] == "appid" and captured["params"]["secret"] == secret
    assert captured["params"]["js_code"] == "code"
    assert captured["params"]["grant_type"] == "authorization_code"
    assert not hasattr(ok, "session_key")

    fake_get_json.result = integration_http.HttpResult.success({"errcode": 40029, "errmsg": "invalid code"})
    bad = auth_wechat.jscode2session("appid", secret, "code", "https://api.weixin.qq.com")
    assert bad.ok is False and bad.errcode == 40029 and "40029" in bad.error

    fake_get_json.result = integration_http.HttpResult.success({"errcode": 0})  # no openid
    missing = auth_wechat.jscode2session("appid", secret, "code", "https://api.weixin.qq.com")
    assert missing.ok is False and "openid" in missing.error

    fake_get_json.result = integration_http.HttpResult.success(["unexpected"])
    weird = auth_wechat.jscode2session("appid", secret, "code", "https://api.weixin.qq.com")
    assert weird.ok is False

    # upstream errors that echo the secret must be redacted
    fake_get_json.result = integration_http.HttpResult.failure(f"HTTP 400: bad secret {secret} in URL")
    echoed = auth_wechat.jscode2session("appid", secret, "code", "https://api.weixin.qq.com")
    assert echoed.ok is False and secret not in echoed.error and "***" in echoed.error

    # missing credentials never touch the network
    called = {"n": 0}

    def counting(*args, **kwargs):
        called["n"] += 1
        return integration_http.HttpResult.failure("should not be called")

    monkeypatch.setattr(integration_http, "get_json", counting)
    assert auth_wechat.jscode2session("", secret, "code", "https://api.weixin.qq.com").ok is False
    assert called["n"] == 0


# =========================================================================== #
# Round 6: username / password accounts + credential binding
# (docs/ACCOUNT_SYNC.md §8.1)
# =========================================================================== #
def register_user(client, username, password="secret123", nickname=None):
    payload = {"username": username, "password": password}
    if nickname is not None:
        payload["nickname"] = nickname
    return client.post("/api/auth/register", json=payload)


def password_login(client, username, password="secret123"):
    return client.post("/api/auth/login", json={"username": username, "password": password})


def _users_count(client) -> int:
    return int(client.get("/api/health").json()["auth"]["users"])


def _make_round5_db(data_dir: Path) -> None:
    """Create app.db with the exact round-5 schema (no credential columns) + one legacy dev user."""
    conn = sqlite3.connect(str(data_dir / "app.db"))
    try:
        conn.executescript(
            """
            CREATE TABLE users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                openid TEXT UNIQUE NOT NULL,
                nickname TEXT NOT NULL DEFAULT '果农',
                avatar TEXT NOT NULL DEFAULT '',
                region_key TEXT NOT NULL DEFAULT '',
                mode TEXT NOT NULL DEFAULT 'dev',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                last_login_at TEXT NOT NULL
            );
            INSERT INTO users (openid, nickname, avatar, region_key, mode, created_at, updated_at, last_login_at)
            VALUES ('dev:legacy-client-01', '老用户', '', 'luochuan', 'dev',
                    '2026-12-14T10:00:00+08:00', '2026-12-14T10:00:00+08:00', '2026-12-14T10:00:00+08:00');
            """
        )
        conn.commit()
    finally:
        conn.close()


def test_register_success_and_password_login_same_uid(client, auth_env):
    response = register_user(client, "laowang_01", "secret123", " 王大爷 ")
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True and body["mode"] == "password" and body["isNew"] is True
    user = body["user"]
    assert set(user) == USER_KEYS
    assert user["username"] == "laowang_01"
    assert user["nickname"] == "王大爷"
    assert user["mode"] == "password"
    uid = user["id"]
    payload = decode_token_payload(body["token"])
    assert payload["uid"] == uid and payload["mode"] == "password"
    assert payload["exp"] - payload["iat"] == 30 * 24 * 60 * 60
    # per-user database is created (empty) on registration
    assert (auth_env / "users" / f"{uid}.db").is_file()
    me = client.get("/api/auth/me", headers=bearer(body["token"])).json()
    assert me["ok"] is True and me["user"]["username"] == "laowang_01"
    assert me["data"]["plots"] == [] and me["data"]["settings"] == {}

    # login with username/password (case-insensitive username) -> same uid
    login = password_login(client, "LaoWang_01", "secret123")
    assert login.status_code == 200
    lb = login.json()
    assert lb["ok"] is True and lb["mode"] == "password" and lb["isNew"] is False
    assert lb["user"]["id"] == uid and lb["user"]["username"] == "laowang_01"
    assert decode_token_payload(lb["token"])["mode"] == "password"
    me2 = client.get("/api/auth/me", headers=bearer(lb["token"])).json()
    assert me2["ok"] is True and me2["user"]["id"] == uid

    # status block: users count grows, no username/openid leaks
    health = client.get("/api/health").json()
    assert health["auth"] == {"mode": "dev", "configured": False, "users": 1}
    assert "laowang_01" not in json.dumps(health, ensure_ascii=False)
    assert "laowang_01" not in json.dumps(client.get("/api/integrations").json(), ensure_ascii=False)


def test_register_default_nickname_and_nickname_rules(client, auth_env):
    assert register_user(client, "user_a1").json()["user"]["nickname"] == "果农"
    exact = register_user(client, "user_b1", nickname="一二三四五六七八九十甲乙").json()
    assert exact["user"]["nickname"] == "一二三四五六七八九十甲乙"
    too_long = register_user(client, "user_c1", nickname="这个昵称实在是太长超过十二个字了").json()
    assert too_long["user"]["nickname"] == "果农"
    blank = register_user(client, "user_d1", nickname="   ").json()
    assert blank["user"]["nickname"] == "果农"
    non_string = register_user(client, "user_e1", nickname=123).json()
    assert non_string["user"]["nickname"] == "果农"


def test_register_duplicate_username_is_case_insensitive(client, auth_env):
    first = register_user(client, "laowang_01", "secret123").json()
    assert first["ok"] is True
    dup = register_user(client, "laowang_01", "different456").json()
    assert dup["ok"] is False and "已被注册" in dup["reason"] and "token" not in dup
    dup_case = register_user(client, "LAOWANG_01", "different456").json()
    assert dup_case["ok"] is False and "已被注册" in dup_case["reason"]
    # the failed attempts did not change the original password / create accounts
    assert password_login(client, "laowang_01", "secret123").json()["ok"] is True
    assert password_login(client, "laowang_01", "different456").json()["ok"] is False
    assert _users_count(client) == 1


def test_register_validation_username_and_password(client, auth_env):
    bad_usernames = [
        "ab", "a" * 21, "bad name", "中文用户名", "user-name", "user.name", "user@name", "", "   ",
        None, 12345, ["x"],
    ]
    for name in bad_usernames:
        response = client.post("/api/auth/register", json={"username": name, "password": "secret123"})
        assert response.status_code == 200, name
        body = response.json()
        assert body["ok"] is False and body["reason"] == auth_service.USERNAME_HINT, (name, body)

    bad_passwords = ["12345", "x" * 33, "", None, 123456, ["secret123"], {"a": 1}]
    for password in bad_passwords:
        response = client.post("/api/auth/register", json={"username": "valid_user_1", "password": password})
        assert response.status_code == 200, password
        body = response.json()
        assert body["ok"] is False and body["reason"] == auth_service.PASSWORD_HINT, (password, body)
    assert _users_count(client) == 0

    # inclusive boundaries are accepted
    for name, password in (("abc", "123456"), ("a" * 20, "x" * 32), ("User_123", "pass word 1")):
        body = client.post("/api/auth/register", json={"username": name, "password": password}).json()
        assert body["ok"] is True, (name, body)
    # surrounding spaces in a username are trimmed
    spaced = client.post("/api/auth/register", json={"username": "  spaced_user  ", "password": "secret123"}).json()
    assert spaced["ok"] is True and spaced["user"]["username"] == "spaced_user"


def test_register_bad_bodies_are_ok_false_not_500(client, auth_env):
    for raw in (b"{not json", b"[1,2]", b"null", b'"x"'):
        response = client.post("/api/auth/register", content=raw, headers={"Content-Type": "application/json"})
        assert response.status_code == 200, raw
        body = response.json()
        assert body["ok"] is False and body["reason"], raw
    empty = client.post("/api/auth/register", content=b"", headers={"Content-Type": "application/json"})
    assert empty.status_code == 200 and empty.json()["ok"] is False


def test_password_login_errors_uniform_and_no_auto_register(client, auth_env):
    assert register_user(client, "laowang_01", "secret123").json()["ok"] is True
    cases = [
        {"username": "laowang_01", "password": "wrong-pass"},
        {"username": "laowang_01", "password": "secret1234"},
        {"username": "ghost_user_99", "password": "secret123"},
        {"username": "laowang_01", "password": ""},
        {"username": "laowang_01"},
        {"password": "secret123"},
        {"username": "", "password": "secret123"},
        {"username": 123, "password": "secret123"},
        {"username": "laowang_01", "password": 123456},
        {"username": "laowang_01", "password": "abc"},
        {"username": "   ", "password": "secret123"},
    ]
    for payload in cases:
        response = client.post("/api/auth/login", json=payload)
        assert response.status_code == 200, payload
        assert response.json() == {"ok": False, "reason": PASSWORD_MISMATCH}, payload
    # nothing was auto-registered by the failed logins
    assert _users_count(client) == 1
    # the "ghost" username is still free to register afterwards
    assert register_user(client, "ghost_user_99", "secret123").json()["ok"] is True


def test_password_login_takes_priority_over_code_and_clientid(client, auth_env):
    reg = register_user(client, "laowang_01", "secret123").json()
    uid = reg["user"]["id"]
    ok = client.post(
        "/api/auth/login",
        json={"clientId": "client-should-not-be-used", "username": "laowang_01", "password": "secret123"},
    ).json()
    assert ok["ok"] is True and ok["mode"] == "password" and ok["user"]["id"] == uid
    bad = client.post(
        "/api/auth/login",
        json={"clientId": "client-should-not-be-used", "username": "laowang_01", "password": "wrong-pass"},
    ).json()
    assert bad == {"ok": False, "reason": PASSWORD_MISMATCH}
    assert _users_count(client) == 1  # no dev account was created / no fallback
    # without username/password the dev flow is untouched
    dev = do_login(client, "client-should-not-be-used")
    assert dev["mode"] == "dev" and dev["isNew"] is True
    assert _users_count(client) == 2


def test_username_case_is_preserved_but_lookup_is_case_insensitive(client, auth_env):
    reg = register_user(client, "CaseUser_1", "secret123").json()
    assert reg["user"]["username"] == "CaseUser_1"
    login = password_login(client, "caseuser_1", "secret123").json()
    assert login["ok"] is True and login["user"]["id"] == reg["user"]["id"]
    assert login["user"]["username"] == "CaseUser_1"


def test_bind_credentials_on_dev_account_keeps_uid_and_personal_data(client, auth_env):
    dev = do_login(client, "client-bind-aaaa")
    dev_token = dev["token"]
    uid = dev["user"]["id"]
    assert dev["user"]["username"] == ""
    snapshot = sample_snapshot()
    assert client.put("/api/auth/data", headers=bearer(dev_token), json=snapshot).json()["ok"] is True
    profile = client.put("/api/auth/profile", headers=bearer(dev_token), json={"nickname": "绑定农户"}).json()
    assert profile["user"]["username"] == ""

    bound = client.post(
        "/api/auth/credentials", headers=bearer(dev_token), json={"username": "bind_user_01", "password": "bindpass123"}
    )
    assert bound.status_code == 200
    body = bound.json()
    assert body["ok"] is True
    assert body["user"]["id"] == uid
    assert body["user"]["username"] == "bind_user_01"
    assert body["user"]["mode"] == "password"
    assert body["user"]["nickname"] == "绑定农户"

    # the old token still works for the same account with the same personal DB
    me = client.get("/api/auth/me", headers=bearer(dev_token)).json()
    assert me["ok"] is True and me["user"]["id"] == uid and me["user"]["username"] == "bind_user_01"
    assert me["data"]["plots"] == snapshot["plots"] and me["data"]["records"] == snapshot["records"]
    assert me["data"]["settings"] == snapshot["settings"]

    # password login -> same uid, mode password, data intact
    lg = password_login(client, "bind_user_01", "bindpass123").json()
    assert lg["ok"] is True and lg["mode"] == "password" and lg["user"]["mode"] == "password"
    assert lg["user"]["id"] == uid
    me_pw = client.get("/api/auth/me", headers=bearer(lg["token"])).json()
    assert me_pw["data"]["plots"] == snapshot["plots"] and me_pw["data"]["voiceConfig"] == snapshot["voiceConfig"]

    # the original dev login still resolves to the same account (now upgraded)
    dev2 = do_login(client, "client-bind-aaaa")
    assert dev2["isNew"] is False and dev2["mode"] == "dev"
    assert dev2["user"]["id"] == uid and dev2["user"]["username"] == "bind_user_01"
    assert dev2["user"]["mode"] == "password"
    assert _users_count(client) == 1


def test_credentials_modify_password_and_username(client, auth_env):
    dev = do_login(client, "client-bind-bbbb")
    token = dev["token"]
    uid = dev["user"]["id"]
    snapshot = sample_snapshot()
    assert client.put("/api/auth/data", headers=bearer(token), json=snapshot).json()["ok"] is True

    first = client.post(
        "/api/auth/credentials", headers=bearer(token), json={"username": "bind_user_02", "password": "firstpass1"}
    ).json()
    assert first["ok"] is True and first["user"]["id"] == uid

    # change the password (same username)
    changed = client.post(
        "/api/auth/credentials", headers=bearer(token), json={"username": "bind_user_02", "password": "secondpass2"}
    ).json()
    assert changed["ok"] is True and changed["user"]["id"] == uid
    assert password_login(client, "bind_user_02", "firstpass1").json() == {"ok": False, "reason": PASSWORD_MISMATCH}
    lg = password_login(client, "bind_user_02", "secondpass2").json()
    assert lg["ok"] is True and lg["user"]["id"] == uid

    # rename the username
    renamed = client.post(
        "/api/auth/credentials", headers=bearer(token), json={"username": "bind_user_03", "password": "secondpass2"}
    ).json()
    assert renamed["ok"] is True and renamed["user"]["username"] == "bind_user_03"
    assert password_login(client, "bind_user_02", "secondpass2").json() == {"ok": False, "reason": PASSWORD_MISMATCH}
    lg2 = password_login(client, "bind_user_03", "secondpass2").json()
    assert lg2["ok"] is True and lg2["user"]["id"] == uid
    me = client.get("/api/auth/me", headers=bearer(lg2["token"])).json()
    assert me["data"]["plots"] == snapshot["plots"] and me["user"]["username"] == "bind_user_03"
    assert _users_count(client) == 1


def test_credentials_conflict_validation_and_401(client, auth_env):
    a = do_login(client, "client-bind-cccc")
    b = do_login(client, "client-bind-dddd")
    assert client.post(
        "/api/auth/credentials", headers=bearer(a["token"]), json={"username": "taken_user_01", "password": "secret123"}
    ).json()["ok"] is True

    # B cannot take A's username (case-insensitive conflict)
    conflict = client.post(
        "/api/auth/credentials", headers=bearer(b["token"]), json={"username": "TAKEN_USER_01", "password": "secret123"}
    ).json()
    assert conflict["ok"] is False and "已被占用" in conflict["reason"]
    me_b = client.get("/api/auth/me", headers=bearer(b["token"])).json()
    assert me_b["user"]["username"] == "" and me_b["user"]["mode"] == "dev"  # unchanged

    for payload, expected in (
        ({"username": "ab", "password": "secret123"}, auth_service.USERNAME_HINT),
        ({"username": "ok_user_02", "password": "12345"}, auth_service.PASSWORD_HINT),
        ({"username": "ok_user_02"}, auth_service.PASSWORD_HINT),
        ({"password": "secret123"}, auth_service.USERNAME_HINT),
    ):
        response = client.post("/api/auth/credentials", headers=bearer(b["token"]), json=payload)
        assert response.status_code == 200
        body = response.json()
        assert body["ok"] is False and body["reason"] == expected, (payload, body)
    assert client.post("/api/auth/credentials", headers=bearer(b["token"]), json=["x"]).json()["ok"] is False
    assert client.post(
        "/api/auth/credentials",
        headers={**bearer(b["token"]), "Content-Type": "application/json"},
        content=b"{bad",
    ).json()["ok"] is False

    # 401 for missing / invalid bearer tokens
    assert client.post("/api/auth/credentials", json={"username": "ok_user_02", "password": "secret123"}).status_code == 401
    assert client.post(
        "/api/auth/credentials", headers=bearer("bad.token"), json={"username": "ok_user_02", "password": "secret123"}
    ).status_code == 401

    # the owner of the username is unaffected
    assert password_login(client, "taken_user_01", "secret123").json()["user"]["id"] == a["user"]["id"]


def test_wechat_account_can_bind_credentials(client, wechat_env, monkeypatch):
    monkeypatch.setattr(
        auth_wechat,
        "jscode2session",
        lambda *a, **k: auth_wechat.WechatResult(ok=True, openid="wx-openid-bind-1"),
    )
    wx = client.post("/api/auth/login", json={"code": "code-1", "nickname": "微信农户"}).json()
    assert wx["ok"] is True and wx["mode"] == "wechat"
    uid = wx["user"]["id"]
    token = wx["token"]
    snapshot = sample_snapshot()
    assert client.put("/api/auth/data", headers=bearer(token), json=snapshot).json()["ok"] is True

    bound = client.post(
        "/api/auth/credentials", headers=bearer(token), json={"username": "wx_user_01", "password": "wxpass123"}
    ).json()
    assert bound["ok"] is True
    assert bound["user"]["id"] == uid and bound["user"]["mode"] == "password"
    assert bound["user"]["username"] == "wx_user_01"

    lg = password_login(client, "wx_user_01", "wxpass123").json()
    assert lg["ok"] is True and lg["mode"] == "password" and lg["user"]["id"] == uid
    assert client.get("/api/auth/me", headers=bearer(lg["token"])).json()["data"]["plots"] == snapshot["plots"]

    # WeChat login still resolves to the same (upgraded) account
    wx2 = client.post("/api/auth/login", json={"code": "code-2"}).json()
    assert wx2["ok"] is True and wx2["mode"] == "wechat"
    assert wx2["user"]["id"] == uid and wx2["user"]["mode"] == "password" and wx2["user"]["username"] == "wx_user_01"
    assert _users_count(client) == 1
    conn = sqlite3.connect(str(wechat_env / "app.db"))
    try:
        row = conn.execute("SELECT openid, username, mode FROM users WHERE id = ?", (uid,)).fetchone()
    finally:
        conn.close()
    assert row == ("wx-openid-bind-1", "wx_user_01", "password")  # openid is kept on binding


def test_password_accounts_and_dev_accounts_do_not_interfere(client, auth_env):
    reg = register_user(client, "pw_user_01", "secret123", "密码农户").json()
    pw_uid, pw_token = reg["user"]["id"], reg["token"]
    dev = do_login(client, "client-dev-side-1")
    dev_uid, dev_token = dev["user"]["id"], dev["token"]
    assert pw_uid != dev_uid
    snap_pw = {"plots": [{"id": "pw_plot"}], "records": [], "activities": [], "settings": {"owner": "pw"}}
    snap_dev = {"plots": [{"id": "dev_plot"}], "records": [], "activities": [], "settings": {"owner": "dev"}}
    assert client.put("/api/auth/data", headers=bearer(pw_token), json=snap_pw).json()["ok"] is True
    assert client.put("/api/auth/data", headers=bearer(dev_token), json=snap_dev).json()["ok"] is True
    assert client.get("/api/auth/me", headers=bearer(dev_token)).json()["data"]["plots"] == snap_dev["plots"]
    assert client.get("/api/auth/me", headers=bearer(pw_token)).json()["data"]["plots"] == snap_pw["plots"]

    # dev login again: same dev uid, still no username, mode dev
    dev2 = do_login(client, "client-dev-side-1")
    assert dev2["isNew"] is False and dev2["user"]["id"] == dev_uid and dev2["mode"] == "dev"
    assert dev2["user"]["username"] == "" and dev2["user"]["mode"] == "dev"
    # a dev-only account cannot be logged into with username/password
    assert client.post(
        "/api/auth/login", json={"username": "client-dev-side-1", "password": "secret123"}
    ).json() == {"ok": False, "reason": PASSWORD_MISMATCH}
    # the password account does not collide with a dev clientId of the same text
    dev_named_like_user = do_login(client, "pw_user_01")
    assert dev_named_like_user["isNew"] is True and dev_named_like_user["user"]["id"] != pw_uid
    assert _users_count(client) == 3


def test_password_hash_storage_and_no_secret_leak(client, auth_env, caplog):
    caplog.set_level(logging.INFO, logger="apple.backend.auth")
    password = "SuperSecret_123"
    reg1 = register_user(client, "hash_user_01", password).json()
    reg2 = register_user(client, "hash_user_02", password).json()
    assert reg1["ok"] is True and reg2["ok"] is True

    conn = sqlite3.connect(str(auth_env / "app.db"))
    conn.row_factory = sqlite3.Row
    try:
        rows = {
            row["username"]: dict(row)
            for row in conn.execute("SELECT * FROM users WHERE username LIKE 'hash_user_%'")
        }
    finally:
        conn.close()
    hash1, hash2 = rows["hash_user_01"]["password_hash"], rows["hash_user_02"]["password_hash"]
    salt1, salt2 = rows["hash_user_01"]["password_salt"], rows["hash_user_02"]["password_salt"]
    for stored in (hash1, hash2):
        algo, iterations_text, digest_hex = stored.split("$", 2)
        assert algo == "pbkdf2_sha256"
        assert int(iterations_text) >= PBKDF2_ITERATIONS_MIN
        assert len(digest_hex) == 64 and int(digest_hex, 16) >= 0
        assert password not in stored
    assert hash1 != hash2 and salt1 != salt2  # random salt per account, same password
    assert len(bytes.fromhex(salt1)) == 16 and len(bytes.fromhex(salt2)) == 16
    assert auth_service.verify_password(password, hash1, salt1) is True
    assert auth_service.verify_password("wrong-password", hash1, salt1) is False
    assert auth_service.verify_password(password, hash2, salt1) is False
    weak = "pbkdf2_sha256$1000$" + hash1.split("$", 2)[2]
    assert auth_service.verify_password(password, weak, salt1) is False  # never accept < 120k iterations
    assert rows["hash_user_01"]["openid"].startswith("password:")  # internal placeholder, not returned

    responses = [
        reg1,
        reg2,
        password_login(client, "hash_user_01", password).json(),
        client.get("/api/auth/me", headers=bearer(reg1["token"])).json(),
        client.put("/api/auth/profile", headers=bearer(reg1["token"]), json={"nickname": "哈希"}).json(),
        client.get("/api/health").json(),
        client.get("/api/integrations").json(),
        client.post(
            "/api/auth/credentials", headers=bearer(reg1["token"]), json={"username": "hash_user_01", "password": password}
        ).json(),
    ]
    serialized = json.dumps(responses, ensure_ascii=False)
    for secret in (password, hash1, hash2, salt1, salt2, "pbkdf2", "password_hash", "password_salt", "openid"):
        assert secret not in serialized, secret

    log_text = "\n".join(record.getMessage() for record in caplog.records)
    for secret in (password, hash1, hash2, salt1, salt2, "pbkdf2"):
        assert secret not in log_text, secret


def test_round5_database_is_migrated_in_place(client, auth_env):
    _make_round5_db(auth_env)
    conn = sqlite3.connect(str(auth_env / "app.db"))
    try:
        before = {row[1] for row in conn.execute("PRAGMA table_info(users)")}
    finally:
        conn.close()
    assert "username" not in before and "password_hash" not in before

    # the first auth request triggers the ALTER TABLE migration; legacy dev login still works
    dev = do_login(client, "legacy-client-01")
    assert dev["ok"] is True and dev["isNew"] is False and dev["mode"] == "dev"
    assert dev["user"]["id"] == 1 and dev["user"]["nickname"] == "老用户"
    assert dev["user"]["regionKey"] == "luochuan"
    assert dev["user"]["username"] == "" and dev["user"]["mode"] == "dev"

    conn = sqlite3.connect(str(auth_env / "app.db"))
    try:
        cols = [row[1] for row in conn.execute("PRAGMA table_info(users)")]
        indexes = [row[1] for row in conn.execute("PRAGMA index_list(users)")]
        legacy = conn.execute(
            "SELECT id, openid, username, password_hash, password_salt, nickname FROM users WHERE id = 1"
        ).fetchone()
    finally:
        conn.close()
    assert cols == [
        "id", "openid", "nickname", "avatar", "region_key", "mode",
        "created_at", "updated_at", "last_login_at",
        "username", "password_hash", "password_salt",
    ]
    assert any(name and "username" in name for name in indexes)
    assert legacy == (1, "dev:legacy-client-01", None, None, None, "老用户")

    # the legacy account has no password until it binds one
    assert client.post(
        "/api/auth/login", json={"username": "legacy-client-01", "password": "secret123"}
    ).json() == {"ok": False, "reason": PASSWORD_MISMATCH}

    # new password account can register on the migrated DB
    new = register_user(client, "migrated_user_01", "secret123").json()
    assert new["ok"] is True and new["user"]["id"] == 2
    # the legacy account can bind credentials in place (uid 1, no new user)
    bound = client.post(
        "/api/auth/credentials", headers=bearer(dev["token"]), json={"username": "legacy_bound", "password": "legacy123"}
    ).json()
    assert bound["ok"] is True and bound["user"]["id"] == 1 and bound["user"]["username"] == "legacy_bound"
    lg = password_login(client, "legacy_bound", "legacy123").json()
    assert lg["ok"] is True and lg["user"]["id"] == 1 and lg["user"]["username"] == "legacy_bound"

    # migration is idempotent; dev login still resolves to the upgraded account
    dev_again = do_login(client, "legacy-client-01")
    assert dev_again["ok"] is True and dev_again["user"]["id"] == 1
    assert dev_again["user"]["username"] == "legacy_bound" and dev_again["user"]["mode"] == "password"
    assert dev_again["mode"] == "dev"
    assert _users_count(client) == 2


def test_me_and_profile_expose_username_and_profile_cannot_change_it(client, auth_env):
    reg = register_user(client, "profile_pw_01", "secret123", "初始").json()
    token = reg["token"]
    uid = reg["user"]["id"]
    me = client.get("/api/auth/me", headers=bearer(token)).json()
    assert me["user"]["username"] == "profile_pw_01"

    prof = client.put(
        "/api/auth/profile",
        headers=bearer(token),
        json={"nickname": "改名", "username": "hacker_name", "avatar": "https://example.test/a.png"},
    ).json()
    assert prof["ok"] is True
    assert prof["user"]["nickname"] == "改名" and prof["user"]["avatar"] == "https://example.test/a.png"
    assert prof["user"]["username"] == "profile_pw_01"  # only /api/auth/credentials changes it
    assert password_login(client, "profile_pw_01", "secret123").json()["user"]["id"] == uid
    assert password_login(client, "hacker_name", "secret123").json() == {"ok": False, "reason": PASSWORD_MISMATCH}


def test_password_login_does_not_overwrite_profile(client, auth_env):
    reg = register_user(client, "profile_pw_02", "secret123", "初始昵称").json()
    token = reg["token"]
    assert client.put(
        "/api/auth/profile", headers=bearer(token), json={"nickname": "新昵称", "regionKey": "luochuan"}
    ).json()["ok"] is True
    lg = password_login(client, "profile_pw_02", "secret123").json()
    assert lg["ok"] is True and lg["isNew"] is False
    assert lg["user"]["nickname"] == "新昵称" and lg["user"]["regionKey"] == "luochuan"
    assert lg["user"]["username"] == "profile_pw_02"
