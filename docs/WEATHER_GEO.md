# 天气 · 地理与附近收购点 开发契约（真实 API 接入）

> 本文件是「真实天气 + 农业预警 + 高德附近收购点 + 地块坐标」功能的**团队契约**，与 `docs/DESIGN_SPEC.md` 同级。所有改动必须符合本契约；契约变更先在团队消息中与 lead 对齐。
> 产品原则：**小程序 → 自己的后端 → 和风天气 / 高德**。密钥只保存在后端 `server/.env`，绝不进入小程序包。
>
> 第四轮页面瘦身说明：行情页已去掉「天气 / 价格」双 tab 与全部天气展示，天气、预警、分钟降水、日出日落只在**首页**展示；行情页只保留价格。下文第 6 节保留第二轮实现时的历史任务记录（其中“行情页增加逐小时/预警”已被第四轮替代）。

---

## 0. 用户需求映射

| 需求 | 实现位置 |
|---|---|
| 实时天气：温度/湿度/降水/风力，支持经纬度查询 | 后端 `GET /api/weather?lon=&lat=`，小程序 `services/weather.js` |
| 逐日预报 / 逐小时预报 | 后端 `weather.daily[7]` / `weather.hourly[24]`；首页展示逐日（第四轮起行情页改为纯行情，不再展示天气；逐小时接口保留供扩展） |
| 天气预警 API（霜冻、暴雨等农业灾害） | 后端调用和风 `/v7/warning/now`，映射为 `weather.alerts[]`；首页预警卡（行情页不再展示） |
| GeoAPI 城市搜索、坐标反查 | 后端 `GET /api/weather/geo?q=` / `?lon=&lat=`；地块编辑页城市搜索/反查 |
| 分钟降水、日出日落 | 后端 `/v7/minutely/5m`、`/v7/astronomy/sun` → `weather.minutely` / `weather.astronomy` |
| 果园经纬度绑定（不是每次临时定位） | 地块 `lat/lon/address/city`；`services/plots.js` 的 active plot；首页/附近收购点以地块坐标为查询中心 |
| 附近收购点 / 批发市场 | 后端 `GET /api/poi?lon=&lat=`（高德 place/around）；新页面 `pages/nearby/index` |
| 兜底：地块没坐标 → 用户定位 → 手动产区 | `plots` 无坐标时使用 `wx.getLocation`；拒绝授权则使用地区中心坐标（`config.REGIONS[].lat/lon`） |

---

## 1. 真实 API 连通性诊断（2026-12-14 实测）

| 服务 | 请求 | 结果 | 结论 |
|---|---|---|---|
| 和风天气 `devapi.qweather.com/v7/weather/now` | key=`<已配置，见 server/.env>`，location=120.80,37.30 | **HTTP 403**，gzip 错误体 `{"error":{"title":"Invalid Host"}}` | **API Host 不匹配**：新账号/项目有专属 API Host（形如 `<project-id>.re.qweatherapi.com`），旧 `devapi.qweather.com` 不再授权 |
| 和风天气 `api.qweather.com` | 同上 | HTTP 403 | 同上（Host/权限不匹配） |
| 和风天气 `geoapi.qweather.com/v2/city/lookup` | 同上 | **HTTP 404** | 旧 GeoAPI 域名与新 API Host 不匹配；新 Host 下路径为 `/geo/v2/city/lookup` |
| 高德 `restapi.amap.com/v3/place/around` | key=`<已配置，见 server/.env>` | HTTP 200，`{"status":"0","info":"USERKEY_PLAT_NOMATCH","infocode":"10009"}` | **Key 平台类型不匹配**：需要「Web服务」Key，当前 Key 不是 Web 服务类型 |

### 修复指引（需用户在控制台操作，代码无需改动）

**和风天气**
1. 登录 <https://console.qweather.com/> → 项目 → 设置，复制项目专属 **API Host**（形如 `abcd1234.re.qweatherapi.com`）；新版 API 必须使用该 Host，旧 `devapi.qweather.com` 会返回 403 `Invalid Host`；
2. 写入 `server/.env`：`QWEATHER_HOST=<project-id>.re.qweatherapi.com`；GeoAPI 会自动使用同 Host 的 `/geo/v2/city/lookup`（如需单独配置可设 `QWEATHER_GEO_HOST`）；
3. 确认项目「免费订阅/开发版」已启用；若 Key 配置了 IP 白名单，把后端出口 IP 加入；
4. 新账号若只提供 JWT，需同时创建 API KEY（当前后端按 API KEY 实现，JWT 为后续扩展）；
5. 自查：`curl "https://<project-id>.re.qweatherapi.com/v7/weather/now?location=120.80,37.30&key=<KEY>"`，返回 `code:"200"` 即通。

