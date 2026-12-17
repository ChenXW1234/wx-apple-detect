# 果识 · 验证记录

> 本文件记录项目的真实验证过程与证据。所有数字均来自实际执行，未使用占位值。

## 1. 验证环境

| 项 | 版本 / 说明 |
|---|---|
| 操作系统 | Windows 10/11（RTX 4060 Laptop，CPU 推理） |
| 微信开发者工具 | Stable v2.01.2510290，基础库 3.18.2 |
| Node.js | v24.12.0（工具脚本与单测） |
| Python | 3.13.9（`.venv`） |
| PyTorch / torchvision | 2.15.0+cpu / 0.29.2 |
| Ultralytics / onnxruntime | 8.4.237 / 1.32.0 |
| FastAPI / uvicorn | 0.168.0 / 0.35.x |

## 2. 自动化测试结果

| 命令 | 内容 | 结果 |
|---|---|---|
| `node tools/tests/core.test.js` | 核心逻辑（决策/天气/行情/种子/格式化/智能体） | **20/20 通过** |
| 天气服务（后端映射/降级/缓存/旧签名 + 瘦身约束） | **9 组通过** |
| 附近收购点/地块位置服务 | **27/27 通过** |
| 任意位置与当前定位（tests/geo-page/location-anywhere.test.js） | **19/19 通过** |
| 附近收购点/地块页面运行时 | **20/20 通过** |
| `node miniprogram/services/__tests__/storage-services.test.js` | 记录与地块 CRUD/聚合 | **24/24 通过** |
| `node miniprogram/services/__tests__/detect.test.js` | 识别结果归一化 / 端侧解码 / NMS / 离线报错 | **16/16 通过** |
| 智能体与工具服务测试（`tests/mp-agent-tools`） | agent / subscription / poster | **63/63 通过** |
| 页面无头冒烟测试 | 5 个记录/果园页面 + 4 个智能体/工具页面 + 首页 | **72/72 通过**（19 + 43 + 10） |
| 首页 viewModel 单测 | 首页/行情数据组装纯函数 | **9 组通过** |
| 新用户与自定义地块（home-page/new-user-custom-plot） | 空用户首页、就近参考产区、我的地块行情 | **15 组通过** |
| `cd server; .\tests\run_tests.cmd` | 后端 API 契约 + 推理 + 天气/Geo/POI + 语音 + 账号/个人库/快照/头像 | **101 通过 / 3 跳过**（104 项；3 项真实 SAPI 在低完整性沙箱自动跳过） |
| `node tools/check-mp.js` | 页面四件套 / JSON / JS 语法 / require / WXML 闭合 / 组件注册 / 事件函数 / 图片资源 / 包体 | **全部检查通过，14 页面 / 6 组件 / 1.10 MB** |
| `node tools/check-secrets.js` | 小程序包/文档/工具中不得出现和风/高德 Key | **通过** |
| `node tests/agent-decision.test.js` | 智能体新意图 / 今日提示 / 巡检简报 / 知识库 | **11/11 通过** |
| `node tests/voice/voice-service.test.js` | 语音服务（开关/播报/录音转写/文本模板） | **24/24 通过** |
| `node tests/voice/pages-voice.test.js` | 结果页自动播报 / 我的语音开关 | **8/8 通过** |
| `node tests/font-scale/font-scale.test.js` | 字号服务 + 14 页注入 + 运行时 | **21/21 通过** |
| `node tests/seed/seed-app.test.js` | ensureApp 空用户 / 旧示例迁移 / DEMO_IDS / buildDemo | **19/19 通过** |
| `node tests/mp-records-orchard/records-demo.test.js` | 记录页示例只读区 / 示例详情只读 | **13/13 通过** |
| `node tests/account/account.test.js` | 自动登录 / 401 重登 / 离线 / 资料头像 / 防抖 / 示例过滤 / 退出 | **33/33 通过** |
| `node tests/account/live-backend.check.js` | 真实后端账号联调（未启动自动 SKIP） | **8/8 通过**（后端在线时） |
| `node tools/automator/screenshot.js` | 微信开发者工具逐页截图 | **24 张页面截图（覆盖 14/14 个页面）** |

静态检查输出：

