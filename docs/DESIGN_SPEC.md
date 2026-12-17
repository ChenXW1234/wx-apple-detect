# 果识 · 苹果成熟度识别与农事决策小程序 — 建设规格书（团队共享契约）

> 本文件是页面/服务/数据的**唯一契约**。所有成员写代码前先读本文件；任何契约改动必须先在团队消息里与 lead 对齐。
> 产品名：**果识**（副标题：一拍识熟 · 知天卖果）

## 1. 产品目标

面向苹果种植户的「识别 + 决策」小程序闭环：拍照识别每颗苹果并判定成熟度 → 结合当地天气与批发价 → 直接给出「什么时候摘、什么时候卖」的可执行建议 → 记录按地块沉淀 → 智能体用自然语言回答农事问题。

## 2. 技术边界（必须遵守）

- 原生微信小程序（无 npm 依赖、无第三方 UI 库、无云开发强依赖）。
- 使用 CommonJS `require()`；ES6 语法；2 空格缩进；单引号；分号可选但同一文件保持一致。
- 所有网络请求集中经 `services/api.js`（检测后端的 baseURL 在 `config/index.js`），不得在页面里硬编码 URL。
- `wx` API 只在函数内部调用（模块顶层不要调用 wx），保证 Node 可单测。
- 图片路径用小程序包内绝对路径（`/images/...`）。
- 所有金额单位「元/斤」，重量 kg，面积 亩，坐标一律归一化 0~1。
- 文案全中文、面向农户、短句口语化；禁止 TODO/占位符；必须处理空状态与出错状态。
- 主包体积上限 2MB：图片必须压缩，禁止引入 >200KB 的单图。

## 3. 视觉设计系统（app.wxss 已定义变量，页面直接用）

```
--color-primary:#2F7A45   /* 主绿 */
--color-primary-deep:#1C4A2B
--color-primary-soft:#E8F2EA
--color-accent:#C94F45    /* 果红，适熟 */
--color-gold:#C79A3B
--color-warn:#D9822B
--color-danger:#C0392B
--color-frost:#4C7FB8
--color-unripe:#7FA35C    /* 未熟 */
--color-mature:#C94F45    /* 适熟 */
--color-overripe:#8C6239  /* 过熟 */
--color-bg:#F6F4EC
--color-card:#FFFFFF
--color-text:#1F2A20
--color-text-2:#6E7A6F
--color-text-3:#9AA398
--color-line:#E7E3D8
```

- 字体：系统默认；数字可用 `font-family: 'DIN Alternate','Helvetica Neue',sans-serif`。
- 卡片：白底，`border-radius: 28rpx`，`box-shadow: 0 8rpx 28rpx rgba(31,42,32,.06)`，内边距 28rpx。
- 页面左右安全边距：`32rpx`；区块间距 `28rpx`。
- 标题：区块标题 32rpx/600，辅助说明 24rpx/颜色 text-2；正文 28rpx；大数字 64rpx/700。
- 按钮：主按钮绿色渐变（`linear-gradient(135deg,#2F7A45,#1F5A33)`）白字、高 92rpx、圆角 46rpx；次按钮白底绿边；文字按钮 26rpx。
- 标签 chip：高 48rpx、圆角 24rpx、字号 22rpx。
- 统一使用 app.wxss 中的 `.card` `.section` `.row` `.muted` `.pill` `.btn-primary` `.btn-ghost` `.safe-bottom` 等工具类；页面私有样式写各自 wxss。
- 顶部默认使用微信原生导航栏；`app.json` 已设置导航栏米色 `#F6F4EC`、黑字。页面 `index.json` 里设置 `navigationBarTitleText`。
- 图标：优先用文字符号/几何 CSS；需要位图时用 `/images/tabbar/*.png` 或 `/images/logo.png`。

## 4. 页面地图（app.json 已固定，禁止新增/改名）

