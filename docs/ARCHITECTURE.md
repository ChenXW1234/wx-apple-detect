# 果识 · 架构设计

## 1. 总体架构

```
┌──────────────────────────── 微信小程序（原生，无 npm 依赖） ────────────────────────────┐
│ 页面层 pages/*        14 个页面：首页/行情/识别/结果/记录/详情/果园/地块/Appily/我的/来源/海报/附近收购点/地块编辑 │
│ 组件层 components/*   环形图/折线图/分级条/空态/区块头/检测框叠加                          │
│ 服务层 services/*     识别编排、决策引擎、天气/行情、记录/地块、智能体、订阅、海报          │
│ 数据层 data/*         确定性示例天气/行情、演示检测结果、种子数据                          │
│ 基础层 utils/*        storage / format / ui / chart / tabbar / id                         │
└──────────────────────────────┬────────────────────────────────────────────────────────────┘
                               │ 仅识别请求：wx.uploadFile → HTTP multipart
┌──────────────────────────────▼────────────────────────────────────────────────────────────┐
│ 推理服务 server/（FastAPI + PyTorch，默认 0.0.0.0:8787）                                    │
│   Detector（YOLOv8n, 3 类）→ CropClassifier（ResNet18）→ Fusion → DetectResponse            │
│   /api/health · /api/detect · /models/yolov8n_apple.onnx（端侧模型下载）                     │
└────────────────────────────────────────────────────────────────────────────────────────────┘
```

设计原则：

1. **离线优先**：除「真实模型识别」外的全部功能可在无后端时使用；示例照片提供内置演示检测结果，保证演示/评审随时可跑。
2. **单一网络出口**：所有 HTTP 请求集中在 `services/api.js`，baseURL 只在 `config/index.js` 配置。
3. **纯函数决策**：`services/decision.js` 不依赖 wx、不依赖网络，输入「识别统计 + 天气 + 行情」，输出结构化建议；因此可 Node 单测、可被首页/结果页/智能体复用。
4. **契约先行**：页面与服务的字段约定集中在 `docs/DESIGN_SPEC.md`，任何字段变更先改契约。

## 2. 识别链路

### 2.1 引擎降级链

`services/detect.js#run()` 按 `config.INFER.engine = 'auto'` 执行：

| 顺序 | 引擎 | 触发条件 | 实现 | 结果标记 |
|---|---|---|---|---|
| 1 | 端侧 `device` | `wx.createInferenceSession` 存在、模型已缓存/可下载、运行成功 | `services/inference.js`：letterbox 640 → ONNX session → 解码 → NMS → 还原原图坐标 | `engine:'device'`，`engineLabel:'端侧模型'` |
| 2 | 云端 `cloud` | `config.API.enabled` 且 `/api/health` 可用、上传成功 | `services/api.js#uploadDetect` → FastAPI `/api/detect`（真实权重，两阶段） | `engine:'cloud'`，`engineLabel:'云端识别'` |
| 3 | 演示 `demo` | 仅当来源是 4 张内置示例照片 | `data/demo-detections.js`：来自验证集真值框 + 合成置信度 | `engine:'demo'`，`engineLabel:'演示数据'` |

失败处理：相机/相册照片在 1、2 均失败时 **明确报错**（不伪造结果），错误面板提供「重试」「换示例照片体验」「检查服务地址」；示例照片在端侧/云端失败时降级演示数据并标注「演示数据」。

### 2.2 云端推理（真实权重）

```
上传 JPEG → 服务端读取宽高
  → YOLOv8n letterbox 640 推理（conf 0.25, iou 0.7, max_det 100）
  → 每个检测框按 1.8× 长边上下文裁剪（crop_square, 与论文一致）
  → ResNet18(160×160, ImageNet 归一化) 分类三档成熟度
  → 融合：分类器 softmax ≥ 0.6 且与检测器类别不同 → 采用分类器；否则采用检测器
  → 输出相对原图归一化坐标框 + label/conf/det_label/cls_label
```

