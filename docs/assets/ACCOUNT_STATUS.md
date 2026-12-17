# Account Backend Status — WeChat/dev/password login + per-user SQLite + data sync

**Status: DONE — round 5 (WeChat/dev login, per-user DB, sync) and round 6
(username/password register/login + credential binding) implemented and verified
with real HTTP calls.**
Generated: 2026-12-15 (Asia/Shanghai). Scope: `server/auth/`, `server/app.py`,
`server/scripts/check_auth.py`, `server/tests/test_auth.py`, `.env.example`,
`server/.gitignore`, `server/README.md` §12. Contract: [`docs/ACCOUNT_SYNC.md`](../ACCOUNT_SYNC.md) §1 + §8.1.

## 1. Result summary

| item | result |
|---|---|
| dev login (`clientId` → `dev:<clientId>`) auto-register, `isNew`, default `果农` | **verified** (real HTTP, temp data dir) |
| HMAC-SHA256 token, 30 days, `AUTH_SECRET` or `server/data/.auth_secret` | **verified**; payload `{uid, mode, iat, exp, jti}`, `exp-iat == 2592000` |
| 401 for missing / malformed / tampered / wrong-secret / expired / ghost-user tokens | **verified** (all endpoints; body `{ok:false, reason}`) |
| central `app.db` users table + per-user `users/<uid>.db` (profile/plots/records/activities/settings) + `avatars/` | **verified** (files on disk, schemas inspected with sqlite3) |
| `me` empty for new user; profile update; snapshot roundtrip exact (incl. array order, settings, voiceConfig, updatedAt) | **verified** |
| 2-user isolation (data + profile), no foreign uid accepted | **verified** |
| limits/validation: plots≤200, records≤2000, activities≤5000, JSON≤4 MB, arrays/objects, id required/unique, bad JSON, non-object, raw >5 MB | **verified** — all HTTP 200 `{ok:false}`, no partial write |
| avatar upload jpg/png/webp ≤500 KB, public read + long cache, 404, replace across formats | **verified** (real PNG/JPG/WEBP bytes) |
| logout (stateless, valid token required) | **verified** |
| `auth:{mode,configured,users}` in `/api/health` + `/api/integrations`, no openid/secret leak | **verified** |
| WeChat mode (`jscode2session`) success / failure **without downgrade** / `AUTH_MODE` variants / secret redaction | **verified with a faked upstream** (no real AppID/secret here) |
| **round 6**: register / password login / credential binding / migration / PBKDF2 / no-secret-leak | **verified** — see §8 |
| test suite | `cmd /c tests\run_tests.cmd` → **118 passed, 3 skipped** (121 = 81 previous + 40 accounts; 3 skips are the real-SAPI voice tests, unchanged) |

## 2. Live HTTP evidence (temp instance on port 8790, temp data dir)

Run against a separate uvicorn on `127.0.0.1:8790` with
`APPLE_DATA_DIR=.tmp\auth-e2e\data`, `APPLE_ENV_FILE=.tmp\auth-e2e\missing.env`,
`AUTH_MODE=dev` — the production instance on 8787 was not touched, and
`server/data` was never created. Literal `curl.exe` transcript:
`.tmp/auth-e2e/curl_evidence.txt` (runtime scratch, git-ignored);
`server/scripts/check_auth.py` report: `server/.tmp/auth_report.json`
(**`AUTH CHECKS PASSED`**, 25/25 checks).