| 路由 | 类型 | 说明 | 负责人 |
|---|---|---|---|
| `pages/home/index` | tab 首页 | 天气+预警+价格+决策+地块概览 | mp-home-market |
| `pages/market/index` | tab 行情 | 天气预报 / 价格走势 / 地区品种切换 | mp-home-market |
| `pages/detect/index` | tab 识别 | 拍照/相册 → 选择地块 → 分析 → 跳结果 | mp-detect |
| `pages/records/index` | tab 记录 | 识别记录列表 + 统计 + 地块筛选 | mp-records-orchard |
| `pages/mine/index` | tab 我的 | 订阅提醒、海报、数据来源、设置 | mp-agent-tools |
| `pages/result/index` | 普通 | 识别结果详情（叠加框/占比/建议） | mp-detect |
| `pages/record-detail/index` | 普通 | 单条记录详情 | mp-records-orchard |
| `pages/orchard/index` | 普通 | 地块列表 + 汇总 | mp-records-orchard |
| `pages/plot-edit/index` | 普通 | 新增/编辑地块 | mp-records-orchard |
| `pages/plot-detail/index` | 普通 | 地块详情 + 成熟度趋势 + 农事记录 | mp-records-orchard |
| `pages/agent/index` | 普通 | Appily 农事助手对话 | mp-agent-tools |
| `pages/sources/index` | 普通 | 数据来源与免责说明 | mp-agent-tools |
| `pages/poster/index` | 普通 | 分享海报生成/保存 | mp-agent-tools |
| `pages/nearby/index` | 普通 | 附近收购点（以当前地块坐标搜索，高德 POI 优先，示例数据兜底） | mp-geo |

通用交互：
- tab 页必须在 `onShow` 调用 `require('../../utils/tabbar').syncTabBar(this, n)`（index 0 首页 1 行情 2 识别 3 记录 4 我的）。
- 页面进入需要最新数据时用 `onShow` 重新取数（本地存储/服务）。
- 所有保存/删除/订阅等写操作成功用 `utils/ui.js` 的 `toast()` / `confirm()`。
- 空状态统一用 `components/empty-state`。

## 5. 数据模型（字段名不可变）

```js
// 地块 Plot
{ id:'plot_1710000000', name:'东坡 3 号园', varietyKey:'fuji', varietyName:'红富士',
  treeAge:8, areaMu:12.5, treeCount:420, regionKey:'yantai', regionName:'山东·烟台栖霞',
  note:'', createdAt:'2026-10-02 09:00', updatedAt:'2026-12-01 10:00' }

// 农事活动 Activity
{ id:'act_x', plotId:'plot_x', type:'prune'|'spray'|'fertilize'|'irrigate'|'harvest'|'other',
  typeName:'修剪', date:'2026-12-01', title:'冬季修剪', note:'', createdAt }

// 识别记录 Record（保存后）
{ id:'rec_x', plotId, plotName, varietyKey, varietyName, regionKey,
  createdAt:'2026-12-14 10:32', createdAtTs: 1765000000000,
  image:'/images/samples/orchard_ripe.jpg' | wxfile://...,
  imageWidth:720, imageHeight:405, source:'camera'|'album'|'sample',
  engine:'device'|'cloud'|'demo', engineLabel:'端侧模型',
  counts:{unripe,mature,overripe}, total, ratios:{unripe,mature,overripe},
  yieldKg: 5.7, avgWeightG: 220,
  advice:{ code, title, summary, daysToPick, suitableRatio, confidence, evidence:[], risks:[], actions:[] },
  detections:[{id,cls,label,conf,x,y,w,h}] }

// 识别结果 DetectResult（未保存，detect.run 返回）
同上，但 id 由服务生成，多字段 elapsedMs, engineFallbackReason

// 天气 Weather
{ regionKey, regionName, updatedAt:'12-14 08:00', source:'示例数据 · 可接入和风天气',
  now:{ temp:6, feelsLike:4, text:'晴', icon:'sunny', humidity:42, windDir:'西北风', windLevel:3, pm25:38 },
  daily:[{ date:'2026-12-14', weekday:'周一', dateLabel:'今天'|'明天'|'12/16', text, icon,
           tempMin:-2, tempMax:8, rainProb:10, rainMm:0, windLevel:4, windDir:'西北风', frostRisk:false }],
  alerts:[{ type:'rain'|'frost'|'wind', level:'注意'|'预警'|'提示', title:'霜冻预警',
            date:'12/16', window:'48 小时内', detail:'最低气温 -3℃，注意防冻', color:'frost' }] }

// 行情 Market
{ regionKey, regionName, varietyKey, varietyName, marketName:'栖霞果品批发市场',
  unit:'元/斤', current:3.65, changePct:2.1, changeAmount:0.08, updatedAt:'12-14 08:00',
  source:'示例数据 · 可接入农业农村部信息中心/惠农网',
  history:[{date:'11-30', price:3.42}...14 天], forecast:[{date:'12-15', price:3.6}...7 天],
  summary:{ weekAvg:3.55, weekHigh:3.72, weekLow:3.41, momPct:1.8 } }

// 智能体回答 AgentAnswer
{ intent:'harvest'|'sell'|'weather'|'manage'|'summary',
  conclusion:'……一句话结论',
  evidence:['…','…'], risks:['…'], actions:[{text:'…', deadline:'12/16 前'}],
  references:['识别结果','未来 7 天天气','烟台红富士批发价'],
  confidence:0.86, generatedAt:'12-14 10:35' }
```