### 2.3 端侧推理（预留 + 已实现解码）

`services/inference.js`：

1. 能力探测：`typeof wx.createInferenceSession === 'function'`；
2. 模型获取：先查本地缓存路径（`wx.env.USER_DATA_PATH/yolov8n_apple.onnx`），缺失则 `wx.downloadFile(config.INFER.deviceModelUrl)` 并保存；
3. 预处理：`wx.createOffscreenCanvas` 读取 `ImageData` → letterbox 到 640×640 → Float32 NCHW 归一化；
4. 推理：`session.run({ images: { data, dims:[1,3,640,640], type:'float32' } })`；
5. 后处理：YOLOv8 输出 `[1, 4+3, 8400]` → 类别分数取 max → 阈值过滤 → NMS（IoU 0.7）→ 反 letterbox 到原图 → 归一化；
6. 任何一步异常 → 抛出可识别错误，由 `detect.run` 降级，不阻塞主链路。

> 说明：微信 `wx.createInferenceSession` 在开发者工具中支持有限，通常需真机；因此演示默认走云端或演示数据，端侧模块作为部署能力预留并在文档中说明。

## 3. 决策引擎（services/decision.js）

### 3.1 输入 / 输出

- 输入：`{counts, ratios, total}`、`Weather`、`Market`、`Plot`、`engine`、`now`；
- 输出：`{code, level, title, summary, daysToPick, suitableRatio, overripeRatio, confidence, evidence[], risks[], actions[{text,deadline}], market, weatherLine}`。

### 3.2 规则表

| 场景 | 条件 | code | 结论示例 |
|---|---|---|---|
| 可开摘 | 适熟 ≥ 60% | `harvest_now` | 建议 2 天内采第一批 |
| 试采 | 40% ≤ 适熟 < 60% | `trial` | 建议 N 天后开摘，可先试采 |
| 暂缓 | 适熟 < 40% | `wait` | 暂缓采摘，N 天后再看 |
| 霜冻抢收 | 未来 3 天最低温 ≤ 0℃ 且适熟 ≥ 30% | `harvest_urgent` | 霜冻前抢收成熟果 |
| 雨前抢收 | 未来 3 天降雨概率 ≥ 60% 或雨量 ≥ 10mm 且适熟 ≥ 30% | `harvest_before_rain` | 雨前抢收适熟果 |

- 建议天数：`days = ceil((0.75 - 适熟比例) * 100 / rate)`，`rate = 0.9 + max(0, 未来 3 天日均温 - 12) * 0.1`（百分点/天），夹在 0~10 天；霜冻/降雨时压缩到 ≤1 天。
- 过熟警戒：过熟占比 ≥ 12% 时提示优先采摘、单独存放。
- 价格建议：7 日预测较现价 ≥ +3% → `hold`（可等 2~3 天）；≤ -3% 或适熟比例 ≥ 65% → `sell_now`；否则 `watch`（随采随卖）。
- 置信度：样本量（total/120）、成熟度区间、天气/行情是否可用、识别引擎（device 0.8 / cloud 0.85 / demo 0.55）加权，范围 0.5~0.95。

### 3.3 Appily 农事智能体

`buildAgentAnswer(question, context)`：

1. 关键词意图分类：`harvest / sell / weather / manage / summary`；
2. 从上下文取识别统计、未来 3 天天气窗口、行情趋势，复用 3.2 规则；
3. 输出固定四段：**结论**（一句话可执行）+ **依据**（带数字的 bullet）+ **风险**（警示）+ **下一步**（含日期的行动清单）+ 参考来源与置信度；
4. 无识别记录时仍可基于天气/行情回答，并明确提示「先识别更准」。完全确定性，不依赖外部大模型，可离线、可单测。

## 4. 数据与存储

### 4.1 本地存储键（统一 `gs:` 前缀）

