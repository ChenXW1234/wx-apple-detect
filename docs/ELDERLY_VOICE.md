# 适老化（语音播报 / 字号）+ 智能体增强 开发契约

> 本文件是第三轮需求（语音播报、字号调节、智能体能力扩展、真实产区数据）的团队契约。与 `DESIGN_SPEC.md` / `WEATHER_GEO.md` 同级。
> 目标场景：面向农村老年农户，降低文字阅读门槛；智能体只做「成熟度 + 地块 + 天气 + 行情」辅助，**不做病虫害/烂果识别**。

---

## 1. 语音播报 / 语音提问（后端 + 小程序）

### 1.1 架构

```
小程序 wx.createInnerAudioContext  ←  GET /api/tts?text=...   （后端用 Windows SAPI 中文语音合成，返回 WAV，缓存）
小程序 wx.getRecorderManager 录音 → wx.uploadFile → POST /api/asr （后端用 Windows SAPI 中文识别，返回文本）
```

- 语音合成/识别的实现都在后端（Windows SAPI：`Microsoft Huihui Desktop` zh-CN 语音、`Microsoft Speech Recognizer 8.0 zh-CN`），无需第三方 Key；
- 音频二进制不写入小程序包；后端按文本 hash 缓存 WAV（同文本二次请求直接返回缓存）；
- 语音是「增强」：后端不可用/合成失败时静默降级（toast 提示），不能阻塞识别或智能体主流程。

### 1.2 后端接口（server/）

`GET /api/tts?text=<中文>&rate=0`

- `text`：必填，≤200 字符；`rate`：语速 -3~3，默认 0；
- 成功：`200`、`Content-Type: audio/wav`、`Content-Length`，WAV 头 `RIFF....WAVE`；
- 失败：`200` JSON `{ok:false,reason}`（不得 500）；服务未启用/无中文语音时返回 reason；
- 缓存：`server/.tmp/tts/<sha1>.wav`，命中直接返回；header `X-TTS-Cache: hit|miss`。

`POST /api/asr`（`multipart/form-data`）

- 字段 `audio`：WAV 文件（16k/单声道最佳，≤2MB，≤15s）；可选 `hints`：JSON 数组字符串，例如 `["这周能不能摘","现在卖还是再等等","附近收购点"]`；
- 成功：`{ok:true,text:"…",confidence:0.82,engine:"sapi-zh-CN"}`；
- 失败：`{ok:false,reason:"…"}`（HTTP 200）；空音频/超限也返回 ok:false；
- 优先用 hints 构造受限语法（Choices），失败回退自由听写；单次处理超时 ≤20s。

`GET /api/integrations` 增加 `voice: {tts: "ok"|"unavailable", asr: "ok"|"unavailable", languages: ["zh-CN"]}`，`/api/health` 同步。

### 1.3 小程序服务（`services/voice.js`，mp-voice 负责）

```js
getConfig() -> { detect:boolean, weather:boolean, price:boolean, enabled:boolean }
setEnabled(key, value)          // 持久化到 storage 'gs:voiceConfig'
buildDetectionText(result, plot) -> string   // 见 1.4
buildWeatherText(weather, plot) -> string
buildPriceText(market) -> string
buildBriefText(brief) -> string
speak(text, { type, force }) -> Promise<{played:boolean, reason:string}>
  // 内部：POST 不适用 → GET {API.baseUrl}/api/tts?text=encodeURIComponent(text)；
  // 用 wx.createInnerAudioContext 播放；同一时间只播一条（先 stop 旧的）；播放失败 resolve played=false
stop()
startRecord() / stopRecord() -> Promise<{filePath, duration}>
transcribe(filePath, hints) -> Promise<{ok,text,confidence,reason}>  // wx.uploadFile 到 /api/asr
isAvailable() -> Promise<{tts:boolean, asr:boolean, reason}>
```

- `type` 对应开关：`detect` / `weather` / `price`；开关关闭时 `speak` 直接返回 `{played:false, reason:'disabled'}`；
- 自动播报只在「识别结果页首次展示完成」时触发一次，不得重复播报；
- 文本长度控制在 120 字以内（避免长音频）；金额/百分比要用口语化表达（如「百分之五十」可由 TTS 读，数字直接用阿拉伯数字即可）。

### 1.4 播报文本模板（口语化、老人能听懂）

- 识别完成：
  `本次巡检，一共检出苹果 {total} 个，成熟果 {mature} 个，未成熟果 {unripe} 个，过熟果 {overripe} 个。成熟比例 {pct}%。建议：{advice.title}。{过熟提醒}`