## 6. 服务契约（services/*.js，全部同步或返回 Promise，可直接 require）

### config/index.js（lead 维护）
```js
module.exports = {
  APP: { name:'果识', version:'1.0.0', slogan:'一拍识熟 · 知天卖果' },
  API: { baseUrl:'http://127.0.0.1:8787', timeout:8000, enabled:true },
  INFER: { engine:'auto', useDevice:true, deviceModelUrl:'/models/yolov8n_apple.onnx',
           inputSize:640, confThreshold:0.25, iouThreshold:0.7, maxDet:100 },
  AVG_APPLE_WEIGHT_G: 220,
  DEFAULT_REGION: 'yantai', DEFAULT_VARIETY: 'fuji',
  REGIONS: [{key, name, short, market, province}...],
  VARIETIES: [{key, name, desc}...],
  SUBSCRIBE: { templateIds:{ harvest:'', weather:'', price:'' }, enabled:true },
  AGENT: { greeting:'…', suggestions:['这周能不能摘？','现在卖还是再等等？','雨天前要注意什么？'] },
}
```

### data/*.js（lead 维护）
- `data/regions.js` / `data/varieties.js`：静态字典（也可并入 config）。
- `data/weather-fixtures.js`：`buildWeather(regionKey, date)` 确定性生成 7 天天气 + 预警。
- `data/price-fixtures.js`：`buildMarket(regionKey, varietyKey, date)` 确定性生成 14 天历史+7 天预测。
- `data/demo-detections.js`：示例照片的离线演示检测结果（已生成）。
- `data/seed.js`：首次启动写入的演示地块/记录/农事活动。

### utils
- `utils/storage.js`：`get(key, fallback)`, `set(key, val)`, `remove(key)`, `clearAll()`，key 自动加 `gs:` 前缀；用 `wx.getStorageSync`，Node 环境无 wx 时用内存 Map（便于单测）。
- `utils/format.js`：`percent(v, digits=1)`（0.543→'54.3%'）、`dateLabel(ts)`、`money(v)`、`kg(v)`、`signedPct(v)`、`pad2`、`relativeDay(dateStr)`。
- `utils/ui.js`：`toast(title, icon='none')`、`confirm({title,content})`→Promise<bool>、`loading(title)`、`hideLoading()`、`haptic()`。
- `utils/tabbar.js`：`syncTabBar(page, index)`。
- `utils/chart.js`：`line(canvas, ctx, opts)`、`ring(canvas, ctx, opts)` 的绘制函数（供组件调用）。
- `utils/id.js`：`uid(prefix)`。

