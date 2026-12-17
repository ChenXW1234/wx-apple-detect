# 天气 / GeoAPI / 附近收购点 集成状态（真实调用记录）

- **采集时间**：2026-12-14 16:58–16:59（Asia/Shanghai）
- **环境**：Windows 11 · `.venv` Python 3.13.9 · 后端 `0.0.0.0:8787`（本次**未**重启现有进程）
- **Key 来源**：仅 `server/.env`（`QWEATHER_KEY` / `AMAP_KEY`），本文件与日志均不含完整 Key
- **方法**：
  1. `server/scripts/check_integrations.py`：走后端同一套 `integrations.http`（标准库 urllib、gzip、8s 超时），真实 HTTPS、绕过缓存；
  2. 同 Key 的裸 urllib 探针：记录 HTTP 状态码与错误响应体（响应体中的 Key 已替换为 `***`）。

## 1. 结论速览

| 服务 | 请求 | HTTP 状态 | 上游返回码 | 错误摘要 | 结论 |
|---|---|---|---|---|---|
| 和风 v7/weather/now | `GET https://devapi.qweather.com/v7/weather/now?location=120.80,37.30` | **403** | — | `Invalid Host`（`invalid-host`） | **Key 不可用**：该 Key 未被 `devapi.qweather.com` 授权 |
| 和风 v7/weather/7d | 同上（7d） | **403** | — | `Invalid Host` | 同上 |
| 和风 v7/warning/now | 同上（预警） | **403** | — | `Invalid Host` | 同上 |
| 和风 v7/minutely/5m | 同上（分钟降水） | **403** | — | `Invalid Host` | 同上 |
| 和风 v7/astronomy/sun | 同上（日出日落） | **403** | — | `Invalid Host` | 同上 |
| 和风 GeoAPI | `GET https://geoapi.qweather.com/v2/city/lookup` | **404** | — | 空响应体 | **GeoAPI 未开通 / 域名对该 Key 不可用** |
| 高德 place/around | `GET https://restapi.amap.com/v3/place/around` | **200** | `status=0` `infocode=10009` | `USERKEY_PLAT_NOMATCH` | **Key 平台类型不匹配**：不是「Web服务」Key |
| 高德 geocode/regeo | 同上（regeo） | **200** | `status=0` `infocode=10009` | `USERKEY_PLAT_NOMATCH` | 同上 |

**总体：0/8 上游检查通过。** 后端按契约把这些故障降级为 `ok:false + reason`（HTTP 200），
不会伪造天气/收购点数据，也不会返回 500；小程序应展示「示例数据」并提示数据来源。

## 2. 原始证据（裸 urllib 直连，Key 已脱敏）

```text
qweather /v7/weather/now: HTTP 403 content-encoding=gzip (gzip magic detected) body='{"error":{"status":403,"type":"https://dev.qweather.com/docs/resource/error-code/#invalid-host","title":"Invalid Host","detail":"An invalid or unauthorized API Host."}}'
qweather geo /v2/city/lookup: HTTP 404 content-encoding=(none) body=''
amap /v3/place/around: HTTP 200 content-encoding=gzip (gzip magic detected) body='{"info":"USERKEY_PLAT_NOMATCH","infocode":"10009","status":"0","sec_code_debug":"...","key":"***REDACTED***","sec_code":"..."}'
qweather /v7/warning/now: HTTP 403 content-encoding=gzip (gzip magic detected) body='{"error":{"status":403,"type":"https://dev.qweather.com/docs/resource/error-code/#invalid-host","title":"Invalid Host","detail":"An invalid or unauthorized API Host."}}'
```

注意：高德响应体会回显 `key` 字段 → 后端客户端已对错误体做 Key 脱敏（`http.redact`），
`/api/*` 响应、`/api/integrations.last_error`、日志中都不会出现 Key 明文（有单测覆盖）。

## 3. 契约降级实测（与 FastAPI 路由共用 service 层）

```json
## GET /api/integrations        (HTTP 200)
{
  "ok": true,
  "integrations": {
    "qweather": { "configured": true, "last_error": "HTTP 404", "last_ok_at": null, "host": "devapi.qweather.com" },
    "amap":     { "configured": true, "last_error": "USERKEY_PLAT_NOMATCH(10009)", "last_ok_at": null, "host": "restapi.amap.com" }
  },
  "checkedAt": "2026-12-14T16:59:05+08:00"
}

## GET /api/weather?lon=120.8&lat=37.3        (HTTP 200，非 500)
{
  "ok": false,
  "source": "unavailable",
  "reason": "QWeather HTTP 403: forbidden (invalid key, disabled project, IP whitelist or wrong host)",
  "upstream": { "geo": 404, "now": 403 }
}

## GET /api/weather/geo?q=栖霞                (HTTP 200)
{
  "ok": false,
  "source": "unavailable",
  "reason": "QWeather HTTP 404: not found (wrong host or API not enabled for this key)",
  "upstream": { "geo": 404 }
}

## GET /api/poi?lon=120.8&lat=37.3            (HTTP 200)
{
  "ok": false,
  "source": "unavailable",
  "reason": "Amap 10009: USERKEY_PLAT_NOMATCH - service platform mismatch - create a Web服务 (Web Service) key",
  "upstream": { "poi": 10009 }
}
```