```
===== 果识小程序静态检查 =====
页面 14 | 组件 6 | JS 55 | WXML 21 | WXSS 22 | 图片 15 | 主包约 1.10 MB
全部检查通过 ✓
```

## 3. 真实推理证据

### 3.1 后端服务

- 启动：`server\start.cmd` → `uvicorn app:app --host 0.0.0.0 --port 8787`；
- `GET /api/health`：`ok=true`，`engines=[two-stage, det, csp2]`，模型加载 + warmup 1.3 s；
- 权重：`baseline_yolov8n_best.pt`（检测）+ `crop_cls_resnet18_best.pt`（分级）；`csp2_gloattn_best.pt` 通过补丁副本启用；
- `POST /api/detect` 三张验证图：

| 图片 | 检测数 | 未熟 / 适熟 / 过熟 | server elapsed_ms |
|---|---|---|---|
| val sample 1 | 34 | 5 / 24 / 5 | 339 |
| val sample 2 | 20 | 12 / 7 / 1 | 225 |
| val sample 3 | 39 | 7 / 27 / 5 | 376 |

- 带框可视化：`docs/assets/inference_demo_1.jpg`、`inference_demo_2.jpg`、`inference_demo_3.jpg`；
- 脱敏响应样例：`docs/assets/detection_samples.json`；
- 性能报告：`docs/assets/benchmark.json`、`docs/assets/BACKEND_STATUS.md`；
- 分类器单类精度：`results/gt_crop_accuracy.json`（原数据包）。

### 3.2 ONNX（端侧模型）

- 导出：`python server/scripts/export_onnx.py` → `server/models/yolov8n_apple.onnx`（12,748,135 bytes，640 / opset 12）；
- onnxruntime 与 PyTorch 输出最大误差 **1.86e-03**；
- `GET /models/yolov8n_apple.onnx` 实测 HTTP 200；
- 分类器 ONNX 同步导出（42.6 MB，误差 2.4e-07）。

### 3.3 小程序真实云端识别

在开发者工具中点击「示例照片」时，若后端在线则展示「云端识别」引擎状态；截图 `02-detect.png` 显示「云端识别 · 电脑端推理服务在线 · 单张约 1~3 秒」。由于包内示例图片路径不能直接 `wx.uploadFile`，示例照片的识别采用内置演示数据（界面明确标注「演示数据」）；真实云链路通过后端接口与 `04-result.png` 中的真实返回结果验证（总果数 17、未熟 10 / 适熟 7 / 过熟 0、耗时 178 ms）。

## 3.3 天气 / 地理 / 附近收购点集成（真实调用）

- 后端新增：`GET /api/weather`、`/api/weather/geo`、`/api/poi`、`/api/integrations`；`/api/health` 内含 integrations 状态；
- 真实上游调用：和风天气 403 `Invalid Host`（新账号需项目专属 API Host）、高德 10009（需 Web 服务 Key），详见 [`assets/WEATHER_STATUS.md`](assets/WEATHER_STATUS.md) 与 [`WEATHER_GEO.md`](WEATHER_GEO.md)；
- 降级实测：`/api/weather`、`/api/poi` 均返回 HTTP 200 `{ok:false, source:"unavailable", reason}`，页面自动显示「示例数据」并标注原因；
- 前端：`services/weather.js`（后端优先 + fixtures 兜底 + 10 分钟缓存）、`services/geo.js`（高德 POI 优先 + 示例收购点兜底）、`services/plots.js`（地块坐标 + 当前地块）；
- 密钥安全：`node tools/check-secrets.js` 通过（Key 仅存在 `server/.env`）。

## 4. 页面截图

截图方式：`cli.bat auto --project <repo> --auto-port 9431` 开启自动化后，执行 `node tools/automator/screenshot.js --ws ws://127.0.0.1:9431`，由 `miniprogram-automator` 逐页 `reLaunch` 并调用 `miniProgram.screenshot()` 输出到 `docs/assets/screenshots/`。截图均为真实小程序渲染结果（图表与检测框采用 WXML/CSS 渲染，可被截图正确捕获）。

### 首页

![首页（真实天气接入：当前地块坐标 + 24h 逐小时 + 分钟降水 + 日出日落）](assets/screenshots/01-home.png)
![首页-决策与预警](assets/screenshots/01b-home-lower.png)
![首页-价格与地块](assets/screenshots/01c-home-lower2.png)