**高德地图**
1. 登录 <https://console.amap.com/> → 应用管理 → 我的应用 → 添加 Key；
2. **服务平台必须选择「Web服务」**（不是「Web端(JS API)」「iOS」「Android」）；
3. 复制 Web 服务 Key 填入 `server/.env` 的 `AMAP_KEY`，重启后端；
4. 用 `curl "https://restapi.amap.com/v3/place/around?key=<KEY>&location=120.84,37.30&radius=8000&keywords=苹果收购"` 自查，`status=1` 即通。

**微信公众平台**
- 生产环境需在小程序管理后台 → 开发管理 → 开发设置 → 服务器域名 → request 合法域名，加入后端 HTTPS 域名（如 `https://api.example.com`）；
- 开发者工具本地调试可勾选「不校验合法域名」（本项目 `project.private.config.json` 已关闭校验）。

---

## 2. 后端接口契约（server/）

所有上游请求超时 ≤ `HTTP_TIMEOUT`（默认 8s），带内存缓存；上游失败时**不抛 500**，返回 `ok:false` + `reason`，小程序据此降级。

### 2.1 `GET /api/weather`

Query：`lon`（必填）、`lat`（必填）、`days`（默认 7，≤7）、`city`（可选，用于展示）。

成功（和风可用）：

```json
{
  "ok": true,
  "source": "qweather",
  "sourceLabel": "和风天气",
  "updatedAt": "12-14 16:30",
  "location": { "name": "栖霞市", "lat": 37.3052, "lon": 120.8421, "city": "烟台市", "adcode": "370686" },
  "now": {
    "temp": 6, "feelsLike": 4, "text": "晴", "icon": "sunny",
    "humidity": 56, "precip": 0.0, "pressure": 1021, "vis": 16,
    "windDir": "西北风", "windLevel": 3, "windSpeed": 12, "obsTime": "12-14 16:20"
  },
  "daily": [
    {
      "date": "2026-12-14", "weekday": "周一", "dateLabel": "今天",
      "text": "晴", "icon": "sunny", "tempMin": 1, "tempMax": 6,
      "rainProb": 0, "rainMm": 0.0, "windDir": "西北风", "windLevel": 3,
      "sunrise": "07:05", "sunset": "16:48", "uvIndex": 2, "frostRisk": false
    }
  ],
  "hourly": [
    { "time": "16:00", "dateLabel": "今天", "temp": 6, "text": "晴", "icon": "sunny",
      "rainProb": 0, "precip": 0.0, "windDir": "西北风", "windLevel": 3 }
  ],
  "minutely": { "summary": "未来两小时无降水", "updateTime": "12-14 16:20", "precip": [0, 0, 0] },
  "astronomy": { "sunrise": "07:05", "sunset": "16:48", "moonPhase": "残月" },
  "alerts": [
    { "type": "frost", "level": "预警", "title": "霜冻橙色预警",
      "date": "12-15", "window": "未来 24 小时",
      "detail": "栖霞市气象台发布霜冻橙色预警：最低气温将降至 -3℃…",
      "color": "frost", "source": "和风天气", "pubTime": "12-14 15:40" }
  ]
}
```

失败（Key 无效/上游超时/未配置）：

```json
{ "ok": false, "source": "unavailable", "reason": "QWeather 403: invalid key or IP not allowed",
  "upstream": { "now": 403, "geo": 404 } }
```

`alerts[].type` 取值：`frost` | `rain` | `wind` | `snow` | `other`；`level` 取值：`提示` | `注意` | `预警` | `红色预警`；`color`：`frost`/`rain`/`wind`/`snow`/`other`。
图标 `icon` 统一映射为前端已有键：`sunny / cloudy / overcast / light-rain / rain / heavy-rain / thunder / snow / sleet / windy / fog`。

### 2.2 `GET /api/weather/geo`