> **路由级实测（不重启 8787）**：用 `fastapi.testclient.TestClient`（进程内，真实
> `server/.env`、真实上游网络、真实模型）调用新路由，全部返回 **HTTP 200**：
>
> | 请求 | HTTP | 响应摘要 |
> |---|---|---|
> | `GET /api/health` | 200 | `integrations` 字段存在（qweather/amap configured=true，last_error=null，未调用上游） |
> | `GET /api/integrations` | 200 | `ok:true`，`checkedAt` 非空 |
> | `GET /api/weather?lon=120.84&lat=37.30` | 200 | `ok:false`，`upstream:{geo:404,now:403}` |
> | `GET /api/weather`（缺参数） | 200 | `ok:false`，`reason:"lon and lat are required…"`（非 422/500） |
> | `GET /api/weather/geo?q=栖霞` | 200 | `ok:false`，GeoAPI 404 |
> | `GET /api/weather/geo?lon=120.84&lat=37.30` | 200 | 和风 404 后自动尝试高德 regeo 兜底（同样 10009），`upstream:{geo:404,regeo:10009}` |
> | `GET /api/poi?lon=120.84&lat=37.30` | 200 | `ok:false`，`upstream:{poi:10009}` |
> | `GET /api/poi`（缺参数） | 200 | `ok:false`，同上 |
>
> 8787 上运行的旧进程尚未重启，因此它还没有 `/api/weather` 等新路由；重启后即应返回
> 上述 HTTP 200 + `ok:false` 降级 JSON（绝不 500）。

## 4. 根因与修复（用户控制台操作，代码无需改动）

### 4.1 和风天气 403 `Invalid Host`

403 响应体的 `type` 明确是
`https://dev.qweather.com/docs/resource/error-code/#invalid-host`（`Invalid Host`，
"An invalid or unauthorized API Host"），**不是**普通的 key 失效：当前 Key 与其配置的
API Host 不匹配。2024 年起和风为**每个项目分配专属 API Host**（形如
`<project-id>.re.qweatherapi.com`），旧版 `devapi.qweather.com` / `api.qweather.com`
只对旧 Key 有效。GeoAPI 的 404 也与此一致（同一 Key 在 geoapi 域名不可用）。

修复步骤：

1. 登录 <https://console.qweather.com/> → 进入项目 → 概览/设置中复制 **API Host**
   （形如 `abc123def.re.qweatherapi.com`，不要带 `https://`）；
2. 编辑 `server/.env`：
   ```ini
   QWEATHER_KEY=<API KEY>
   QWEATHER_HOST=<项目 API Host>          # 例：abc123def.re.qweatherapi.com
   # 新格式 API Host 下 GeoAPI Host 自动跟随并使用 /geo/v2/city/lookup，无需设置；
   # 旧版 Key 则保持 QWEATHER_HOST=devapi.qweather.com 且 QWEATHER_GEO_HOST=geoapi.qweather.com
   ```
3. 确认 Key 状态「启用」、项目具备免费订阅/开发版权限；如 Key 配置了 **IP 白名单**，
   把本机出口 IP 加入白名单；
4. 新账号若控制台只提供 **JWT** 凭据：请另外创建 API KEY（本后端当前实现 API KEY，
   JWT 未实现，见 `server/README.md` §10）；
5. 重启后端（注意：不要 kill 他人正在使用的 8787 进程，由 Lead 统一重启），然后：
   ```powershell
   .venv\Scripts\python.exe server\scripts\check_integrations.py --weather
   ```
6. 成功标准：`v7/weather/now` 返回 `code=200`，`/api/weather` 返回
   `ok:true, source:"qweather"`；`/api/integrations` 的 `last_ok_at` 非空、`last_error` 为 null。

### 4.2 高德 `status=0 infocode=10009 USERKEY_PLAT_NOMATCH`

当前 Key 的平台类型不是 **Web服务**（可能是 Web端 JS API / iOS / Android Key）。

修复步骤：

1. 登录 <https://console.amap.com/> → 应用管理 → 我的应用 → 添加 Key；
2. 「服务平台」必须选择 **Web服务**（不是 Web端(JS API)/iOS/Android）；
3. 把新 Key 填入 `server/.env` 的 `AMAP_KEY`，重启后端；
4. 验证：
   ```powershell
   .venv\Scripts\python.exe server\scripts\check_integrations.py --poi
   ```
   成功标准：`status="1"`（`/api/poi` 返回 `ok:true, source:"amap"`）。

## 5. 复验方式汇总

```powershell
# 真实连通性（不经过 API 缓存，打印 HTTP 状态 + 上游码 + 契约输出；退出码 0=全部成功）
.venv\Scripts\python.exe server\scripts\check_integrations.py

# 只测和风 / 只测高德
.venv\Scripts\python.exe server\scripts\check_integrations.py --weather
.venv\Scripts\python.exe server\scripts\check_integrations.py --poi

# 重启后端后（Lead 负责重启 8787），可直接访问：
#   http://127.0.0.1:8787/api/integrations
#   http://127.0.0.1:8787/api/weather?lon=120.84&lat=37.30
#   http://127.0.0.1:8787/api/weather/geo?q=栖霞
#   http://127.0.0.1:8787/api/poi?lon=120.84&lat=37.30
```

## 6. 安全说明

- Key 只存在于 `server/.env`（已被 `.gitignore` 忽略），不会下发到小程序、不写入 README/日志；
- 代码中无 Key 字面量；日志只打印「是否配置 + Host」；
- 上游响应体若回显 Key（高德 `key` 字段），客户端在生成 `reason` / `last_error` 前统一脱敏为 `***`；
- 未配置 Key 时对应集成自动禁用，接口返回 `ok:false, reason:"... not configured ..."`，其余功能不受影响。