### 识别与结果

![识别入口](assets/screenshots/02-detect.png)
![识别结果（真实云端返回）](assets/screenshots/04-result.png)
![结果-建议与风险](assets/screenshots/04b-result-lower.png)

### 行情（纯行情，不再重复展示天气）

![行情-当前价与 14 天历史 + 7 天预测](assets/screenshots/06-market-price.png)
![行情-周统计、预测列表与周边市场](assets/screenshots/06b-market-price-lower.png)

### 记录与果园

![记录](assets/screenshots/07-records.png)
![记录详情（检测框）](assets/screenshots/08-record-detail.png)
![果园](assets/screenshots/09-orchard.png)
![地块详情](assets/screenshots/10-plot-detail.png)
![新增地块（含地块位置绑定）](assets/screenshots/10b-plot-edit.png)
![地块详情（位置 + 附近收购点）](assets/screenshots/10-plot-detail.png)

### 附近收购点（高德 POI；离线时为产区参考市场）

![附近收购点](assets/screenshots/16-nearby.png)
![附近收购点-列表](assets/screenshots/16b-nearby-lower.png)

### 智能体与工具

![智能体-结构化回答](assets/screenshots/12-agent-answer.png)
![我的（语音播报开关 + 文字大小）](assets/screenshots/13b-mine-lower.png)
![我的（大字号）](assets/screenshots/18b-mine-large-lower.png)
![数据来源（新增语音/字号/真实产区说明）](assets/screenshots/14-sources.png)

### 适老化（语音播报 / 语音提问 / 字号）

- 识别结果页头部「语音播报」按钮 + 首展自动播报；智能体页输入框旁「🎤 语音」、回答底部「朗读」、推荐问题下方「📋 生成巡检简报」；首页「播报天气」、行情「播报行情」；
- 我的页「语音播报」三开关（识别完成自动播报 / 天气预警 / 行情）+ 试听；「文字大小」小/默认/大，选中态与全页字号即时变化；
- 截图说明：`17-home-large.png` 与 `18b-mine-large-lower.png` 为切换到「大字号」后的首页与我的页（字号整体放大）；`13b-mine-lower.png` 为默认字号下语音开关与文字大小控件；因本轮验收时后端由受限环境启动（Low IL），页面如实显示「当前后端未启用语音（需 Windows SAPI），开关仍可保存，播报会自动跳过」——在普通桌面终端启动后端后该提示消失并实际播报，详见 docs/assets/VOICE_STATUS.md；
- 智能体截图展示新的上下文（地块/适熟/天气/行情）、「朗读」按钮与「生成巡检简报」入口。

> 截图清单见 `docs/assets/screenshots/manifest.json`（24 张，覆盖 14/14 个页面）；包含真实天气、地块位置、附近收购点、今日个性化提示、语音播报开关与字号对比截图。
> 分享海报页已补截 `15-poster.png`（海报页），原运行时测试仍保留：该页通过运行时测试验证（页面状态 `mode=image`、`posterPath` 成功生成，下载/分享/保存相册路径均走通），见 §2 智能体与工具服务测试 63/63。

## 5. 页面瘦身与更名（第四轮）

- **行情页**：去掉「天气 / 价格」双 tab 与所有天气请求/展示，打开即纯行情（地区/品种 picker、现价与涨跌、14 天历史 + 7 天预测、未来 7 天预测列表、周统计、周边市场、播报行情、行情数据来源 footer）；天气只在首页展示，不再重复；
- **首页**：删除独立价格卡/行情详情入口/页脚行情行、决策卡「销售时机」与「价格」chip、今日提示中的行情项；首页不再请求行情，保留天气、播报天气、今日个性化提示、采摘决策、地块与 6 宫格；
- **我的**：默认昵称由固定「栖霞果农」改为「果农」，点击昵称/编辑打开弹层可改（1~12 字，本地保存，旧默认值迁移不覆盖自定义昵称）；
- **智能体更名 Appily**：欢迎语、对话气泡、头像、标题/分享标题统一为 Appily / Appily 农事助手；首页、识别结果、记录详情入口文案同步改「问 Appily」；逻辑与四段结构不变；
- **测试**：首页三套（viewmodel 8 组、pages.smoke 9 项、weather-service 9 组）新增瘦身约束；智能体服务 63/63、运行时 37/37（含昵称编辑与 Appily 断言）；全量回归通过；截图移除旧的天气 tab 行情截图（`05-market-weather.png`），重拍首页/行情/我的/智能体等页面（共 24 张）。