- 城市搜索：`?q=栖霞` → `{ok:true, source:"qweather", cities:[{id,name,adm1,adm2,lat,lon,district}]}`
- 坐标反查：`?lon=120.8421&lat=37.3052` → `{ok:true, source:"qweather", city:{name,adm1,adm2,lat,lon}}`
- 失败：`{ok:false, source:"unavailable", reason}`

### 2.3 `GET /api/poi`

Query：`lon`、`lat`（必填，来自地块坐标）；`radius`（米，默认 8000，≤50000）；`keywords`（默认 `苹果收购 果品批发市场`）；`limit`（默认 20）。

成功：

```json
{
  "ok": true, "source": "amap", "sourceLabel": "高德地图",
  "center": { "lon": 120.8421, "lat": 37.3052 },
  "pois": [
    { "id": "B123", "name": "栖霞果品批发市场", "address": "山东省烟台市栖霞市…",
      "distanceM": 3200, "tag": "批发市场", "qtype": "购物服务;市场",
      "lat": 37.31, "lon": 120.85, "tel": "0535-xxxx", "quote": null }
  ]
}
```

- `tag` 由关键词/类型映射：`苹果收购` / `批发市场` / `果品交易` / `合作社` / `其他`；
- `quote` 当前上游无收购报价，固定 `null`（UI 显示「暂无报价」或市场参考价，不得伪造具体收购价）；
- 排序：距离升序；
- 失败：`{ok:false, source:"unavailable", reason}`。

### 2.4 `GET /api/integrations`（同时并入 `/api/health` 的 `integrations` 字段）

```json
{ "ok": true, "integrations": {
    "qweather": { "configured": true, "host": "devapi.qweather.com", "last_error": "HTTP 403" },
    "amap": { "configured": true, "last_error": "USERKEY_PLAT_NOMATCH(10009)" }
  }, "checkedAt": "..." }
```

`last_error` 为最近一次真实调用错误摘要（成功则清空），用于排查。

### 2.5 缓存与安全

- 缓存：weather 10 分钟/坐标；geo 1 小时；poi 30 分钟；缓存键包含参数；
- 代码中不得出现 Key 字面量，统一从 `server/.env` 读取（`QWEATHER_KEY`、`QWEATHER_HOST`、`AMAP_KEY`、`HTTP_TIMEOUT`），启动时缺失只禁用对应集成；
- 日志不得输出完整 Key（仅打印是否配置）；
- 超时、gzip 响应、非 JSON 响应、HTTP 4xx/5xx 均需捕获为 `reason`。

---

## 3. 小程序前端契约

### 3.1 Weather 结构（v2，与后端一致）

`services/weather.js#getForecast(locationOrRegionKey?, options?)`：

```js
// 新签名（推荐）
getForecast({ regionKey, lat, lon, city, days = 7 }) -> Promise<Weather>
// 兼容旧签名
getForecast(regionKey, options) -> Promise<Weather>
```

实现顺序：**后端 `/api/weather` → 本地确定性 fixtures（`data/weather-fixtures.js`）**。
- `Weather.source`: `'qweather'` | `'fixture'`；`sourceLabel`: `'和风天气'` | `'示例数据'`；
- `Weather.integration`: `{ backend: bool, weather: 'ok'|'unavailable', reason }` 供 UI 显示数据来源；
- 本地 fixtures 必须补齐：`hourly[24]`、`minutely`（12 个 5 分钟降水点 + summary）、`astronomy`（日出/日落）、`alerts`（霜冻/降雨/大风）、`now.precip/pressure/windSpeed`，字段与后端一致；
- 缓存：同一坐标 10 分钟内复用（localStorage 或内存）；页面下拉刷新强制更新。

### 3.2 地理 / POI 服务

```js
// services/geo.js（新增，mp-geo 负责）
getNearbyPoi({ lat, lon, radiusMeters, keywords }) -> Promise<{source:'amap'|'fixture', sourceLabel, pois, reason}>
searchCity(q) -> Promise<{cities:[...], source, reason}>
reverseGeocode({ lat, lon }) -> Promise<{city, reason}>
distanceMeters(a, b) -> number          // haversine，纯函数
```

降级：后端不可用/未配置时返回 `source:'fixture'` 的 4~6 条确定性示例收购点（围绕地块坐标偏移 1~10 km、距离真实计算、名称带「示例」标识不伪造具体报价），并在 UI 顶部显示「示例数据 · 未能连接高德」提示。