```
1) POST /api/auth/login {"clientId":"curl-client-aaaa","nickname":"牛大爷"}
   -> {"ok":true,"mode":"dev","isNew":true,"token":"…(119 chars)…",
       "user":{"id":3,"nickname":"牛大爷","avatar":"","regionKey":"","mode":"dev",
               "createdAt":"2026-12-15T14:44:12+08:00","lastLoginAt":"2026-12-15T14:44:12+08:00"}}
2) GET /api/auth/me (new user)
   -> {"ok":true,…,"data":{"plots":[],"records":[],"activities":[],"settings":{},"voiceConfig":{},"updatedAt":""}}
3) PUT /api/auth/profile {"nickname":" 牛大爷 ","regionKey":"luochuan"}
   -> {"ok":true,"user":{…"nickname":"牛大爷","regionKey":"luochuan"…}}
   nickname 13 chars -> {"ok":false,"reason":"nickname too long (max 12 characters)"} (HTTP 200)
4) PUT /api/auth/data {plots:[plot_a], records:[rec_a], activities:[act_a],
                       settings:{activePlotId:"plot_a",nickname:"牛大爷"}, voiceConfig:{detect:true}}
   -> {"ok":true,"updatedAt":"2026-12-15T14:44:12+08:00","counts":{"plots":1,"records":1,"activities":1}}
5) GET /api/auth/me -> plots/records/activities/settings/voiceConfig/updatedAt exactly equal (roundtrip)
6) POST /api/auth/login {"clientId":"curl-client-bbbb"} -> uid=4, isNew=true, nickname 果农
7) GET /api/auth/me (user B) -> {"plots":[],"records":[],"activities":[],"settings":{},"voiceConfig":{}}
   -> A's snapshot still intact (plots present)
9) GET /api/auth/me (no token)   -> HTTP 401 {"ok":false,"reason":"missing bearer token"}
10) GET /api/auth/me (bad token) -> HTTP 401 {"ok":false,"reason":"malformed token"}
11) POST /api/auth/avatar -F image=@avatar.png -> {"ok":true,"avatar":"/api/avatar/3?v=1797317053413"}
12) GET /api/avatar/3?v=… (no token) -> HTTP 200 image/png, 101 bytes (SHA-256 matched upload),
        cache-control: public, max-age=604800, immutable, etag/last-modified present
13) POST /api/auth/logout -> {"ok":true}
14) GET /api/health -> "auth":{"mode":"dev","configured":false,"users":4}
```

`check_auth.py` additionally verified: profile >12 chars rejected, avatar >500 KB
rejected `ok:false`, `/api/avatar/999999` → 404, `PUT /api/auth/profile` with a
bad token → 401, `/api/integrations.auth == /api/health.auth`, no openid in
status payloads.

## 3. Storage evidence

Temp data dir after the e2e run contained: `app.db`, `users/1.db … users/4.db`,
`avatars/3.png`, `.auth_secret`. Inspected with `sqlite3`:

* `app.db` columns exactly
  `id, openid, nickname, avatar, region_key, mode, created_at, updated_at, last_login_at`;
  rows e.g. `(3, 'dev:curl-client-aaaa', '牛大爷', …, 'dev')`;
* `users/<uid>.db` tables `profile, plots, records, activities, settings`;
  `records.created_at_ts` stored as `1765000000.0` (ms → s); `profile` mirrors
  nickname/avatar/regionKey; `settings.payload` = `{settings, voiceConfig, updatedAt}`;
* `server/data` was absent at the end of the round-5 session (no real user data in
  the repo). After the Lead restarted the backend it exists locally as runtime
  data only (`app.db`, `users/`, `avatars/`, `.auth_secret`); it is ignored by
  `server/.gitignore` and must never be committed.
  `server/.gitignore` ignores `data/` (plus `.tmp/`, `__pycache__/`, `*.pyc`).
  Root `.gitignore` is outside this task's write scope — adding `server/data/`
  there as well is optional (the nested `.gitignore` already covers it).

## 4. WeChat login (jscode2session) — verified with a faked upstream

No real `WECHAT_APPID`/`WECHAT_SECRET` exists in this environment, so the
WeChat path was exercised by monkeypatching `auth.wechat.jscode2session`
(and `integrations.http.get_json` for the parser):

* configured + `AUTH_MODE=auto` → login with `code` hits the upstream with
  `appid/secret/js_code/grant_type=authorization_code`; `mode:"wechat"`,
  `isNew` works, re-login keeps profile, token payload `mode:"wechat"`,
  openid stored only in `app.db` and never returned;