## 6. 已知限制与说明

1. 天气、价格在 Key 不可用时为确定性离线模拟/示例数据，界面明确标识；接入真实 API 的方法见 `docs/DATA_SOURCES.md`；行情页不再展示天气，天气仅在首页；
2. 开发者工具对 `wx.createInferenceSession` 支持有限，端侧 ONNX 推理需真机验证；开发者工具中走云端/演示链路；
3. 截图通过自动化接口生成，未包含系统状态栏（小程序页面内容完整）；
4. 后端为 CPU 单进程推理，Nginx/队列等高并发部署不在本项目范围；
5. 单张照片估产为「画面内果实 × 220 g」，不是地块总产量；
6. 语音合成/识别依赖 Windows SAPI 中文语音包与识别器；在普通桌面终端启动后端后可用，受限/低完整性环境下自动降级（`/api/tts`、`/api/asr` 返回 HTTP 200 `ok:false`），具体见 `docs/assets/VOICE_STATUS.md`；
7. 收购点离线参考市场的坐标为参考位置，真实距离/报价以高德与现场为准；
8. 第五轮：真实微信登录需在 `server/.env` 配置 `WECHAT_APPID/WECHAT_SECRET`，未配置时为开发者模式（dev clientId，界面标注）；手机号/真实姓名不采集；个人库与头像位于本机后端 `server/data/`（已 gitignore），生产需 HTTPS、备份与访问控制；新用户为空数据，示例记录为只读且不进入个人库。

## 6. 复现步骤

```powershell
# 1) 启动推理服务
cd server
.\scripts\setup_env.ps1   # 首次
.\start.cmd

# 2) 微信开发者工具打开项目根目录（测试号 AppID，关闭域名校验）

# 3) 静态检查与单测
node tools/tests/core.test.js
node tools/check-mp.js
cd server; .\tests\run_tests.cmd

# 4) 截图（需已登录微信开发者工具）
& "C:\Program Files (x86)\Tencent\微信web开发者工具\cli.bat" auto --project <repo> --auto-port 9431 --trust-project
node tools/automator/screenshot.js --ws ws://127.0.0.1:9431
```


---

## 7. 第五轮验收记录（账号 / 个人数据库 / 任意果园 / 当前位置 / 空用户）

### 7.1 开发者工具实测

- 启动后自动登录/注册成功：`gs:auth` 写入 token，`mode=dev`、用户「果农」；**新用户** `gs:plots` 为空（0）、`gs:records` 为空（0）→ 满足「新用户不造假、该空即空」；记录页仍展示 4 条只读示例记录（由 `seed.buildDemo()` 提供，不写存储）。
- 演示账号：通过脚本把示例数据写入后端个人库（`PUT /api/auth/data`）并更新资料（`PUT /api/auth/profile`，昵称「演示农户」）后，`gs:auth.user.nickname=演示农户`、`lastSyncAt` 非 0；「我的」可展示登录/同步态。
- 后端 `/api/health`：`auth={mode:"dev",configured:false,users:N}`（不含 openid/secret）；个人库文件位于 `server/data/users/<uid>.db`。
- 截图环境说明：本轮开发者工具自动化截图多次因 IDE 进程退出/模拟器超时未能稳定完成，仅重新采集了首页（无行情版）与首页下部；其余 22 张为第四轮界面截图（不含第五轮账号/空态/定位新 UI），已在 README 标注。第五轮界面已由页面运行时测试（agent/mine/sources/poster 43/43）、账号真实后端联调（8/8）与上述开发者工具实测覆盖。

### 7.2 自动化与联调结果