### 3.3 地块坐标与当前地块（`services/plots.js`，mp-geo 负责）

- Plot 新字段：`lat`、`lon`、`address`、`city`（均可选；历史数据兼容）；
- 新增 API：
  ```js
  getActiveId() -> string          // 缺省 settings.activePlotId 或第一块地
  setActiveId(id) -> void          // 同时写 storage 'gs:settings'
  getActive() -> Plot | null
  ```
- 地点选择：地块编辑页提供「地图选址」（`wx.chooseLocation`）与「使用当前定位」（`wx.getLocation`，拒绝授权则引导手动搜索/地区选择）；
- 地点是**地块固定属性**，识别前不需要每次定位；识别前只需选择/确认当前地块（detect 页顶部地块选择器，写入 activePlotId）。

### 3.4 页面改动

| 页面 | 改动 | 负责人 |
|---|---|---|
| 首页 | 天气改为「当前地块坐标」查询；显示数据来源（和风天气/示例数据）；实时降水/湿度/风力、日出日落、分钟级降水提示；预警卡改用真实警报；快捷入口增加「附近收购点」；地块卡显示地址 | mp-weather |
| 行情 | 天气 tab 增加逐小时预报横条、分钟降水、日出日落、真实预警；价格 tab 不受影响；显示当前地块与数据来源；地区/品种切换逻辑保持 | mp-weather |
| 识别 | 顶部地块选择器写入 activePlotId；无地块时提示先建地块（仍可用示例照片体验）；新增选填「抽样区域」（`config.SAMPLING_AREAS`），写入记录 `samplingArea` | lead |
| 地块编辑 | 新增「位置」区块：地图选址/当前定位/城市搜索、地址与经纬度展示、清除位置 | mp-geo |
| 地块详情 | 显示地址 + 经纬度 + 「附近收购点」区块（最多 3 条 + 查看全部） | mp-geo |
| 附近收购点（新页） | `pages/nearby/index`：当前地块信息、半径切换（5/10/20km）、POI 列表（名称/距离/地址/标签/导航按钮）、数据来源与降级提示、空态/错误态；导航用 `wx.openLocation` | mp-geo |
| 记录/记录详情 | 展示 `samplingArea`（如有） | mp-geo（如涉及）或 lead |

### 3.5 数据来源页

- 更新「天气：和风天气（经本机后端代理，密钥不下发）」与「附近收购点：高德地图 Web 服务」；未配置/失败时显示「当前使用示例数据」与排查指引；
- 不得在页面展示任何 Key。

---

## 4. 文件归属

| 范围 | 负责人 |
|---|---|
| `server/**`（weather/geo 集成、缓存、测试、README/.env.example） | backend-weather |
| `miniprogram/services/weather.js`、`data/weather-fixtures.js`、`pages/home/**`、`pages/market/**` | mp-weather |
| `miniprogram/services/geo.js`、`services/plots.js`、`pages/plot-edit/**`、`pages/plot-detail/**`、`pages/orchard/**`、`pages/nearby/**` | mp-geo |
| `config/index.js`、`data/seed.js`、`app.json`、`pages/detect/**`、`pages/result/**`（抽样区域展示）、`docs/**`、测试与验收 | lead |

---

## 5. 验收标准

1. 后端：`python -m pytest`（或现有 `tests/run_tests`）新增 weather/geo/poi 契约测试，使用 mock 上游，覆盖成功/超时/4xx/非 JSON/缓存；真实调用在 Key 无效时返回 `ok:false` 并可解释；
2. 前端：无后端或 Key 无效时，首页/附近收购点完整可用（示例数据/产区参考点，明确标识），行情页不依赖天气，所有单测/静态检查通过；
3. 地块绑定坐标后，首页/附近收购点均以地块坐标查询（页面可见经纬度/地址）；
4. 识别页选地块即设为当前地块，记录自动归档且含抽样区域；
5. 小程序包内不得出现任何 API Key（验收脚本 grep `QWEATHER_KEY|AMAP_KEY|<已配置，见 server/.env>|<已配置，见 server/.env>` 为空）；
6. 开发者工具截图更新（首页/地块编辑/附近收购点；行情页为纯行情）。
