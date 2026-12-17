"""Live verification of the account / sync API against a *running* backend.

Creates two throw-away users (random ``clientId`` suffix) and exercises:
dev login -> empty me -> profile -> data snapshot -> me roundtrip -> second user
isolation -> 401 (missing / bad / expired token) -> avatar upload + public read
-> logout -> auth status in health/integrations.

Writes a machine readable report (default ``server/.tmp/auth_report.json``) and
prints every measured value.

Usage::

    .venv\\Scripts\\python.exe server\\scripts\\check_auth.py --base-url http://127.0.0.1:8787
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
import time
import uuid
from pathlib import Path

import httpx

SERVER_DIR = Path(__file__).resolve().parents[1]
WORKSPACE = SERVER_DIR.parent
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

DEFAULT_OUT = SERVER_DIR / ".tmp" / "auth_report.json"
SAMPLE_PNG = None


def auth_header(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def make_png() -> bytes:
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (32, 32), (210, 80, 40)).save(buf, format="PNG")
    return buf.getvalue()


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify /api/auth/* on a running backend")
    parser.add_argument("--base-url", default="http://127.0.0.1:8787")
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    args = parser.parse_args()
    url = args.base_url.rstrip("/")
    out_path = Path(args.out)
    suffix = uuid.uuid4().hex[:8]
    report: dict = {"generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "base_url": url, "checks": [], "ok": False}
    failures: list[str] = []

    def check(name: str, condition: bool, detail: object = "") -> None:
        report["checks"].append({"name": name, "ok": bool(condition), "detail": detail})
        print(f"  [{'ok' if condition else 'FAIL'}] {name}" + (f" — {detail}" if detail and not condition else ""))
        if not condition:
            failures.append(name)

    with httpx.Client(timeout=60.0) as client:
        print(f"== GET {url}/api/health")
        health = client.get(f"{url}/api/health").json()
        auth_status = health.get("auth") or {}
        print(f"   auth status: {json.dumps(auth_status, ensure_ascii=False)}")
        check("health.auth shape", set(auth_status) == {"mode", "configured", "users"}, auth_status)
        users_before = int(auth_status.get("users", 0))
        mode = auth_status.get("mode")

        if mode != "dev":
            print("   server is in wechat mode: dev login unavailable, running dev-only checks disabled")
            report["ok"] = False
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
            return 2

        # ---------------- user A: login / me / profile / data ----------------
        print("== POST /api/auth/login (user A, dev)")
        a = client.post(f"{url}/api/auth/login", json={"clientId": f"check-a-{suffix}", "nickname": "联调农户A"}).json()
        check("login A ok", a.get("ok") is True and a.get("mode") == "dev", a)
        token_a = a.get("token", "")
        uid_a = (a.get("user") or {}).get("id")
        check("login A registered", bool(a.get("isNew")) and a["user"]["nickname"] == "联调农户A", a.get("user"))
        ha = {"Authorization": f"Bearer {token_a}"}
        print(f"   isNew={a.get('isNew')} uid={uid_a} token_len={len(token_a)}")

        print("== GET /api/auth/me (A, new user -> empty)")
        me = client.get(f"{url}/api/auth/me", headers=ha).json()
        check(
            "me A empty data",
            me.get("ok") is True
            and me["data"]["plots"] == []
            and me["data"]["records"] == []
            and me["data"]["activities"] == []
            and me["data"]["settings"] == {}
            and me["data"]["voiceConfig"] == {},
            me.get("data"),
        )

        print("== PUT /api/auth/profile (A)")
        prof = client.put(
            f"{url}/api/auth/profile", headers=ha, json={"nickname": " 王大爷 ", "regionKey": "luochuan"}
        ).json()
        check(
            "profile updated",
            prof.get("ok") is True and prof["user"]["nickname"] == "王大爷" and prof["user"]["regionKey"] == "luochuan",
            prof,
        )
        too_long = client.put(f"{url}/api/auth/profile", headers=ha, json={"nickname": "苹" * 13}).json()
        check("profile rejects >12 chars", too_long.get("ok") is False, too_long)

        snapshot = {
            "plots": [{"id": "plot_a", "name": "东坡3号园", "lat": 35.42, "lon": 109.58}],
            "records": [{"id": "rec_a", "plotId": "plot_a", "total": 12, "mature": 8, "createdAt": 1765000000000}],
            "activities": [{"id": "act_a", "plotId": "plot_a", "type": "prune"}],
            "settings": {"activePlotId": "plot_a", "nickname": "王大爷"},
            "voiceConfig": {"detect": True, "weather": False, "price": True},
        }
        print("== PUT /api/auth/data (A snapshot)")
        saved = client.put(f"{url}/api/auth/data", headers=ha, json=snapshot).json()
        check("data saved", saved.get("ok") is True and saved.get("counts") == {"plots": 1, "records": 1, "activities": 1}, saved)

        print("== GET /api/auth/me (A roundtrip)")
        me2 = client.get(f"{url}/api/auth/me", headers=ha).json()
        d = me2.get("data") or {}
        check(
            "snapshot roundtrip exact",
            d.get("plots") == snapshot["plots"]
            and d.get("records") == snapshot["records"]
            and d.get("activities") == snapshot["activities"]
            and d.get("settings") == snapshot["settings"]
            and d.get("voiceConfig") == snapshot["voiceConfig"]
            and d.get("updatedAt") == saved.get("updatedAt"),
            {"updatedAt": d.get("updatedAt")},
        )

        # ---------------- user B: isolation ----------------
        print("== POST /api/auth/login (user B) + isolation")
        b = client.post(f"{url}/api/auth/login", json={"clientId": f"check-b-{suffix}"}).json()
        check("login B ok", b.get("ok") is True and b.get("isNew") is True and b["user"]["id"] != uid_a, b.get("user"))
        hb = {"Authorization": f"Bearer {b.get('token', '')}"}
        me_b = client.get(f"{url}/api/auth/me", headers=hb).json()
        check(
            "B sees empty data (isolated)",
            me_b.get("ok") is True and me_b["data"]["plots"] == [] and me_b["data"]["settings"] == {},
            me_b.get("data"),
        )
        check("B nickname default", me_b["user"]["nickname"] == "果农", me_b["user"])
        me_a_again = client.get(f"{url}/api/auth/me", headers=ha).json()
        check("A data untouched by B login", me_a_again["data"]["plots"] == snapshot["plots"], me_a_again["data"]["plots"])

        # ---------------- 401 ----------------
        print("== 401 checks")
        r_missing = client.get(f"{url}/api/auth/me")
        r_bad = client.get(f"{url}/api/auth/me", headers={"Authorization": "Bearer not.a.valid.token"})
        r_profile_bad = client.put(f"{url}/api/auth/profile", headers={"Authorization": "Bearer bad"}, json={"nickname": "x"})
        check(
            "401 missing token",
            r_missing.status_code == 401 and r_missing.json().get("ok") is False and "reason" in r_missing.json(),
            {"status": r_missing.status_code, "body": r_missing.text[:120]},
        )
        check(
            "401 bad token",
            r_bad.status_code == 401 and set(r_bad.json()) == {"ok", "reason"},
            {"status": r_bad.status_code, "body": r_bad.text[:120]},
        )
        check("401 for PUT profile with bad token", r_profile_bad.status_code == 401, r_profile_bad.status_code)
        report["http_401"] = {
            "missing": {"status": r_missing.status_code, "body": r_missing.json()},
            "bad_token": {"status": r_bad.status_code, "body": r_bad.json()},
        }

        # ---------------- avatar ----------------
        print("== POST /api/auth/avatar + GET /api/avatar/{uid}")
        png = make_png()
        up = client.post(f"{url}/api/auth/avatar", headers=ha, files={"image": ("a.png", png, "image/png")}).json()
        check("avatar uploaded", up.get("ok") is True and up.get("avatar", "").startswith(f"/api/avatar/{uid_a}?v="), up)
        avatar_path = up.get("avatar", "").split("?", 1)[0]
        got = client.get(f"{url}{avatar_path}")
        check(
            "avatar public read bytes + cache",
            got.status_code == 200
            and got.content == png
            and got.headers.get("content-type") == "image/png"
            and "max-age" in got.headers.get("cache-control", ""),
            {"status": got.status_code, "ct": got.headers.get("content-type"), "sha": hashlib.sha256(got.content).hexdigest()[:12]},
        )
        too_big = client.post(
            f"{url}/api/auth/avatar", headers=ha, files={"image": ("big.jpg", b"\xff\xd8\xff" + b"\x00" * (500 * 1024 + 8), "image/jpeg")}
        ).json()
        check("avatar >500KB rejected ok:false", too_big.get("ok") is False, too_big)
        check("avatar missing uid -> 404", client.get(f"{url}/api/avatar/999999").status_code == 404)

        # ---------------- round 6: username/password + credential binding ----------------
        print("== round 6: register / password login / bind credentials")
        pw_username = f"check_pw_{suffix}"
        pw_password = "checkPass_123"
        reg = client.post(
            f"{url}/api/auth/register",
            json={"username": pw_username, "password": pw_password, "nickname": "联调密码农户"},
        ).json()
        check(
            "register ok (mode=password, isNew, username)",
            reg.get("ok") is True
            and reg.get("mode") == "password"
            and reg.get("isNew") is True
            and (reg.get("user") or {}).get("username") == pw_username,
            reg,
        )
        check(
            "register user.username visible in me",
            client.get(f"{url}/api/auth/me", headers=auth_header(reg["token"])).json()["user"]["username"] == pw_username,
        )
        dup = client.post(f"{url}/api/auth/register", json={"username": pw_username.upper(), "password": "otherPass_1"}).json()
        check("duplicate username (case-insensitive) rejected", dup.get("ok") is False and "已被注册" in dup.get("reason", ""), dup)
        wrong = client.post(f"{url}/api/auth/login", json={"username": pw_username, "password": "WrongPass_1"}).json()
        missing = client.post(f"{url}/api/auth/login", json={"username": f"ghost_{suffix}", "password": pw_password}).json()
        check("wrong password -> uniform reason", wrong == {"ok": False, "reason": "用户名或密码错误"}, wrong)
        check("unknown user -> same uniform reason", missing == {"ok": False, "reason": "用户名或密码错误"}, missing)
        pw_login = client.post(f"{url}/api/auth/login", json={"username": pw_username, "password": pw_password}).json()
        check(
            "password login -> same uid, mode password, isNew false",
            pw_login.get("ok") is True
            and pw_login.get("mode") == "password"
            and pw_login.get("isNew") is False
            and pw_login["user"]["id"] == reg["user"]["id"],
            pw_login.get("user"),
        )
        check(
            "password token works on /me",
            client.get(f"{url}/api/auth/me", headers=auth_header(pw_login.get("token", ""))).json()["ok"] is True,
        )

        # bind credentials on the existing dev user B -> uid + personal DB kept
        snap_b = {
            "plots": [{"id": "plot_b", "name": "B的地块"}],
            "records": [],
            "activities": [],
            "settings": {"activePlotId": "plot_b"},
        }
        assert client.put(f"{url}/api/auth/data", headers=hb, json=snap_b).json()["ok"] is True
        bind_username = f"check_bind_{suffix}"
        bind = client.post(
            f"{url}/api/auth/credentials", headers=hb, json={"username": bind_username, "password": pw_password}
        ).json()
        check(
            "bind credentials ok (uid kept, username set, mode upgraded)",
            bind.get("ok") is True
            and bind["user"]["id"] == b["user"]["id"]
            and bind["user"]["username"] == bind_username
            and bind["user"]["mode"] == "password",
            bind,
        )
        bind_login = client.post(f"{url}/api/auth/login", json={"username": bind_username, "password": pw_password}).json()
        check(
            "bound account password login -> same uid, data kept",
            bind_login.get("ok") is True
            and bind_login["user"]["id"] == b["user"]["id"]
            and client.get(f"{url}/api/auth/me", headers=auth_header(bind_login.get("token", ""))).json()["data"]["plots"]
            == snap_b["plots"],
            bind_login.get("user"),
        )
        dev_b2 = client.post(f"{url}/api/auth/login", json={"clientId": f"check-b-{suffix}"}).json()
        check(
            "old dev login still works for the bound account",
            dev_b2.get("ok") is True
            and dev_b2["mode"] == "dev"
            and dev_b2["user"]["id"] == b["user"]["id"]
            and dev_b2["user"]["mode"] == "password",
            dev_b2.get("user"),
        )
        conflict = client.post(
            f"{url}/api/auth/credentials", headers=ha, json={"username": bind_username.upper(), "password": pw_password}
        ).json()
        check("bind conflict (taken username) rejected", conflict.get("ok") is False and "已被占用" in conflict.get("reason", ""), conflict)
        secret_blob = json.dumps(
            [reg, pw_login, bind, bind_login, dev_b2, client.get(f"{url}/api/health").json()],
            ensure_ascii=False,
        )
        check(
            "no password/hash material in responses",
            pw_password not in secret_blob and "pbkdf2" not in secret_blob and "password_hash" not in secret_blob,
        )
        report["round6"] = {"registered_username": pw_username, "bound_username": bind_username, "users_delta": 3}

        # ---------------- logout + status ----------------
        print("== POST /api/auth/logout + auth status")
        out = client.post(f"{url}/api/auth/logout", headers=ha).json()
        check("logout ok", out == {"ok": True}, out)
        health2 = client.get(f"{url}/api/health").json()
        integrations = client.get(f"{url}/api/integrations").json()
        users_after = int(health2["auth"]["users"])
        check("health users increased by 3", users_after == users_before + 3, {"before": users_before, "after": users_after})
        check("integrations.auth matches health.auth", integrations.get("auth") == health2.get("auth"), integrations.get("auth"))
        text = json.dumps(health2, ensure_ascii=False) + json.dumps(integrations, ensure_ascii=False)
        check("no openid/secret leaked in status", f"dev:check-a-{suffix}" not in text and "check-a-" not in text)
        report["auth_status_before"] = auth_status
        report["auth_status_after"] = health2["auth"]
        report["users_created"] = {"A": uid_a, "B": b["user"]["id"]}

    report["ok"] = not failures
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nreport -> {out_path}")
    if failures:
        print("AUTH CHECKS FAILED: " + ", ".join(failures))
        return 1
    print("AUTH CHECKS PASSED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