- 后端：`cmd /c tests\run_tests.cmd` → **101 passed, 3 skipped**（原 81 项 + 23 项账号/个人库/快照/头像/鉴权；3 项真实 SAPI 跳过）。
- 账号真实后端联调：`node tests/account/live-backend.check.js` → **8/8 通过**（自动登录建库 → 昵称/头像上传落库 → 快照推送 → 换设备恢复 → 坏 token 401 自动重登换新 token → 离线降级 → 恢复/退出）。
- 账号单测 33/33；示例/空用户 19/19；示例记录只读 13/13；任意位置与当前定位 19/19；附近服务/页面 27/27 + 20/20；首页四套（9 组、10 项、9 组、15 组）；智能体 63/63 + 43/43；语音 24/24 + 8/8；字号 21/21；记录/地块 24/24、页面 19/19；识别 16/16；核心 20/20；智能体扩展 11/11；`check-mp`（14 页 / 6 组件 / 1.10MB）与 `check-secrets` 通过。
- 修复记录：重登 token 在同一秒内因 payload 完全相同导致「换新 token」失败；后端 token 增加随机 `jti` 后联调 8/8、后端 101 项通过（安全上也更合理）。

### 7.3 需求对照

| 需求 | 实现与验证 |
|---|---|
| ① 同步真实用户信息并落库 | 微信登录（配 AppSecret）或开发模式自动注册；昵称/头像（chooseAvatar + 微信昵称输入）/地区经 `PUT /api/auth/profile`、头像上传落库；不采集/不伪造真实姓名手机号 |
| ② 种植场地由用户自设、不限 18 产区 | 地区改为可选参考；地图选点/当前定位/城市搜索/手填地址；任意坐标自动推导就近参考产区（仅行情参考/兜底）；校验为名称+（位置或地址）；geo 19 项专测 |
| ③ 每个用户后台个人数据库、再登录恢复 | 首次登录创建 `server/data/users/<uid>.db`；快照/资料/头像落库；同账号换设备登录 `refreshData` 恢复（真实后端联调验证）；不同 clientId 数据隔离 |
| ④ 微信定位 + 高德找附近收购市场 | app.json 声明 scope.userLocation、requiredPrivateInfos(getLocation/chooseLocation)；nearby「使用我的当前位置」→ 定位→逆地理→高德 POI；无地块可用当前位置；可设为地块位置；高德不可用回退参考市场并标注；真实 Amap Key 当前 10009（需 Web 服务 Key），修复后自动生效 |
| ⑤ 新用户为空 + 示例保留 | `seed.ensureApp()` 空数据与旧示例迁移；`ensure()` 仅供测试；记录页固定示例记录只读区、详情只读；开发者工具实测新用户 0 地块 0 记录；示例不进入个人库/统计 |


---

## 8. 第六轮验收记录（登录注册、密码登录、统一地点）

- 后端：`cmd /c tests\run_tests.cmd` → **118 passed, 3 skipped**（121 项；auth 40/40，含注册/密码登录/凭据绑定/旧库迁移）；
- 真实 curl（8787）：注册 `lead_pw_xxxx` → `{ok:true, mode:"password", uid}`；密码登录 → 同 uid、`isNew:false`；错误密码 → `{ok:false, reason:"用户名或密码错误"}`；
- 小程序：account 33/33、账号凭据/游客 16/16、location 24/24、geo 27+20+20、home 10 组/冒烟/9 组/12 组、agent 63/63+43/43、records/seed、voice 24+8、font 21/21、storage 24、detect 16、core 20、agent-decision 11；`check-mp`（14 页含登录页）与 `check-secrets` 通过；
- 流程：无 token 且非游客 → 登录页；登录/注册成功 → 首页；退出 → 登录页；游客仅本机；登录页支持已登录账号绑定用户名密码；
- 首页首次进入会弹「允许访问位置？」说明，允许后定位并刷新天气，地点写入 `gs:location` + 活动地块，行情/附近/地块编辑共用；
- 截图：本轮截图环境仍不稳定，未新增登录页/定位弹窗截图；界面由页面运行时测试与接口实测覆盖。


---

## 9. 第七轮真实用户问题修复（定位 / 连接 / 语音 / 布局）