- 天气预警（有警报时）：
  `{title}：{detail 摘要}。建议{frost/rain 对应动作}。`
- 行情：
  `{variety}当前批发价 {price} 元一斤，比昨天{上涨/下降/持平}{changePct}。{趋势建议}。`
- 巡检简报：`{地块}，{日期}巡检：共 {total} 个果，成熟 {mature} 个，成熟比例 {pct}%。{建议一句话}。`

### 1.5 UI

| 位置 | 内容 | 负责人 |
|---|---|---|
| 我的 | 「语音播报」分组：识别完成自动播报 / 天气预警播报 / 行情播报 三个开关 + 「试听」按钮；服务不可用时说明 | mp-voice |
| 识别结果页 | 顶部/吸底增加「语音播报」按钮；若开关开启，首次展示后自动播报一次；设置「已自动播报」防重复 | mp-voice |
| 首页 | 天气卡增加「播报天气」小按钮（图标 + 文案） | lead（首页已有改动） |
| 行情页 | 行情主卡增加「播报行情」按钮（第四轮后行情页为纯行情，无天气播报） | lead |
| 智能体 | 输入框旁增加「按住说话」/「语音提问」按钮：录音→转写→填入输入框并自动发送；回答卡片增加「朗读」按钮；播报文本用 `build...Text` | lead |
| 我的 | 「文字大小」分组（小 / 默认 / 大），即字号调节入口 | mp-font |

---

## 2. 字号调节（全局，mp-font 负责）

- 存储：`gs:settings.fontScale`，取值 `'small' | 'normal' | 'large'`，默认 `'normal'`；
- 实现：CSS 变量 `--fs`：
  - `small: 0.92`、`normal: 1`、`large: 1.18`；
  - 全项目 WXSS 中所有 `font-size: <n>rpx;` 改为 `font-size: calc(<n>rpx * var(--fs, 1));`（脚本批量替换，人工抽查）；
  - 每个页面 WXML 第一行加 `<page-meta page-style="{{pageMetaStyle}}"></page-meta>`，页面 JS 在 `onShow`（无 onShow 的在 onLoad）`setData({ pageMetaStyle: '--fs:' + scale })`；
  - 公共组件（ring/line/grade-bar/detect-overlay/empty-state/section-head）继承页面变量，无需单独处理；组件内 JS 内联 px 字号（环形图中心）可不缩放。
- 我的页面「文字大小」分段控件（小/默认/大），切换后立即生效并 toast；切换后返回其他页面 `onShow` 应看到新字号；
- 验收：`node tools/check-mp.js` 通过；至少 3 个代表性页面（首页/记录/行情）截图对比字号差异；不能出现文字溢出/截断明显。

---

## 3. 智能体能力扩展（lead 负责 decision.js / 页面，mp-voice 只接语音）

定位：基于「成熟度检测 + 地块 + 天气 + 收购行情」的辅助助手，**不做病虫害/烂果识别**。新增意图与回答：

| 意图 | 触发示例 | 回答要点 |
|---|---|---|
| harvest（已有） | 这周能不能摘 / 什么时候采摘 | 成熟度 + 未来 3 天天气 + 建议天数/分批 |
| market（增强） | 现在卖还是再等等 / 行情怎么样 | 当前价、周涨跌、7 日预测，口语化解读「平稳/上涨/回落」，给建议 |
| weatherRisk（增强） | 有霜冻吗 / 连阴雨要注意什么 | 读和风预警 + 未来 3 天，给防冻/排水/抢收动作 |
| recordSummary（新增） | 东坡 3 号园这一个月成熟情况怎么样 | 读取该地块最近记录：次数、平均成熟比例、趋势（上升/持平）、最近一次结论 |
| stats（新增） | 预估产量多少 / 今年收成怎么样 | 地块树龄/株数/面积估产、最近记录画面估重、说明口径 |
| channel（新增） | 附近哪里收苹果 / 收果点推荐 | 结合地块坐标 + 附近收购点（距离最近 2~3 个）+ 行情，给联系/询价建议；无 POI 时说明需绑定位置/高德 Key |
| knowledge（新增） | 苹果摘下来怎么存放 / 什么时候套袋 | 本地知识库 `data/knowledge.js` 匹配回答（存储、套袋、品种成熟期、采后预冷、防冻常识），标注「通用农技常识」 |
| brief（新增） | 生成巡检简报 / 总结一下 | 汇总识别 + 天气 + 行情 + 建议，输出简短简报文本（可朗读） |
| summary（兜底） | 随便问 | 结合可用上下文给综合建议，不足时提示先识别/绑定位 |