| Key | 内容 | 写入方 |
|---|---|---|
| `gs:seedVersion` | 演示数据版本 | `data/seed.js` |
| `gs:plots` | 地块数组 | `services/plots.js` |
| `gs:activities` | 农事记录数组 | `services/plots.js` |
| `gs:records` | 识别记录数组（含检测框、建议快照） | `services/records.js` |
| `gs:settings` | 地区/品种/昵称/订阅设置 | `services/seed` / 页面 |
| `gs:agentHistory` | 智能体会话历史 | `services/agent.js` |
| `gs:pendingResult` | 识别结果一次性传递 | `pages/detect` → `pages/result` |

### 4.2 图片持久化

- 示例照片：包内路径 `/images/samples/*.jpg`；
- 相机/相册照片：识别完成后 `wx.getFileSystemManager().saveFile()` 保存到用户目录，记录中存持久路径；失败时退回临时路径并提示。

### 4.3 演示数据

`data/seed.js` 首次启动生成：3 个地块（红富士/嘎啦，8~12 年树龄）、4 条识别记录（对应 4 张示例照片）、8 条农事记录；记录的建议由决策引擎按当时天气/行情实时计算，因此演示数据内部一致。

## 5. 页面与数据流

```
首页 ── 地区切换 ── 天气服务 ──┐
  │                          ├─ 决策引擎 → 今日建议（采摘窗口，仅识别+天气）
  │                          └─ 今日个性化提示（识别+天气+物候）
  │── 地块概览 ── plots.summary
  │
识别页 ── detect.run(引擎链) ── result 页（pendingResult）
                              ├─ 保存 → records.save → 记录页/首页地块卡
                              ├─ 问 Appily → agent 页（上下文注入）
                              └─ 分享海报 → poster 页（canvas 750×1200）

记录页 ── records.stats/listByDate ── 记录详情
果园页 ── plots.summary/list ── 地块详情（趋势/农事）
行情页 ── 行情服务（纯行情：价格走势/预测/周统计/周边市场）
我的 ── 昵称编辑 / 订阅 / 语音播报 / 文字大小 / 海报 / 推理服务状态 / 清除数据 / 数据来源
```

## 6. 性能与包体积

- 主包约 0.97 MB（含示例图 4 张、图标与 14 页代码；无 npm 依赖）。
- 识别耗时：云端 CPU 服务实测值见 `docs/assets/BACKEND_STATUS.md`；端侧取决于机型。
- 页面首屏用本地数据同步渲染，无网络等待；图表与检测框使用 WXML/CSS 渲染（conic-gradient 环形图、柱状价格走势、绝对定位检测框），避免引入图表库，也保证开发者工具截图与真机一致。

## 7. 隐私与安全

- 照片只在识别链路中传输/处理，不写入云存储；识别记录图片保存在本机；
- 无用户账号体系、不采集个人信息；
- 后端仅监听局域网/本机，CORS 开放仅用于本地演示，生产部署需加鉴权与 HTTPS。

## 8. 可扩展点

1. **真实天气**：`services/weather.js` 内替换为和风天气 API（保留 `getForecast` 签名与 Weather 结构）；
2. **真实行情**：`services/market.js` 替换为农业农村部信息中心/惠农网接口（保留 Market 结构）；
3. **大模型智能体**：`services/agent.js#ask` 可在本地规则回答基础上追加后端 LLM 润色（上下文已结构化，可直接作为 prompt）；
4. **订阅消息**：在 `config/index.js#SUBSCRIBE.templateIds` 填入微信公众平台模板 ID 后自动走真实订阅流程；
5. **云开发迁移**：存储层 `utils/storage.js` 可替换为云数据库/云函数实现，页面无需改动。

## 9. 已知限制

- 示例数据为模拟值，不代表真实气象与行情；
- 端侧 ONNX 推理需真机与新基础库，开发者工具中通常走云端/演示；
- 单张照片的产量估算为「画面内果实估重」（果数 × 220 g），不等同于地块总产；
- `csp2_gloattn_best.pt` 需给 Ultralytics 打 patch，默认部署未启用，见后端状态说明。