- **连接**：config baseUrl 由 192.168.1.8（示例值）改为当前 WiFi 局域网 IP 172.18.141.69:8787，timeout 20000；api.js 支持 settings.apiBaseOverride 与带服务器地址的排查提示；登录页/我的页增加服务器健康检查、重试、设置服务器地址/恢复默认。实测 LAN health 可达（auth=dev、users=24、engine=det）。
- **统一位置**：新增 pages/location（GPS/地图选点/18 预设），location.getCurrent 无位置返回 source:'none'（不再伪造默认产区中心）；GPS 不覆盖活动地块；mine 位置显示改为统一位置；GPS 逆地理失败→地图确认→取消则「我的位置（地址待确认）」。
- **附近收购点**：geo.getNearbyPoi 移除模拟点兜底（失败 source:'none'+可读原因）；nearby 默认跟统一位置（带 plotId 除外）、重新定位不改地块、改为「设为地块位置」才写回；卡片布局重排。高德 Key 仍为 10009，因此当前显示错误态+修 Key 引导（不再显示假市场）。
- **语音**：voice.js 修复 onPlay→settle→destroyAudio 导致无声；onEnded 才结束，超时 60s，setInnerAudioOption；失败可读提示；UI 播报中/停止状态修正。自动化测试通过；真实出声仍需从普通桌面终端启动后端（当前后端为 Low IL，SAPI unavailable）。
- **测试**：core 20、home 四套（13/10/9/12）、location 27+9、geo 29+21+26、seed 19、records 13、account 33+18、agent 63+50、login 15、voice 25+11、font 21、storage 24、records-pages 19、detect 25、agent-decision 11；check-mp 16 页/1.23MB；check-secrets 通过；后端 129 passed / 3 skipped。
- **仍待外部条件**：有效高德 Web 服务 Key（真实 POI/逆地理）；真实收购价数据源；普通桌面终端启动后端（语音）；真机端侧 ONNX（wx.createInferenceSession）联调；防火墙 8787 放行（手机访问）。


---

## 10. 第八轮修复（2026-12-16 晚）：账号记录 / 头像 / 真实行情 / 标签 / 端口

- **端口迁移**：8787 被无响应旧进程占用（PID 34056，当前会话 Access denied 无法结束），后端迁至 8788，config/start 脚本/排查提示同步更新；8788 局域网 health 实测可达，模型/行情路由正常。
- **标签**：backend `NAMES=unripe/ripe/overripe`；`MODEL_NAME_ALIASES={"mature":"ripe"}` 仅兼容旧权重回退；schema/check_api/test_api/test_model_deploy 更新；`POST /api/detect` 实测 `counts={unripe:1,ripe:2,overripe:0}`、labels 仅 ripe/unripe；前端 `normalizeCloudResponse` 实测可把 ripe 归一为内部 mature（UI 中文「适熟」）。
- **账号/记录**：`account.logout()` 先 pushData，失败按 uid 备份；`syncExistingLogin()` 把备份/本机游客数据与服务端快照按 id 合并再推送（合并后等一拍避开 applyingRemote 再推）。旧测试中“老用户覆盖本机”的断言按新语义改为“合并保留双方记录”；`account` 33/33、`account-credentials` 18/18、`pages-runtime` 50/50、`login-runtime` 15/15；真实后端 8788 联调 9/9。
- **头像**：mine 新增 `onPickAvatarAlbum`（chooseMedia→chooseImage 回退）、`prepareAvatar`（compressImage 78→50 二级、≤500KB 校验），`onSaveNickname` 先压缩后上传；游客/失败文案可读；微信 chooseAvatar 路径保留；live 头像上传/读取已由真实联调通过（头像 URL /api/avatar/26?v=…）。
- **行情**：
  - 后端 `server/market/service.py` 读取 xlsx 转换 CSV（23,248 有效行/113 市场/29 归一品种；真实日期 2020-05-01..2023-07-05；单位 元/公斤）；市场省市用词表推断；`quotes` 同城(2)>同省(1)>全国(0) + 最新日期排序；`/api/market/meta`、`/api/market/quotes` 实测：济南→济南堤口 3.00 元/公斤（2022-01-21）、烟台→青岛城阳 10.60（2023-07-05）、维纳斯黄金 supported:false 并列出可换品种。
  - 前端 `market.js` 新增 getMeta/getQuotes；行情页 realMode 主展示状态区（定位卡、真实品种 picker 来自 meta、主卡/走势/区间统计/同城优先市场/数据来源 warnings），旧 fixture 区隐藏；真实品种取自 xlsx（29 个归一品种）；定位卡按 source none/region/gps/manual/plot 展示；GPS 无地址或未设置位置时不再回退到参考苹果县，改全国最新+提示。实测 view builder 用真实接口数据通过。
  - CSV 旧文件保留；xlsx 原件复制至 server/data/market/apple_prices.xlsx，转换脚本 `server/scripts/import_market_xlsx.py`。
