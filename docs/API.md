# 果识 · API 文档

## 1. 推理服务（Python / FastAPI）

- 地址：`http://127.0.0.1:8787`（真机调试改为电脑局域网 IP）
- 启动：`cd server; .\start.ps1`（详见 `server/README.md`）
- 通用响应：成功 `{ok:true, ...}`；失败 HTTP 4xx/5xx + `{ok:false, error:"..."}`

### GET /api/health

健康检查，供小程序「我的 → 推理服务状态」与识别引擎探测使用。

```json
{
  "ok": true,
  "service": "guoshi-apple-inference",
  "version": "1.0.0",
  "engine": "two-stage",
  "detector": "baseline_yolov8n_best.pt",
  "classifier": "crop_cls_resnet18_best.pt",
  "device": "cpu"
}
```

### POST /api/detect

`multipart/form-data`：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `image` | file | 是 | JPEG/PNG，建议长边 ≤ 2048 |
| `plotId` | string | 否 | 地块 id，仅回显 |
| `engine` | string | 否 | `baseline` / `csp2`（服务端可用时） |
| `conf` | float | 否 | 置信度阈值，默认 0.25 |

响应：

```json
{
  "ok": true,
  "engine": "two-stage",
  "device": "cpu",
  "elapsed_ms": 1234,
  "image": { "width": 1920, "height": 1080 },
  "counts": { "unripe": 11, "mature": 13, "overripe": 2 },
  "total": 26,
  "ratios": { "unripe": 0.4231, "mature": 0.5, "overripe": 0.0769 },
  "detections": [
    {
      "id": 0,
      "cls": 1,
      "label": "mature",
      "conf": 0.91,
      "det_label": "mature",
      "cls_label": "mature",
      "x": 0.4312,
      "y": 0.2231,
      "w": 0.0521,
      "h": 0.0812
    }
  ]
}
```

- `x/y/w/h`：相对原图归一化（左上角 + 宽高）。
- `label`：融合后类别；`det_label`：检测器类别；`cls_label`：裁剪分级器类别。
- 检测按 `conf` 降序，最多 100 个。

命令行验证：

```powershell
curl.exe -X POST http://127.0.0.1:8787/api/detect ^
  -F "image=@C:\path\to\apple.jpg" ^
  -F "plotId=plot_1"
```

### GET /models/yolov8n_apple.onnx

返回端侧推理用 ONNX 模型（约 12 MB，`Content-Type: application/octet-stream`）。小程序 `services/inference.js` 下载并缓存到 `wx.env.USER_DATA_PATH`；导出脚本见 `server/scripts/export_onnx.py`。

## 2. 小程序服务层接口

服务层为 CommonJS 模块，页面直接 `require()`；全部不依赖第三方库。

### 识别

```js
// services/detect.js
run({ filePath, imageWidth, imageHeight, source, plotId, engine }) -> Promise<DetectResult>
runDemo(sampleKey) -> Promise<DetectResult>
getEngineStatus() -> Promise<{ mode:'device'|'cloud'|'demo', label, detail }>
saveTempImage(tempFilePath) -> Promise<string>
```

`DetectResult`：

```js
{
  image, imageWidth, imageHeight, source, engine, engineLabel, elapsedMs,
  counts:{unripe,mature,overripe}, total, ratios:{unripe,mature,overripe},
  yieldKg, avgWeightG, detections:[{id,cls,label,conf,x,y,w,h}],
  advice:{ code, level, title, summary, daysToPick, suitableRatio, confidence,
           evidence:[], risks:[], actions:[{text,deadline}], market, weatherLine },
  engineFallbackReason
}
```

### 决策 / 天气 / 行情

```js
// services/decision.js（纯函数，Node 可测）
buildDetectionAdvice(detection, { weather, market, plot, engine, now }) -> Advice
buildMarketAdvice(market, matureRatio) -> MarketAdvice
buildAgentAnswer(question, { detection|record, weather, market, plot }) -> AgentAnswer
pickContextSummary(context) -> { chips, hasDetection, hasWeather, hasMarket, hasPlot }
describeWeatherImpact(weather, detection) -> string

// services/weather.js
getForecast(regionKey, baseDate?) -> Promise<Weather>
getAlertSummary(weather) / getNowLine(weather) / getRiskWindow(weather, days) / getTempRange(weather)

// services/market.js
getPrice(regionKey, varietyKey, baseDate?) -> Promise<Market>
getChangeText(market) / getTrendText(market) / getChartData(market) / trendOf(value)
```

### 记录 / 地块

```js
// services/records.js
list({plotId}?) -> Record[]
get(id) -> Record|null
save(result, {plotId}?) -> Record
remove(id) -> void
stats({plotId}?) -> { count, totalApples, avgSuitable, yieldKg, byPlot:[...] }
listByDate() -> [{ label, items:[Record] }]

// services/plots.js
list() / get(id) / save(plot) / remove(id)
activities(plotId) / addActivity(plotId, activity) / removeActivity(id)
summary() -> { plotCount, areaMu, treeCount, avgSuitable, yieldKg, latestRecordAt }
plotInsights(plotId) -> { records, trend:[{date, suitable}], latest, avgSuitable, yieldKg, activityCount }
```

### 智能体 / 订阅 / 海报

```js
// services/agent.js
getGreeting(context) -> AgentMessage
ask(question, context) -> Promise<AgentMessage>
suggestions(context) -> string[]
history() / append(msg) / clear()

// services/subscription.js
getConfig() / saveConfig(cfg) / request(templates) -> Promise<{granted, simulated, tip}>

// services/poster.js
buildCanvas(page, { record, plot, advice, weather }) -> Promise<string>  // 临时图片路径
```