### services/api.js（lead）
```js
request({ url, method='GET', data, timeout, header }) -> Promise<res.data>  // 失败 reject {code,message}
getHealth() -> Promise<{ ok, engine, detector, classifier, device }>
uploadDetect(filePath, { plotId, variety, engine }) -> Promise<DetectResult>
isBackendEnabled() -> boolean
```
`uploadDetect` 用 `wx.uploadFile`，字段名 `image`；超时 15s。返回后由 `services/detect.js` 归一化。

### services/detect.js（mp-detect 负责人）
```js
run({ filePath, imageWidth, imageHeight, source, plotId|plot, engine }) -> Promise<DetectResult>
  // engine 顺序：'device' (若支持) → 'cloud' (api.enabled 且健康) → 'demo'（仅示例照片）
  // 返回含 counts/ratios/total/detections/advice（advice 调 services/decision.js 生成）
runDemo(sampleKey) -> Promise<DetectResult>     // 使用 data/demo-detections.js
getEngineStatus() -> Promise<{ mode:'device'|'cloud'|'demo', label, detail }>
saveTempImage(tempFilePath) -> Promise<string>  // wx.getFileSystemManager().saveFile，失败返回原路径
```
实现注意：端侧先用 `wx.createInferenceSession` 能力探测 + ONNX 模型下载缓存（`wx.downloadFile` 到 USER_DATA_PATH），失败静默降级并记录 `engineFallbackReason`；云端失败且非示例照片时 reject 并提示。检测结果统一在这里补 `advice`、`yieldKg`、`engineLabel`、`elapsedMs`。

### services/decision.js（lead，核心决策引擎）
```js
buildDetectionAdvice({ counts, ratios, total }, { weather, market, plot, varietyKey }) -> advice
buildAgentAnswer(question, context) -> AgentAnswer   // context:{ record|detection, plot, weather, market }
pickContextSummary(context) -> { chips:[{label,value,type}], hasDetection, hasWeather, hasMarket }
```
规则要点：适熟比例阈值（≥60% 可开摘 / 40~60% 试采 / <40% 再等）；剩余天数估算（未熟占比、日均温）；降雨/霜冻/大风窗口 -> 抢收/防冻/避免作业；价格 7 日涨跌 -> 卖/等；输出结论/依据/风险/行动（含日期），不得出现「可能大概」等空话。

### services/weather.js（mp-home-market）
```js
getForecast(regionKey, date?) -> Promise<Weather>   // 本地 fixtures + 未来 7 天；regionKey 缺省 config.DEFAULT_REGION
getAlertSummary(weather) -> string                  // 首页一句话
```

### services/market.js（mp-home-market）
```js
getPrice(regionKey, varietyKey, date?) -> Promise<Market>
getChangeText(market) -> string                     // '较昨日 +0.08 元/斤 (+2.1%)'
```

### services/records.js（mp-records-orchard）
```js
list({ plotId } = {}) -> Record[]                  // 按 createdAtTs 倒序
get(id) -> Record|null
save(result, { plotId } = {}) -> Record            // 生成 id、写存储；同时更新地块更新时间
remove(id) -> void
stats() -> { count, totalApples, avgSuitable, yieldKg, byPlot:[{plotId,plotName,count,totalApples,avgSuitable}] }
listByDate() -> [{ label, items:[Record] }]        // 今天/昨天/更早
```

### services/plots.js（mp-records-orchard）
```js
list() -> Plot[]; get(id) -> Plot|null; save(plot) -> Plot; remove(id) -> void
activities(plotId) -> Activity[]; addActivity(plotId, activity) -> Activity; removeActivity(id) -> void
summary() -> { plotCount, areaMu, treeCount, avgSuitable, yieldKg, latestRecordAt }
plotInsights(plotId) -> { records:Record[], trend:[{date, suitable}], latest:Record|null,
                          avgSuitable, yieldKg, activityCount }
```