- **测试**：后端 129 passed / 3 skipped；前端 26 组测试全绿（account 33、cred 18、agent-pages 50、login 15、detect 25、font 21、location 27/9、geo 29/21/26、home 13/9/12/冒烟、voice 25/11 等）；check-mp（16 页/约 1.28MB）、check-secrets 通过。
- **未验证/限制**：真机端侧 ONNX、手机真机「预览」打开（无真机）；SAPI 语音在本自动化会话仍 unavailable；真实行情 CSV 实际并非 2026 年数据（页面已明示）；高德/和风 Key 仍无效（因此附近收购点仍显示 Key 修复引导，不伪造）。


---

## 11. 第九轮修复（2026-12-17）：天气地点 / 行情折叠 / 位置文案 / 启动后端

- 首页天气地点：`decorateLocation` 增加 `weatherPlaceName`，覆盖 `weather.location.name`（此前保留参考产区短名“吉县”）；GPS/地图选点使用真实城市（city 或地址中的 XX市），参考产区才用产区短名。实测 GPS 安阳文峰区 → name=文峰区、line=完整地址、positionLabel=当前定位；参考/未设置仍有「按参考产区」。
- 行情页：`sourceExpanded` 默认 false，数据来源与口径卡片折叠（摘要+展开/收起）；`buildLocationCard` 将 GPS/地图选点统一为「我的位置：…」，副标题说明 GPS/地图选点，不再用「自定义位置」。
- 网络：电脑 WiFi IP 从 172.18.128.221 变为 172.18.141.69；config 与 UI 示例更新到新 IP；`api.baseUrl()` 自动忽略旧 IP 的 apiBaseOverride。当前 8788 后端 health 实际为 UP、voice=ok、names=unripe/ripe/overripe（由桌面正常启动）。
- 启动脚本：根 `启动果识后端.cmd`（pause 保留错误）；`start.ps1` 打印当前 LAN URL 与语音提示；语法检查通过；端口默认 8788。
- 测试：home 13 组/冒烟/9 组/12 组、voice 11、font 21、account 33+18、pages-runtime 50、login-runtime 15、check-mp、check-secrets 通过；`weatherPlaceName` 实测通过。
- 说明：IP 由 DHCP 分配会变；若再次变化，在开始黑窗读取 `LAN` 地址，并在小程序登录页/我的页“设置服务器地址”修改为新 IP:8788，或改 config 后重新编译。旧 IP 覆盖值已忽略。


### 防火墙根因（手机连不上）

- 2026-12-17 现场只读检查：`Get-NetConnectionProfile` → WLAN / **Public**；`netsh advfirewall firewall show rule name=all dir=in` 中 Python 入站规则只覆盖 `D:\miniconda\python.exe`、`D:\anaconda\...\python.exe`、`C:\program files\python310\python.exe` 等，**没有本项目 `.venv\Scripts\python.exe` 或 8788 端口规则**；因此手机（同 WiFi）访问 8788 会被防火墙丢弃。电脑本机 127.0.0.1 / 本机 LAN IP 自测正常。已添加 `放行手机访问-8788.cmd`（右键管理员运行，profile=any）；并验证 config 已指向当前 IP 172.18.141.69。
- 手机端还需：与电脑同一 WiFi（Public 网络下不要用访客网络/AP 隔离）；预览若被域名校验拦截需在手机端开启开发调试/不校验域名；正式发布需 HTTPS 合法域名。


### 后端 ultralytics 缺失 / DevTools EMFILE（2026-12-17）