* upstream error (`errcode 40029`, timeout, missing openid, non-object body) ⇒
  HTTP 200 `{"ok":false,"reason":"wechat login failed: …"}` — **no token, no
  user, no fallback to dev**; sending only `clientId` in wechat mode is rejected
  with `code is required`;
* `AUTH_MODE=dev` with credentials present → dev login, upstream not called;
* `AUTH_MODE=wechat` without credentials ⇒ `auth.mode:"wechat", configured:false`
  and login fails closed with `wechat login is not configured …`;
* upstream error text echoing the secret is redacted to `***`; `session_key`
  is never stored or returned.

**To enable real WeChat login**: put `WECHAT_APPID`, `WECHAT_SECRET` (and
optionally `AUTH_SECRET`, `AUTH_MODE=auto`) into `server/.env`, restart the
backend, confirm `/api/health` → `auth: {mode:"wechat", configured:true, users:N}`.
Without the two values the backend stays in dev mode automatically.

## 5. Verification commands

```powershell
# 121 tests: 40 account cases use a temp APPLE_DATA_DIR + faked WeChat upstream
server\tests\run_tests.cmd

# live check against a running backend (creates 3 throw-away users: check-a-*, check-b-*,
# check_pw_*; writes server/.tmp/auth_report.json)
.venv\Scripts\python.exe server\scripts\check_auth.py --base-url http://127.0.0.1:8787
```

To avoid writing throw-away users into the real data dir, run the check
against a temporary instance, as done here:

```powershell
$env:APPLE_DATA_DIR = "$PWD\.tmp\auth-demo\data"; $env:AUTH_MODE = "dev"
cd server; ..\.venv\Scripts\python.exe -m uvicorn app:app --host 127.0.0.1 --port 8790
# other shell:
.venv\Scripts\python.exe server\scripts\check_auth.py --base-url http://127.0.0.1:8790
```

## 6. Limitations (honest list)

1. **dev mode is not real authentication** — a `clientId` is the identity; use
   WeChat mode for real users (`AUTH_MODE=wechat` fails closed without keys).
2. **Real `jscode2session` was not called** (no AppID/secret here); the request
   shape, response parsing, error handling and redaction are unit-tested with a
   fake upstream and use the standard WeChat endpoint.
3. **Stateless tokens**: logout only tells the client to drop the token; there
   is no revocation list — tokens stay valid up to 30 days unless the user row
   is deleted.
4. **No rate limiting / admin user list**; avatars are public by uid (needed for
   `<image src>`); only the owner's bearer token can read/write personal data.
5. Snapshot elements must be objects with a unique non-empty string `id`;
   extra top-level keys in `PUT /api/auth/data` are ignored; no schema
   versioning/migration.
6. 8787 was not restarted or touched by this task; at the end of the session it
   was not listening (Lead restarts it). The verification instance used 8790
   and was stopped afterwards.

## 7. Round 6 implementation files

| file | change |
|---|---|
| `server/auth/store.py` | `users` schema + `_USER_COLUMNS` migration (ALTER TABLE + unique index `ux_users_username`); `_user_dict`/`public_user` expose `username`; `get_user_by_username` (case-insensitive), `get_password_material`, `create_password_user` (synthetic `password:<random>` openid), `set_credentials` |
| `server/auth/service.py` | `register`, `_login_password`, `update_credentials`, `hash_password`/`verify_password` (PBKDF2-HMAC-SHA256 200k), `_burn_password_time`, login priority (`username`/`password` → password flow), `auth_mode` vs `user.mode`, `make_token(user, mode)` |
| `server/auth/tokens.py` | token `mode` accepts `"password"` (keeps the existing `jti`) |
| `server/app.py` | `POST /api/auth/register`, `POST /api/auth/credentials`; index/docstring updated; no change to health/401 handling |
| `server/tests/test_auth.py` | +17 round-6 cases (40 auth cases total); updated `USER_KEYS` / schema assertions |
| `server/scripts/check_auth.py` | +12 round-6 live checks (register, duplicate, wrong/unknown password, password login, binding, dev login after binding, conflict, no-secret-leak) |
| `server/README.md` | §12.8 (contract, semantics, PBKDF2, **security guidance: HTTPS / rate limiting / strong passwords**), counts 121 |
| `docs/assets/ACCOUNT_STATUS.md` | this section |