### 网络封装

```js
// services/api.js
request({ path|url, method, data, header, timeout }) -> Promise<any>
getHealth(force?) -> Promise<Health>
uploadDetect(filePath, { plotId, variety, engine }) -> Promise<DetectResponse>
isBackendEnabled() / baseUrl() / resetHealthCache()
```

## 3. 配置项（miniprogram/config/index.js）

| 字段 | 说明 |
|---|---|
| `API.baseUrl` | 推理服务地址，真机改为局域网 IP |
| `API.enabled` | 是否启用云端识别 |
| `INFER.engine` | `auto` / `device` / `cloud` / `demo` |
| `INFER.deviceModelUrl` | 端侧 ONNX 模型下载地址 |
| `REGIONS` / `VARIETIES` | 地区/品种字典（气候参数、价格系数、市场名） |
| `SUBSCRIBE.templateIds` | 订阅消息模板 ID（留空为模拟） |
| `AGENT.greeting/suggestions` | 智能体欢迎语与推荐问题 |

## 4. 错误码（服务层）

| code | 含义 | 处理 |
|---|---|---|
| `NETWORK` | 无法连接推理服务 | 提示检查服务地址/启动服务 |
| `DISABLED` | 未启用云端识别 | 降级到演示/端侧 |
| `NO_WX` | 当前环境不支持 wx API | 单测/降级 |
| `BAD_JSON` | 服务返回非 JSON | 视为服务异常 |
| HTTP 状态码 | 服务端 4xx/5xx | 显示 message 并允许重试 |


## 5. 天气 / 地理 / 附近收购点（后端代理）

> 完整契约见 [`docs/WEATHER_GEO.md`](WEATHER_GEO.md)。密钥（`QWEATHER_KEY` / `AMAP_KEY`）只保存在 `server/.env`，小程序通过后端间接调用。

### GET /api/weather

Query：`lon`、`lat`（必填）、`days`（默认 7）、`city`（可选）。返回 `Weather v2`（实时/逐日/逐小时/分钟降水/日出日落/农业预警）。上游失败时返回 `{ok:false, source:"unavailable", reason}`，前端降级示例数据。

### GET /api/weather/geo

- `?q=栖霞`：GeoAPI 城市搜索；
- `?lon=&lat=`：坐标反查城市。

### GET /api/poi

Query：`lon`、`lat`（地块坐标）、`radius`（米，默认 8000）、`keywords`、`limit`。返回高德 POI 附近搜索结果（名称/地址/距离/标签/坐标/电话），按距离升序；失败时 `{ok:false, reason}`，前端降级示例收购点。

### GET /api/integrations

返回和风 / 高德集成状态（是否配置、最近错误、最近成功时间），同时并入 `/api/health` 的 `integrations` 字段，便于排查 Key 问题。

### 小程序服务层

```js
// services/weather.js（v2，旧签名兼容）
getForecast({ regionKey, lat, lon, city, days }) -> Promise<Weather>   // 后端优先，失败降级 fixtures
clearCache()

// services/geo.js
getNearbyPoi({ lat, lon, radiusMeters, keywords }) -> Promise<{source, sourceLabel, pois, reason}>
searchCity(q) / reverseGeocode({lat,lon}) / distanceMeters(a,b)

// services/plots.js（新增）
getActiveId() / setActiveId(id) / getActive()
```


## 7. 账号与个人数据库（第五轮）

完整契约见 `docs/ACCOUNT_SYNC.md` §1，实测见 `docs/assets/ACCOUNT_STATUS.md`。

| 方法/路径 | 入参 | 返回 |
|---|---|---|
| `POST /api/auth/login` | JSON `{code?, clientId?, nickname?}` | `{ok, token, mode:'wechat'|'dev', isNew, user}`，首次自动注册 |
| `GET /api/auth/me` | Bearer | `{ok, user, data:{plots[],records[],activities[],settings{},voiceConfig{},updatedAt}}` |
| `PUT /api/auth/profile` | Bearer JSON `{nickname?, avatar?, regionKey?}` | `{ok, user}` |
| `PUT /api/auth/data` | Bearer JSON 快照 | `{ok, updatedAt, counts}` |
| `POST /api/auth/avatar` | Bearer multipart `image` | `{ok, avatar:"/api/avatar/<uid>?v=..."}` |
| `GET /api/avatar/{uid}` | - | 图片字节（公开） |
| `POST /api/auth/logout` | Bearer | `{ok:true}` |

- 鉴权：`Authorization: Bearer <token>`（HMAC-SHA256，30 天）；无效/过期 401 `{ok:false,reason}`；其余失败 HTTP 200 `{ok:false,reason}`。
- 登录模式：配置 `WECHAT_APPID/WECHAT_SECRET` 时用 `code` 调 `jscode2session` 换 openid；未配置或 `AUTH_MODE=dev` 时用 clientId 映射 `dev:<clientId>`（演示模式，界面明确标注「开发者模式」）。
- 数据库：`server/data/app.db` 中央 users；`server/data/users/<uid>.db` 每农户个人库（profile/plots/records/activities/settings）；头像 `server/data/avatars/<uid>.<ext>`；`server/data/` 已 gitignore。
- 小程序 `services/account.js`：`bootstrap()/login()/logout()/updateProfile()/refreshData()/pushData()/syncNow()/onLocalDataChanged()/getStatus()`；`utils/storage.js` 用户数据 key 变更 → 1.5s 防抖推送；`app.js` onLaunch 自动登录、onHide 同步。
- 示例数据（`plot_1..plot_3 / rec_demo_*`）不进入快照；新用户 `seed.ensureApp()` 为空数据。