- 8788 现场 health：`ok=false`，错误 `models not loaded: ModuleNotFoundError: No module named 'ultralytics'`（PID 38424，由非 .venv 的 Python 启动；进程路径在当前会话不可见）。项目 .venv 实测 ultralytics 8.4.237 + torch 2.15.0+cpu；用固定后的 start.ps1 在临时 8799 启动：health ok、detect 1130.jpg → total=3、`{unripe:1,ripe:2,overripe:0}`。
- start.ps1 根因：加入的中文提示在 PowerShell 5.1 下因 UTF-8 无 BOM 被按 GBK 解释而语法错误；已改为纯 ASCII 并通过 `powershell -NoProfile -ExecutionPolicy Bypass -File server\start.ps1 -Port 8799` 实测启动。新增 `重启果识后端.cmd`（结束 8788 旧进程后以 .venv 启动）。
- DevTools EMFILE：`Error: EMFILE: too many open files, open ...\miniprogram-builder\...\compile\common.js`（appid wx561dfb9aaa358093，ide 2.01.2510290）。项目根含 .venv/server/缓存等大目录；已建 `devtools-project\`（project.config + private config + miniprogram junction），指导用户退出 DevTools 后打开该干净工程、清理缓存/重装兜底。真机调试的 devtools:// ERR_INVALID_URL 为工具 bug，优先预览。
- 手机连接：防火墙此前无 8788/.venv 规则且 WLAN=Public；新增 `放行手机访问-8788.cmd`（管理员运行，profile=any）。当前 IP 172.18.141.69:8788；config 已更新，旧 IP 覆盖值忽略。


### 最新行情 Xinfadi + 管理员提权脚本（2026-12-17）

- 新发地公开接口 POST `http://www.xinfadi.com.cn/getPriceData.html`（无 prodName、按日期）实测可用；`/api/market/live` 在临时 8799 返回 date=2026-12-17、9 条苹果报价、单位 元/斤（富士 3 个规格/花牛/国光/黄元帅/寒富/新疆阿克苏/丑苹果）。前端 `getLive` + 最新行情卡 + 历史卡标签区分；页面 buildLiveView 实测通过。后端测试 131 passed / 3 skipped。
- 当前 8788 仍被错误 Python 进程（PID 38424，缺 ultralytics）占用，本会话无权限结束（taskkill/Stop-Process/计划任务均 Access denied）；已提供自动提权脚本：`重启果识后端.cmd`（UAC → 加防火墙 → kill 8788 → .venv 启动）、`启动果识后端.cmd`（调用前者）、`放行手机访问-8788.cmd`（自动提权）、`检查后端状态.cmd`。若 UAC/结束仍失败需重启电脑。
- 新发地数据为北京批发市场公开报价（元/斤），不是用户本地收购价；用户 xlsx 历史数据仍截至 2023-07-05，页面已明确区分。


### 交付修复（地块/示例框/定位/新价格表）— 2026-12-17

- **地块丢失**：logout 不再重置 dev clientId；runRestore 在 auth.dirty 但本机用户数据为空时先拉取服务端，不推空快照；logout 本机为空时跳过推空。当前用户 30 已从旧账号 29 恢复“11”地块（DB 备份在 server/.tmp/db-backup-20261217-180245）。账号测试 33/33、凭据 18/18、页面运行时 50/50。
- **示例检测框 undefined**：detect-overlay 的 COLORS/LABELS 同时支持 ripe 与 mature，默认 ripe；新增 tests/record-detection-overlay.test.js，两个标签都有颜色和“适熟”文字。
- **定位**：首页增加 devtools 模拟定位提示；plot-edit 仅在本次选/改位置时同步统一位置；首页 activePlot 增加“用此地定位”（location.setFromPlot）按钮。天气地点测试通过。
- **价格数据**：新 xlsx 已替换并重新生成 CSV（23,248 rows，2026-01-01..2026-12-31；后端过滤未来，最新 2026-12-17）；market service 动态 note/warnings；行情页显示“数据表行情”；新发地 live 卡保留。临时 8799 实测 meta/quotes/live/detect 全部正常。
- **用户库审计**：30 users / 30 DB，无缺/多，表齐全，JSON/ID 一致；已修复用户 30 缺失地块。
- **后端环境**：当前 8788 仍是旧错误 Python 进程（PID 38424，缺 ultralytics，health ok=false；本会话无权限结束）；正确 .venv 在 8799 实测 health ok、detect 2 个苹果（ripe）、market/live 正常。需要用户在桌面运行 重启果识后端.cmd（UAC 是）后才能让 8788 恢复；若 UAC/结束失败需重启电脑。
- 测试：后端 131 passed/3 skipped；前端全绿；check-mp/check-secrets 通过。