### services/agent.js（mp-agent-tools）
```js
getGreeting(context) -> AgentMessage                 // {id, role:'assistant', type:'structured', answer, ts}
ask(question, context) -> Promise<AgentMessage>      // 调用 decision.buildAgentAnswer，400ms 打字延迟
suggestions(context) -> string[]
history() -> AgentMessage[]; append(msg); clear()
```

### services/subscription.js（mp-agent-tools）
```js
getConfig() -> { harvest:true, weather:true, price:true, enabled }
saveConfig(cfg)
request(templates=['harvest']) -> Promise<{granted:boolean, simulated:boolean, tip}>
  // 有 templateId 时 wx.requestSubscribeMessage；无 templateId 时模拟成功并说明
```

### services/poster.js（mp-agent-tools）
```js
buildCanvas(page, { record|detection, plot, advice, weather }) -> Promise<string>  // 返回临时文件路径
// 绘制 750x1200 海报：品牌头、照片（含色块图例）、三档数量与占比、建议结论、天气/价格一句、底部提示、logo
```

## 7. 共享组件（lead 维护，目录 components/）

- `components/line-chart`：属性 `points`(history)、`forecast`、`height`(px, 默认 180)、`color`、`unit`；canvas 2d 绘制折线+渐变面积+虚线预测+首尾数值。
- `components/ring-chart`：属性 `value`(0~1)、`size`(px 默认 180)、`label`、`segments`（可选三档占比数组 [{value,color}]）；中心显示百分比与标签。
- `components/empty-state`：属性 `icon`(默认 '🍎')、`title`、`desc`、`actionText`；事件 `action`。
- `components/section-head`：属性 `title`、`desc`、`actionText`；事件 `action`。
- `components/grade-bar`：属性 `counts`、`total`；三色水平占比条 + 图例（未熟/适熟/过熟）。
- `components/detect-overlay`：属性 `image`、`imageWidth`、`imageHeight`、`detections`、`active`(是否显示框)；WXML 绝对定位按容器宽高比叠加三色检测框与标签，点击触发 `preview` 事件。
  （detect-overlay 初版为 canvas，后统一为 WXML/CSS 渲染以保证截图与真机一致；其余 lead 实现）

## 8. 页面详细要求

### 8.1 首页 pages/home
1. 顶部位置行：定位图标 + 地区 picker（`config.REGIONS`）+ 日期/星期 + 右「预警 N 条」。
2. 天气主卡：大号温度、天气文案、体感/湿度/风力、今日高低温；背景浅绿渐变；右上角天气图标用文字符号。
3. 7 天预报横条：7 列，星期/符号/最高最低温/降雨概率小水滴；今天高亮。
4. 预警区：有预警时每类一条卡片（降雨蓝/霜冻紫/大风橙），含类型标签、日期窗口、detail；无预警显示「未来 7 天无极端天气预警」。
5. 决策卡（核心，第四轮修订）：标题「今日农事决策」；主结论（如「建议 3 天内采第一批，适熟 54%」）；一行「采摘窗口」；依据 chips（适熟比例 / 天气窗口）；按钮「问 Appily」→ agent，文字按钮「去识别」→ detect。销售时机与价格 chip、行情解读由底部「行情」tab 与 Appily 承担。
6. （第四轮已移除）原价格卡/迷你走势/「行情详情」入口全部删除：首页不展示行情、不请求行情；行情统一在底部「行情」tab。
7. 地块概览：`plots.summary()` 三数字；地块横滑卡（名称/品种/适熟比例环/最近检测）；「识别新照片」按钮；「管理地块 →」→ orchard。
8. 快捷入口 6 宫格：拍照识别 / 识别记录 / 附近收购点 / Appily 农事助手 / 管理地块 / 分享海报。
9. 底部天气数据来源一行（示例/离线说明），点击 → sources；不再有行情来源行。
10. 下拉刷新 `enablePullDownRefresh`；onShow 刷新数据。
> 首页所有数字必须来自 services，不允许硬编码；每个区块 loading/空数据都要有兜底。