- 上下文扩展：`decision.buildAgentAnswer(question, ctx)` 的 `ctx` 支持 `{ detection|record, weather, market, plot, records, stats, pois, now }`；
- 回答结构保持四段：结论 / 依据 / 风险 / 下一歩，新增 `answerKind`、`references`、`voiceText`（可直接朗读的 120 字内文本）；
- 个性化「今日提示」：新增 `decision.buildDailyTip({detection, weather, market, plot, month})`，返回 `{title, items:[{level,text}], voiceText}`，首页展示（版本 2：成熟度 + 天气 + 月份/物候期组合，不是通用科普）；
- 知识库 `data/knowledge.js`：条目 `{id, keywords:[], title, answer, category}`，至少覆盖：采后预冷/贮藏、套袋时间、品种成熟期（红富士/嘎啦/秦冠/花牛/维纳斯黄金/瑞雪）、霜冻预防、连阴雨排水、采后分级，**不得包含病虫害识别内容**；
- 所有回答不得编造实时数据：没有真实天气/行情时明确说明「当前为离线模拟/示例」，并给替代建议。

---

## 4. 真实产区与收购点数据（lead 负责）

- 扩展 `config.REGIONS`：覆盖 **18 个真实苹果主产县**（山东栖霞/沂源、陕西洛川/白水、甘肃静宁/天水、新疆阿克苏/伊犁、河北顺平/昌黎、山西临猗/吉县、河南灵宝、辽宁瓦房店、云南昭通、四川盐源、宁夏中卫、青海乐都），每个含真实经纬度、地级市、市场名；
- 气候参数：按纬度生成 `monthlyMean`（12 个月）与日较差、湿度，保证确定性天气模拟合理（不再手写少量产区）；
- 收购点兜底：不再生成「示例收购点」假名称，改为 `data/poi-fixtures.js` 中**真实存在的产区市场**（每产区 2~4 个，含名称/地址/近似坐标），前端标注「离线参考点（高德服务不可用，距离为直线距离）」；高德可用时仍以真实 POI 为准；
- 天气离线降级文案：从「示例数据」改为「离线模拟（和风天气未连接）」并在数据来源页说明；真实 Key 可用时自动展示「和风天气」；
- 更新 `docs/DATA_SOURCES.md`、数据来源页文案、README 功能说明。

---

## 5. 文件归属

| 范围 | 负责人 |
|---|---|
| `server/integrations/voice.py`（或 `tts.py`/`asr.py`）、`server/scripts/tts.ps1`/`asr.ps1`、`server/app.py` 路由、`server/tests/test_voice.py`、README | backend-voice |
| `miniprogram/services/voice.js`、`pages/mine/**`（语音开关 + 字号入口之外的语音部分）、`pages/result/**`（自动播报） | mp-voice |
| `miniprogram/**/*.wxss`（字号 calc 化）、所有页面 `page-meta`/`pageMetaStyle`、`pages/mine/**` 字号分段控件、`utils/font-scale.js` | mp-font |
| `services/decision.js`、`data/knowledge.js`、`config/index.js`、`data/poi-fixtures.js`、`data/weather-fixtures.js`（climate 兼容）、`pages/home/**`、`pages/agent/**`、`pages/market/**`（播报按钮）、`pages/sources/**`、文档 | lead |
| `pages/detect/**`、`pages/result/**`（抽样区域已有，语音按钮由 mp-voice 加） | lead / mp-voice 协调 |

---

## 6. 验收

1. 后端 `cmd /c tests\run_tests.cmd` 全绿（新增 TTS/ASR 测试）；`GET /api/tts?text=测试` 返回 WAV（RIFF 头）；`POST /api/asr` 对生成的 WAV 能返回中文文本（允许识别不完全准确，但必须 ok:true）；
2. 小程序：`node tools/check-mp.js`、`node tools/check-secrets.js`、既有全部单测通过；
3. 字号：我的切换小/默认/大后，首页/记录/行情字号明显变化且无溢出；
4. 语音：开关可开；识别结果页首次展示自动播报（开发者工具可用）且只播一次；智能体语音提问→转写→回答→朗读链路可用；后端不可用时静默降级；
5. 智能体：9 类意图均有可用回答；巡检简报可生成并朗读；知识库不含病虫害内容；
6. 真实数据：18 个真实产区可选；离线收购点为真实市场名称并明确标注；Key 修复后自动切换真实天气/POI；
7. 截图更新：首页（个性化今日提示 + 字号）、我的（语音/字号开关）、识别结果（语音按钮）、智能体（语音提问 + 简报）、附近收购点（真实市场名）。