No new dependency (stdlib `hashlib`/`hmac`/`secrets`/`sqlite3`), no new env var
(`WECHAT_*`, `AUTH_*`, `APPLE_DATA_DIR` unchanged), no change to `/api/health`
or 401 semantics.

## 8. Round 6 evidence (username/password + credential binding)

### 8.1 Tests

`cmd /c tests\run_tests.cmd` → **118 passed, 3 skipped** (121 tests; all 40
account cases pass — 23 from round 5 + 17 new; the 3 skips are the unchanged
real-SAPI voice tests). New cases cover: register success / default nickname /
duplicate (case-insensitive) / username & password validation / bad bodies;
password login same uid; wrong password vs unknown user vs empty/malformed
fields → identical `{"ok":false,"reason":"用户名或密码错误"}`; no auto-register;
password priority over `clientId`/`code`; case-insensitive lookup with
preserved casing; binding on dev account (uid, token, personal data kept);
password & username modification; conflict/validation/401; binding on a WeChat
account; password vs dev accounts independent; PBKDF2 storage + no leak in
responses/logs; round-5 DB migration in place; `username` in me/profile and
profile cannot change it; login does not overwrite profile.

### 8.2 Migration dry-run on a copy of the real database

Copied the Lead's live `server/data/app.db` (round-5 schema, **14 dev users**)
into `.tmp`, never touching the original:

```
columns BEFORE: id, openid, nickname, avatar, region_key, mode, created_at, updated_at, last_login_at
users: 14  modes: {dev: 14}
columns AFTER : ... + username, password_hash, password_salt
indexes      : sqlite_autoindex_users_1, ux_users_username
users after  : 14  modes: {dev: 14}  | rows with NULL username+hash: 14
user 1 after migration: {'id': 1, 'username': '', 'nickname': '演示农户', 'mode': 'dev', ...}
idempotent re-run OK — copy deleted, real server/data untouched
```

### 8.3 Live curl evidence (temp instance on 8790 + temp data dir)

Full transcript: `.tmp/auth-e2e6/curl_evidence6.txt` (runtime scratch);
`check_auth.py` → **`AUTH CHECKS PASSED`** (35/35 checks incl. round 6).

```
1) POST /api/auth/register {"username":"curl_pw_390117","password":"CurlPass_123","nickname":"密码农户"}
   -> {"ok":true,"mode":"password","isNew":true,"token":"…(154 chars)…",
       "user":{"id":7,"username":"curl_pw_390117","nickname":"密码农户","avatar":"","regionKey":"",
               "mode":"password","createdAt":"2026-12-15T17:13:41+08:00","lastLoginAt":"2026-12-15T17:13:41+08:00"}}
2) duplicate register (username upper-cased)
   -> HTTP 200 {"ok":false,"reason":"用户名已被注册"}
3) POST /api/auth/login wrong password
   -> HTTP 200 {"ok":false,"reason":"用户名或密码错误"}
4) POST /api/auth/login unknown user
   -> HTTP 200 {"ok":false,"reason":"用户名或密码错误"}
5) POST /api/auth/login correct {"username":"curl_pw_390117","password":"CurlPass_123"}
   -> {"ok":true,"mode":"password","isNew":false,"user":{id:7,username:"curl_pw_390117",mode:"password",…}}  (same uid)
6) GET /api/auth/me (password token)
   -> user.username "curl_pw_390117", user.mode "password", data empty
7) dev login B -> uid 8, user.username "", user.mode "dev"
8) PUT /api/auth/data (B) -> {"ok":true,"updatedAt":"2026-12-15T17:13:41+08:00","counts":{"plots":1,"records":1,"activities":0}}
9) POST /api/auth/credentials (Bearer B) {"username":"curl_bind_390117","password":"CurlPass_123"}
   -> {"ok":true,"user":{"id":8,"username":"curl_bind_390117",…,"mode":"password",…}}   (uid kept)
10) POST /api/auth/login {"username":"curl_bind_390117","password":"CurlPass_123"}
   -> ok, same uid 8, mode "password", user.mode "password"; me.data.plots matches B's snapshot
12) old dev login B -> ok, same uid 8, top-level mode "dev", user.mode "password", username "curl_bind_390117", isNew false
14) POST /api/auth/credentials on C with B's username (upper-cased) -> {"ok":false,"reason":"用户名已被占用，请换一个"}
15) POST /api/auth/credentials without token -> HTTP 401 {"ok":false,"reason":"missing bearer token"}
17) GET /api/health -> "auth":{"mode":"dev","configured":false,"users":9}
```