### 8.2 行情 pages/market（第四轮修订：纯行情）
- 顶部常显地区 picker + 品种 picker，无「天气 / 价格」分段；页面不再请求或展示天气。
- 当前价大卡 + 涨跌 + 「播报行情」+ 14 天历史 / 7 天预测走势 + 未来 7 天预测紧凑列表（日期/预测价/较现价涨跌）+ 周统计（周均价/最高/最低/环比）+ 周边市场对比表 + 行情数据来源。
- 地区、品种切换立即刷新；下拉刷新、加载/失败/空态保留。

### 8.3 识别 pages/detect
- 顶部说明卡：「端侧检测 · 照片不上传」+ 引擎状态 chip（来自 detect.getEngineStatus）。
- 主操作按钮「拍照识别」`wx.chooseMedia({sourceType:['camera']})` + 「从相册选择」。
- 地块选择器（默认第一块，无地块时提示去创建，但仍可识别）。
- 「示例照片体验」横滑 4 张（`/images/samples/*.jpg`），点击直接识别并标注「演示数据」。
- 选中图片后本页展示预览 + 「开始识别」；识别中展示进度步骤动画（读取图片→检测果实→成熟度分级→生成建议）；成功后 `wx.navigateTo` 到 result，用 `wx.setStorageSync('gs:pendingResult', result)` 传递（结果对象可能 >1MB，改为 storage 传递；传递后 result 页读取）。
- 最近识别记录横条（最多 3 条）→ record-detail。
- 失败态：说明原因（推理服务未连接/模型不可用）+ 重试按钮 + 示例照片入口。

### 8.4 结果 pages/result
- 顶部图片 + detect-overlay 叠加框（未熟绿/适熟红/过熟棕，图例）；点击图片可全屏预览原图（无框）。
- 核心数字卡：总果数、预估产量、适熟比例（ring-chart 三色）。
- 三档卡片：未熟/适熟/过熟 数量、占比、一句解释（未熟：果面青、糖度低；适熟：着色好、可采；过熟：易落果、需优先处理）。
- 决策卡：主建议 + 建议采摘天数 + 依据/风险/行动列表（来自 advice，带日期）。
- 天气影响条：未来 3 天降雨/霜冻摘要。
- 操作栏（吸底）：保存记录（主）、问 Appily、分享海报、重新识别。
- 未保存时退出提示（`wx.enableAlertBeforeUnload` 可用则用；不可用忽略）。
- 页脚显示引擎、耗时、模型说明。

### 8.5 记录 pages/records
- 顶部统计卡：识别次数 / 累计果实 / 平均适熟比例；按地块筛选 chips（全部+地块）。
- 列表按日期分组（今天/昨天/更早），item：缩略图、地块名+品种、时间、三档堆叠条、适熟比例大字、引擎标签；点击 → record-detail。
- 空状态 → 去识别。

### 8.6 记录详情 pages/record-detail
- 图片+叠加框（复用 detect-overlay）、统计、建议快照、地块信息、操作（问 Appily/分享海报/删除记录）。
- 删除二次确认后返回列表。

### 8.7 果园 pages/orchard
- 汇总卡（地块数/总面积/总树数/平均适熟/预计产量）。
- 地块卡片列表（含最新一次检测环、农事记录数、操作按钮），右下角悬浮「+ 新增地块」→ plot-edit。
- 空状态引导新增地块。

### 8.8 地块编辑 pages/plot-edit
- 字段：名称*、品种 picker*、树龄（年）、面积（亩）、株数、地区 picker、备注；必填校验与范围校验；保存后返回上一页并刷新；编辑模式支持删除（二次确认，有关联记录时提示保留记录）。

### 8.9 地块详情 pages/plot-detail
- 基本信息卡 + 地块成熟度趋势（line-chart：该地块各次记录适熟比例）+ 预计产量。
- 最近识别记录（最多 5 条）。
- 农事记录时间线 + 「+ 记录农事」弹层（类型 picker/日期 picker/标题/备注）→ plots.addActivity。
- 操作：编辑地块、去识别。

### 8.10 Appily 农事助手 pages/agent
- 顶部上下文条：地块 picker + 识别摘要（适熟%）+ 天气摘要 + 价格摘要 chips（来自 pickContextSummary）。
- 对话区：欢迎语（说明可用上下文）；用户消息右气泡；助手结构化卡片：结论（高亮）、依据（列表）、风险（警示色列表）、下一步（编号行动，带 deadline）；底部「参考：…」小字。
- 推荐问题 chips（config.AGENT.suggestions + 动态：如「这周能不能摘」「雨天前要注意什么」）。
- 输入框 + 发送；正在输入动画（三点）。
- 无识别记录时仍可用天气/价格上下文回答，并提示先识别更准。
- 历史保存在 storage，切换页面不丢；清空按钮。

### 8.11 我的 pages/mine
- 用户卡：logo/头像、昵称（默认「果农」，第四轮起可点击编辑，最多 12 字，本机保存）、地区、数据本机存储说明。
- 统计：识别次数/地块数/农事记录数。
- 订阅提醒卡：三个开关（采摘提醒/天气预警/价格波动）+ 说明；开启时调 `subscription.request`，失败/模拟给出 toast。
- 功能列表：分享海报 → poster；数据来源 → sources；推理服务状态（点击 ping 后端，显示 在线/离线）；清除演示数据（保留代码，二次确认）；关于果识（版本）。
- 分享：`onShareAppMessage` 配置。

### 8.12 数据来源 pages/sources
- 模型：数据集 4195 张/31117 个标注/3 类；两阶段算法（检测 + 裁剪分类）；指标（mAP50≈0.75、mAP50-95≈0.62，来自 results/ts640m_prod.json；单阶段检测器 mAP50 0.71）；延迟（如实写 CPU 实测，由后端提供；未提供则写「本地 CPU 约 1~3 秒/张」并注明实测口径）。
- 天气：当前为确定性示例数据，预留和风天气/心知天气接口，说明替换方法（config/index.js 的 API + services/weather.js）。
- 价格：示例数据，预留农业农村部信息中心/惠农网，说明口径（元/斤、批发价）。
- 建议算法：规则阈值说明、非专业农技指导免责声明。
- 隐私：照片默认端侧/本地推理，不上传；识别记录存本机；清除方式。
- 版本信息。

### 8.13 分享海报 pages/poster
- 选择记录（默认最新）或传入 recordId/detectionId；canvas 预览（750x1200 px，按屏宽等比）；「保存到相册」（`wx.canvasToTempFilePath` + `wx.saveImageToPhotosAlbum`，拒绝授权时引导 openSetting）；「分享给好友」按钮 `open-type="share"`。
- 海报内容：品牌「果识」、日期/地块、照片（带色块）、三档数量与占比、建议结论（如「3 天内采摘」）、天气/价格一句、底部「微信搜索 果识 · 示例数据仅供参考」+ logo。

## 9. 文件归属（严禁越界写）

| 目录/文件 | 负责人 |
|---|---|
| `miniprogram/app.js`、`app.json`、`app.wxss`、`sitemap.json`、`config/**`、`utils/**`、`data/**`、`custom-tab-bar/**`、`components/{line-chart,ring-chart,empty-state,section-head,grade-bar}/**`、`services/api.js`、`services/decision.js`、`services/weather.js`、`services/market.js` | lead |
| `pages/home/**`、`pages/market/**` | mp-home-market |
| `pages/detect/**`、`pages/result/**`、`services/detect.js`、`services/inference.js`、`components/detect-overlay/**` | mp-detect |
| `pages/records/**`、`pages/record-detail/**`、`pages/orchard/**`、`pages/plot-edit/**`、`pages/plot-detail/**`、`services/records.js`、`services/plots.js` | mp-records-orchard |
| `pages/agent/**`、`pages/mine/**`、`pages/sources/**`、`pages/poster/**`、`services/agent.js`、`services/subscription.js`、`services/poster.js` | mp-agent-tools |
| `server/**`、`docs/assets/**` | backend-vision |
| `docs/**`（除 assets）、`README.md`、`tools/**`、`.venv/**` 以外工具目录 | lead |