### 8.4 Password storage & leak checks

* `password_hash = "pbkdf2_sha256$200000$<64-hex>"`, `password_salt = <32-hex>`
  (16 random bytes) — same password on two accounts → different salt and hash;
  `verify_password` rejects iteration counts < 120,000 and uses
  `hmac.compare_digest`;
* tests assert the plaintext, hash, salt, `pbkdf2`, `password_hash`,
  `password_salt` and `openid` never appear in register/login/me/profile/
  credentials/health/integrations responses nor in the INFO logs;
* password accounts store an internal `openid = "password:<random>"`; bound
  dev/wechat accounts keep their original openid;
* unknown-user login attempts still run one PBKDF2 (~70–180 ms measured for a
  real account) to keep timing roughly uniform.

### 8.5 Semantics the frontend should rely on

* `POST /api/auth/login` body with `username` **or** `password` ⇒ password
  flow only (never falls back to `code`/`clientId`). Otherwise the round-5
  `code`/`clientId` flow runs unchanged.
* Top-level `mode` of login/register = **how this session authenticated**
  (`password` / `dev` / `wechat`); `user.mode` = **account identity**:
  `"password"` for password-registered accounts and for dev/wechat accounts
  after binding credentials (binding "upgrades" the account, uid/openid/personal
  DB unchanged, old dev/wechat login still works and reports its own top-level
  mode).
* `user.username` is `""` when unset; refresh it via `/api/auth/me` after
  binding. `PUT /api/auth/profile` ignores a `username` field.
* Password login never creates an account; binding and registration return
  Chinese reasons suitable for direct toast display (`用户名已被注册`,
  `用户名已被占用，请换一个`, `用户名或密码错误`, `用户名需为 3~20 位字母、数字或下划线`,
  `密码需为 6~32 位字符`).

### 8.6 Security notes / limitations (round 6)

1. **Production must use HTTPS** (reverse proxy / tunnel): passwords and bearer
   tokens are sent in clear text over plain HTTP. This local service does not
   terminate TLS.
2. **No built-in rate limiting / lockout** on login/register/credentials —
   add nginx `limit_req`, fail2ban or an upstream gateway rule; online guessing
   is only slowed by PBKDF2 (~70–180 ms/attempt here).
3. Server enforces length 6–32 only; encourage 8+ chars and unique passwords.
   **No password reset / email / SMS flow** — a forgotten password needs an
   admin (or a new account).
4. Login failure is uniform, but registration reveals username existence by
   design (`用户名已被注册`).
5. Tokens are stateless (30 days); changing/binding a password does **not**
   revoke tokens already issued, and logout is client-side only.
6. Audit log: only `register uid=…`, `login mode=… new=… uid=…`,
   `credentials bound uid=…` are logged — never usernames, passwords or hashes.
7. 8787 was not touched by this task; the Lead restarts it. `check_auth.py`
   creates 3 throw-away accounts; run it against a temporary data dir/port if
   the real data must stay clean.