> 组件依赖：`detect-overlay`、`line-chart`、`ring-chart`、`empty-state`、`section-head`、`grade-bar` 由 lead 先建好基础版并公布用法；其他成员只读复用，不可改。若必须改，先发消息。

## 10. 验收标准（每人均适用）

1. 页面在微信开发者工具模拟器中可打开、无 JS 报错、无 WXML 编译错误；数据来自 seed 演示数据时页面完整（无空白区块）。
2. 不依赖后端也能完成：首页/行情/记录/果园/智能体/我的/数据来源 的浏览与本地写操作。
3. 识别链路：后端在线时真实推理显示「云端识别」；后端离线时示例照片走「演示数据」；摄像头照片离线给出明确错误提示与重试。
4. 所有按钮有反馈（toast/跳转/弹层），无死按钮；空状态/错误态/加载态齐全。
5. 代码无 `console.log` 泛滥（保留少量必要日志）；无未使用的 require。
6. 完成后自测：用 node 语法检查（`node --check` 在页面 js 上可能因 CommonJS 可用）、WXML 标签自查、在开发者工具中逐页点开。

## 11. 关键产品规则（decision.js 实现口径）

- 成熟度：`ratios.mature` ≥0.60「适熟比例已达开摘线」；0.40~0.60「建议试采并及时复检」；<0.40「暂缓采摘，等待上色增糖」。
- 建议采摘天数：目标适熟 0.75；每日提升速率 `rate = 0.9 + max(0, avgTemp - 12) * 0.10`（百分点/天），`days = clamp(ceil((0.75 - matureRatio)*100 / rate), 1, 10)`；若出现霜冻≤2 天或强降雨≥10mm 则 days=min(days,1) 并转「抢收」。
- 天气窗口：未来 3 天有 rainProb≥60% 或 rainMm≥10 → 「雨前抢收/清沟排水」；tempMin≤0 → 「霜冻风险，优先采成熟果、幼树防冻」；windLevel≥6 → 「暂停喷药/疏果等作业」。
- 价格：7 日预测较现价 ≥+3% 且成熟度允许 → 「可等 2~3 天再卖」；≤-3% → 「当前价位可出货」；否则「随采随卖，关注周内波动」。
- 置信度：由识别果实数（total<10 降权）、引擎（demo 0.55 / cloud 0.85 / device 0.8）、天气/价格数据完整度综合，0.5~0.95。
- 智能体回答必须含「结论/依据/风险/下一步」四段，引用上下文（识别、天气、价格），不得编造未提供的市场数据；无法回答时给出可执行替代建议。

## 12. 常见坑

- 自定义 tabBar：页面必须 `syncTabBar`，否则高亮错。
- canvas 2d：必须 `wx.createSelectorQuery().select('#id').fields({node:true,size:true})` 取 node，`canvas.width = size.width * dpr`，且要 `canvas.requestAnimationFrame` 后绘制；组件内用 `this.createSelectorQuery()`。
- `wx.chooseMedia` 返回 `tempFiles[0].tempFilePath`；`wx.getImageInfo` 取宽高。
- 存储大对象（结果含 detections）注意 10MB 上限；传结果用 `wx.setStorageSync('gs:pendingResult', result)` 后 result 页 `wx.removeStorageSync` 消费一次。
- 后端地址在真机上不能用 127.0.0.1，需在 `project.private.config.json` 关闭 urlCheck（已关）并改 `config.API.baseUrl` 为局域网 IP；文档会说明。
- 不要在 onLoad 里同时 setData 大量 canvas 数据；canvas 尺寸用 px，样式用 rpx。
