# Model Deployment — YOLO11n 苹果成熟度检测（第七轮）

Generated: 2026-12-16 (Asia/Shanghai). Machine: AMD Ryzen 7 8745H, Windows 11, CPU only,
torch 2.15.0+cpu / ultralytics 8.4.237 / onnxruntime 1.32.0 / Python 3.13.9.

**Status: DONE — 新 YOLO11n 单阶段模型已部署为后端默认；旧两阶段改为可选；ONNX 已导出并验证；
真实 HTTP / 对比实测 / 回退路径均已跑通。** 源码与证据都在 `server/`；本文件是部署说明。

---

## 1. 变更摘要

| 项目 | 旧（round 1–6） | 新（round 7，默认） |
|---|---|---|
| 默认检测器 | `baseline_yolov8n_best.pt`（YOLOv8n，3,133,193 params / 8.6 GFLOPs） | **`server/models/apple_ripeness_best.pt`**（YOLO11n，2,597,537 params / 6.4 GFLOPs，来自 `apple_dataset\runs\apple_ripeness-9\weights\best.pt`） |
| 默认引擎 | `two-stage`（检测 + ResNet18 裁剪分类融合） | **`det`**（单阶段） |
| 裁剪分类器 | 必需 | **可选**：仅 `APPLE_ENABLE_TWO_STAGE=1` 时加载；默认 `classifier:null`，`engines:["det"]` |
| 类别 | `unripe/mature/overripe` | 新权重 raw `unripe/ripe/overripe` → 后端映射为 **`unripe/mature/overripe`**（索引 0/1/2 不变；响应中不出现 `ripe`） |
| ONNX | `yolov8n_apple.onnx` 12.75 MB | **`apple_ripeness.onnx`** 10,625,741 B；`/models/apple_ripeness.onnx`；旧 `/models/yolov8n_apple.onnx` 保留为**别名**（返回同一个新文件） |
| 前端 `engine=two-stage` | 两阶段 | 分类器未启用时**自动回退 `det`**（响应 `engine:"det"`、`cls_label==det_label`）；非法 engine 仍 400 |
| 回退 | — | 环境变量即可切回旧检测器 / 旧两阶段（§11），旧权重/旧 ONNX 文件都保留 |

改动代码：`inference/config.py`（权重解析优先级、`ENABLE_TWO_STAGE`、`DEFAULT_ENGINE`、`ONNX_PATH`、`LEGACY_ONNX_PATH`）、
`inference/detector.py`（`ripe→mature` 归一化与 3 类校验、`modelNames`/`classMapping` 元数据）、
`inference/pipeline.py`（分类器可选、`resolve_engine` 回退、`twoStage`/`defaultEngine` 健康信息）、
`app.py`（默认 engine、engine 校验/回退、健康 `onnx`/`models`、新/旧 ONNX 路由、启动日志）、
`scripts/export_onnx.py`（默认导出新模型、SHA256/parity 报告、`--with-classifier`）、
`scripts/deploy_eval.py`（新脚本：新旧对比 + 实测 + 可视化）、`scripts/check_api.py` / `benchmark.py`（适配新默认）、
`tests/test_api.py`（按新默认调整）+ `tests/test_model_deploy.py`（新增 9 项）。

## 2. 权重与产物（SHA256 实测）

| 文件 | 大小 | SHA256 | 说明 |
|---|---|---|---|
| `server/models/apple_ripeness_best.pt` | 5,495,891 B | `7556138817dbb693c5f1f344a8281653479a4e86cfa31d1e025c99bc5ad716a9` | **新默认检测器**；与源 `apple_dataset\runs\apple_ripeness-9\weights\best.pt` 逐字节一致（复制后校验） |
| 源 `...\weights\best.pt` | 5,495,891 B | 同上 | 只读源，未修改 |
| 源 `...\weights\last.pt` | 5,495,891 B | `ca05b2662e6b87bafc5e26687bed90223cc875de790c35103c33a3d475a6ba79` | **未使用**（与 best 不同内容，默认只用 best；如需可用 `APPLE_DETECTOR_WEIGHTS` 指向它） |
| `server/models/apple_ripeness.onnx` | 10,625,741 B | `11a8b63088d0320c14164f3a357c97fc2be854c72503d4d2de678fb3c32d4708` | 新模型 ONNX（opset 12 / imgsz 640 / 3 类） |
| `server/models/yolov8n_apple.onnx` | 12,748,135 B | `e1fbcf0542ad9f7d42e488c9afcb7d5229c5045d7e2232c1a006588baee69787` | 旧 YOLOv8n ONNX，仅作回退文件保留（旧 URL 不再返回它） |
| `server/models/crop_cls_resnet18.onnx` | 44,702,710 B | `29bda52bc463a2c5ac9ab64c1d6e5415809643ee9b36c4a7cd76a8869df46bcf` | 旧分类器 ONNX（可选，未参与默认推理） |
| 旧 `apple_maturity_detection_v1\weights\baseline_yolov8n_best.pt` | 6,504,227 B | `551d28ef101786b9fabae513f01bddba62c0737d70b15c01d64b8811d51da205` | 旧检测器（回退候选，未修改） |
| 旧 `...\weights\crop_cls_resnet18_best.pt` | 44,784,644 B | （未变） | 旧 ResNet18 分类器（仅 `APPLE_ENABLE_TWO_STAGE=1`） |
| 旧 `...\weights\csp2_gloattn_best.pt` | 19,171,667 B | （未变） | 自定义 CSP2+GloAttn（`APPLE_ENABLE_CSP2=1` 可选，非默认） |

证据：`server/models/export_report.json`（新模型：源/ONNX sha256、names、parity）、
`server/models/export_report_yolov8n_legacy.json`（旧模型归档）。
`.gitignore`：`server/.gitignore` 已加 `models/*.pt`（ONNX 由根 `.gitignore` 的 `server/models/*.onnx` 忽略）——
权重只部署在本机，不入库。

## 3. 类别映射（raw → 契约）

新 checkpoint：`names = {0: 'unripe', 1: 'ripe', 2: 'overripe'}`。
API 契约固定为 `unripe / mature / overripe`；`ripe` 与 `mature` 是同一类（索引 1），因此：

* 索引对齐：`cls` 仍是 0=unripe、1=mature、2=overripe；`yolo11n` 的 1 号类即 `ripe`→`mature`；
* 归一化在 `inference/detector.py` 的 `normalise_model_names` / `Detector.validate_names` 中完成：
  `unripe`→`unripe`、`ripe`→`mature`、`overripe`→`overripe`；别的类布局（2 类、类名不符）直接拒绝加载；
* 响应中 `label`/`det_label`/`cls_label`/`counts`/`ratios` 只出现 `unripe|mature|overripe`，**不会出现 `ripe`**；
* `/api/health.models.detector` 同时给出 `names`（契约名）、`modelNames`（原始权重名）与
  `classMapping: {"ripe": "mature"}`，便于排查。
* 旧 YOLOv8n 权重本来就叫 `mature`，同一套逻辑兼容。

## 4. 需要哪些模型

**运行后端（最小集合）**：只缺一不可的是
`server/models/apple_ripeness_best.pt`（新 YOLO11n）。旧分类器、旧检测器、csp2 **都不需要**。
`/api/health.models` 应显示：`classifier:null`、`engines:["det"]`、`defaultEngine:"det"`、`twoStage.enabled:false`。

**可选（按需）**：

| 用途 | 需要 |
|---|---|
| 旧两阶段融合 | `crop_cls_resnet18_best.pt`（只读旧 weights 目录）+ `APPLE_ENABLE_TWO_STAGE=1` |
| 回退旧单阶段/旧两阶段 | `baseline_yolov8n_best.pt`（旧 weights 目录）+ 环境变量（§11） |
| 回退模型端侧 ONNX | 旧 `yolov8n_apple.onnx`（已保留在 `server/models/`）或重新导出（§11） |
| csp2 自定义检测器 | `csp2_gloattn_best.pt` + `server/vendor/csp2` + `APPLE_ENABLE_CSP2=1`（旧域模型，非本轮范围） |

**小程序端侧**：只需下载 `GET /models/apple_ripeness.onnx`（见 §8）。后端 `.pt` 与端侧 ONNX 互不依赖。

## 5. 配置与默认行为

`server/inference/config.py`（进程环境变量优先；也可写进 `server/.env`）：

| 变量 | 默认 | 作用 |
|---|---|---|
| `APPLE_DETECTOR_WEIGHTS` | 未设置 | 显式检测器权重路径（相对路径相对 `server/`）。优先级最高；回退旧模型时指向旧 `baseline_yolov8n_best.pt` |
| `APPLE_ENABLE_TWO_STAGE` | `0` | `1` 才加载旧 ResNet18 分类器并开放 `two-stage` 引擎/融合 |
| `APPLE_ENGINE` | `det` | `/api/detect` 省略 engine 时的默认引擎：`det` 或 `two-stage`（分类器未启用时 `two-stage` 仍回退 `det`） |
| `APPLE_CLASSIFIER_WEIGHTS` | 旧 weights 目录的 `crop_cls_resnet18_best.pt` | 可选分类器路径覆盖 |
| `APPLE_ENABLE_CSP2` | `0` | 可选 csp2 引擎（旧域自定义检测器） |

检测器解析顺序：`APPLE_DETECTOR_WEIGHTS` → `server/models/apple_ripeness_best.pt` →
新 run 源目录 `...\runs\apple_ripeness-9\weights\best.pt` → 旧 `baseline_yolov8n_best.pt`。

**引擎契约**（`/api/detect` 表单 `engine`）：

| 请求 | 默认环境（分类器关闭） | `APPLE_ENABLE_TWO_STAGE=1` |
|---|---|---|
| 省略 / `det` | 单阶段 `det`（新模型） | 单阶段 `det`（新模型） |
| `two-stage` | **回退 `det`**，响应 `engine:"det"`、`cls_label==det_label` | 旧两阶段（新检测器 + 旧分类器 + 融合），响应 `engine:"two-stage"` |
| `csp2` | 未启用 → 400 | `APPLE_ENABLE_CSP2=1` 且加载成功才可用（仅检测器） |
| 其他字符串 | HTTP 400 `{"ok":false,"error":"engine 'x' not available; supported: [...]"}` | 同左 |

`/api/health.models` 关键字段（新默认实测）：`detector.names=["unripe","mature","overripe"]`、
`detector.modelNames=["unripe","ripe","overripe"]`、`detector.classMapping={"ripe":"mature"}`、
`classifier:null`、`twoStage:{enabled:false,requested:false,reason:"disabled (APPLE_ENABLE_TWO_STAGE=0; single-stage detector only)"}`、
`defaultEngine:"det"`、`engines:["det"]`、`csp2.available:false`。

**ONNX 路由**：
* `GET /models/apple_ripeness.onnx` → 新 `apple_ripeness.onnx`（10,625,741 B，`application/octet-stream`）；
* `GET /models/yolov8n_apple.onnx` → **旧路径别名，返回同一份新 ONNX 字节**（不再返回旧模型；旧文件仍在磁盘作回退）；
* `/api/health.onnx`：`available/path/size_bytes/endpoint:"/models/apple_ripeness.onnx"/legacyEndpoint/legacyAlias:true/legacyFile/legacyFileAvailable`。

## 6. 如何替换/更新权重

1. 把新权重放到 `server/models/apple_ripeness_best.pt`（或设 `APPLE_DETECTOR_WEIGHTS` 指到任意位置）；
2. 校验哈希：`Get-FileHash server\models\apple_ripeness_best.pt -Algorithm SHA256` 与 §2 对照；
3. 若还要更新端侧模型：执行 §7 导出 `apple_ripeness.onnx`；
4. 重启后端（`server\start.cmd` 或 Lead 的统一重启；**不要**直接改运行中的 8787）；
5. 检查：
   * `curl http://127.0.0.1:8787/api/health` → `models.detector.weights` 指向新文件、`modelNames`/`classMapping`/`engines` 正确、`onnx.size_bytes=10625741`；
   * `server\tests\run_tests.cmd` → **132 tests: 129 passed, 3 skipped**；
   * `.venv\Scripts\python.exe server\scripts\deploy_eval.py` → 重新生成 `docs/assets/apple_ripeness_demo_*.jpg` 与 `server/.tmp/model_deploy_report.json`；
   * 可选：`.venv\Scripts\python.exe server\scripts\check_api.py --base-url http://127.0.0.1:8787 --out server\.tmp\check-api`（默认输出到 `docs/assets/apple_ripeness_*`，建议 `--out` 到临时目录避免覆盖证据）。
6. 权重是运行时部署物，**不要提交**（`server/.gitignore` 已忽略 `models/*.pt`；ONNX 由根 `.gitignore` 忽略）。

> 源权重目录 `apple_dataset\runs\apple_ripeness-9\weights\` 与 `apple_maturity_detection_v1\weights\`
> 始终保持只读；导出时只复制到 `server/models/` 并在完成后删除临时副本。

## 7. ONNX 导出与验证

```powershell
# 新模型（默认）→ server/models/apple_ripeness.onnx；opset 12, imgsz 640, 3 类
.venv\Scripts\python.exe server\scripts\export_onnx.py
```

实测（2026-12-16）：

* 模型：YOLO11n（fused 101 layers, 2,597,537 params, 6.4 GFLOPs）；
* 导出：**1.29 s**，`server/models/apple_ripeness.onnx` **10,625,741 B**，SHA256 `11a8b63088d0320c14164f3a357c97fc2be854c72503d4d2de678fb3c32d4708`；
* 输入 `(1,3,640,640)`，输出 `(1,7,8400)`（4 box + 3 class，按 ultralytics 导出布局）；
* onnxruntime CPU 与 torch 原始输出对比（报告 `server/models/export_report.json`）：
  * 真实图（旧 val 首图）：torch/onnx 形状均为 `[1,7,8400]`，**max abs diff = 6.714e-04**；
  * 合成图（640×640 纯色）：**max abs diff = 1.526e-03**；
* `--weights <旧 pt> --out server\models\yolov8n_apple.onnx --report server\models\export_report_yolov8n_legacy.json` 可重新导出旧模型（旧报告已归档，parity 1.862e-03 / 6.104e-04）；
* `--with-classifier` 才会导出分类器（`dynamo=False`，torch 2.15 默认 dynamo exporter 需要 onnxscript）；本轮默认不需要。

## 8. 部署到小程序

### 8.1 端侧（ONNX，建议继续用于无网/快速识别）

* **URL**：`{API.baseUrl}/models/apple_ripeness.onnx`（旧 `/models/yolov8n_apple.onnx` 仍可用并返回同一新模型；mp-detect 已按新 URL 对齐）。
* **文件**：10,625,741 B；SHA256 `11a8b630…4708`；opset 12；输入 `1×3×640×640` float32 RGB（`/255`，letterbox 补 114 灰边，与旧模型完全相同的预处理/后处理约定）；输出 `1×7×8400`，通道 0–3 = cx,cy,w,h（640 输入尺度），通道 4–6 = unripe/mature/overripe 分数（sigmoid 后）；YOLO11n 检测头无 objectness 通道。
* 类别顺序与旧模型一致：`0 unripe, 1 mature, 2 overripe`（权重内 `ripe` 已在本机映射为 `mature`，端侧按位置读通道即可）。
* 端侧逻辑（letterbox → 推理 → NMS conf 0.25 / iou 0.7 / max_det 100 → 归一化坐标）无需因新模型改动；**本轮未在真机上做端侧推理验证**，只验证了 ONNX 与 torch 的 CPU 数值一致性（§7）——端侧解析需 mp-detect 在真机联调确认。
* 旧 ONNX 文件 `yolov8n_apple.onnx` 仍在 `server/models/`，但已不由端点提供；端侧若需回退需自行换回旧文件/旧下载地址（见 §11）。

### 8.2 后端（.pt，/api/detect）

* 权重：`server/models/apple_ripeness_best.pt`；默认 `engine=det`；**前端可继续传 `engine=two-stage`，后端自动按 `det` 执行并返回 `engine:"det"`**（无需立刻改前端；mp-detect 已改为 `engine=det`）。
* 响应契约不变：`ok, engine, device, elapsed_ms, image, counts, total, ratios, detections[]`；`label/det_label/cls_label` 仅取 `unripe|mature|overripe`，`cls` 0/1/2。
* 前端需要改的：只有 ONNX 下载 URL（改为 `/models/apple_ripeness.onnx`；旧别名仍兼容）与展示上的 `engine` 字段（默认会看到 `det`）。其余字段/调用方式不变。

## 9. 真实验测

### 9.1 新旧模型同图对比（`server/scripts/deploy_eval.py`，6 张图）

GT 计数来自标签文件（旧 val labels / 新 val labels：`apple_dataset\yolo_out\labels\val_resize`）；
新模型与新数据集标签类别索引一致（0 unripe, 1 ripe≡mature, 2 overripe）。`elapsed_ms` = 服务端推理耗时（CPU，进程内）。

| 图组 | 图片 | 尺寸 | 新 YOLO11n det（counts, ms） | 旧 YOLOv8n det（counts, ms） | 旧两阶段（counts, ms） | GT |
|---|---|---|---|---|---|---|
| new_val | 1130.jpg | 369×277 | **3** {u1,m2,o0} 42ms | 4 {u3,m1,o0} 50ms | 4 {u2,m2,o0} 87ms | 3 {u1,m2,o0} |
| new_val | 22000.jpg | 369×277 | **5** {u0,m5,o0} 40ms | 5 {u0,m5,o0} 39ms | 5 {u0,m5,o0} 87ms | 5 {u0,m5,o0} |
| new_val | 2340_noise.jpg | 369×277 | **4** {u4,m0,o0} 44ms | **0** 41ms | **0** 40ms | 4 {u4,m0,o0} |
| old_val | 9813a456….jpg | 1920×1080 | **0** 69ms | 34 {u5,m26,o3} 51ms | 34 {u5,m24,o5} 317ms | 26 {u2,m21,o3} |
| old_val | 828e3baa….jpg | 1920×1080 | **4** {u1,m3,o0} 39ms | 20 {u12,m8,o0} 40ms | 20 {u12,m7,o1} 211ms | 26 {u11,m13,o2} |
| old_val | 7050d2db….jpg | 1920×1080 | **0** 43ms | 39 {u6,m30,o3} 45ms | 39 {u7,m27,o5} 380ms | 23 {u1,m19,o3} |

（u=unripe, m=mature, o=overripe；数据源 `server/.tmp/model_deploy_report.json`，逐图完整字段含每图 counts 与 GT。）

聚合：新 val 3 图：新 det **均值 42.0 ms** / 旧 det 43.3 ms / 旧两阶段 71.3 ms；总检出 12（GT 12）对旧两阶段 9。
旧 val 3 图：新 det 均值 50.3 ms / 旧 det 45.3 ms / 旧两阶段 **302.7 ms**；总检出 4 对旧两阶段 93（GT 75）。
全 6 图：新 det **46.2 ms**、旧 det 44.3 ms、旧两阶段 187.0 ms。

**解读**：新模型在自己的数据集（近景、369×277、每图 1–5 果）上 3/3 图计数与 GT 完全一致（含一张噪声图 4/4，旧模型 0/4）；
在旧 1920×1080 果园大图上严重漏检（0/4/0 vs 旧模型 34/20/39，GT 26/26/23）——**这是模型域差异，不是服务 bug**。
旧两阶段速度优势不再：新单阶段在旧大图上 39–69 ms，旧两阶段 211–380 ms（分类器按框逐个跑）。

### 9.2 新模型基准（`scripts/benchmark.py --num 10`，新 val 10 图，engine=det）

* 10 张 369×277–404×303 图：**mean 31.7 ms / median 28.0 ms / p95 44.3 ms / range 24–47 ms**；
* pipeline 加载 + 预热 **433.5 ms**（warmup 127.7 ms）；10 张里 2 张在 conf 0.25 下 0 检出。
* 数据：`server/.tmp/benchmark_new_model.json`（运行时证据；`docs/assets/benchmark.json` 为旧模型 round-1 数据）。

### 9.3 HTTP 实测（临时端口 8790 + 临时 data；完整记录 `.tmp/model-deploy-e2e/http_evidence.txt`）

* `GET /api/health`：`ok=true`；`models.detector.weights=…\apple_ripeness_best.pt`、`modelNames=["unripe","ripe","overripe"]`、`classMapping={"ripe":"mature"}`；`engines=["det"]`、`defaultEngine="det"`、`twoStage.enabled=false`、`classifier=null`；`onnx.endpoint="/models/apple_ripeness.onnx"`、`size_bytes=10625741`、legacy 信息完整。
* `POST /api/detect`（新 val `1130.jpg`，**不带 engine**）：`engine:"det"`、`elapsed_ms:71`（HTTP 首请求）、`total:3`、`counts:{unripe:1,mature:2,overripe:0}`、`image:369×277`；首检测 `mature 0.9813`，`cls_label==det_label` 全部成立，labels 只有 `mature/unripe`。GT=3（u1,m2）✅
* `POST /api/detect` 同图 `engine=two-stage`：**回退** `engine:"det"`、`elapsed_ms:36`、`total:3`、counts 相同、`cls_label==det_label` all true。
* `POST /api/detect` `engine=nope`：HTTP 400 `{"ok":false,"status":400,"error":"engine 'nope' not available; supported: ['det']"}`。
* 旧 val 果园图 `9813a456….jpg`（1920×1080）：新模型 `total:0`（62 ms）——域差异示例。
* `GET /models/apple_ripeness.onnx` → 200，**10,625,741 B**，sha256 `11a8b630…`；`GET /models/yolov8n_apple.onnx`（旧别名）→ 200，同字节（same bytes=True）。
* `check_api.py --out server\.tmp\check-api-new` → **ALL CHECKS PASSED**：3450.jpg 4 果 {u2,m2}、1130.jpg 3 果 {u1,m2}、22000.jpg 5 果 {m5}，41–42 ms/图；ONNX 新路由与旧别名均 200 且字节一致。

### 9.4 回退路径实测（临时端口 8791；`APPLE_DETECTOR_WEIGHTS=旧 baseline` + `APPLE_ENABLE_TWO_STAGE=1` + `APPLE_ENGINE=two-stage`）

* health：`weights=baseline_yolov8n_best.pt`、`names=["unripe","mature","overripe"]`、`engines=["det","two-stage"]`、`defaultEngine="two-stage"`、`classifier.arch="resnet18"`、`twoStage.enabled=true`。
* 默认 `POST /api/detect`（旧 val 果园图 `9813a456….jpg`）：`engine:"two-stage"`、`elapsed_ms:244`、`total:34`、`counts:{unripe:5,mature:24,overripe:5}`（与旧轮 demo 记录一致），存在 `cls_label != det_label` 的框（融合生效）。
* 同图 `engine=det`：`engine:"det"`、`elapsed_ms:29`、`total:34`、`counts:{unripe:5,mature:26,overripe:3}`。
* 结论：旧模型 + 旧两阶段可通过环境变量完整恢复，不改代码。

### 9.5 可视化（新模型，真实推理，框由归一化坐标绘制；2× 放大便于阅读）

| 文件 | 图片 | total | counts | 耗时 |
|---|---|---|---|---|
| `docs/assets/apple_ripeness_demo_1.jpg` | 1130.jpg | 3 | unripe 1 / mature 2 / overripe 0 | 45 ms |
| `docs/assets/apple_ripeness_demo_2.jpg` | 22000.jpg | 5 | unripe 0 / mature 5 / overripe 0 | 43 ms |
| `docs/assets/apple_ripeness_demo_3.jpg` | 2340_noise.jpg | 4 | unripe 4 / mature 0 / overripe 0 | 39 ms |

（耗时是绘制时的再次推理；与 §9.1 同图相差几 ms 属正常波动。）
旧模型 demo `inference_demo_1..3.jpg` 保留为历史证据，未被覆盖。

### 9.6 前端端侧独立对齐（mp-detect 报告，2026-12-16；非后端复跑，供交叉验证）

前端 mp-detect 已按新约定对齐，并用本文件 §7 导出的 `apple_ripeness.onnx` 做了独立 CPU 对齐（其自述）：

* **URL / engine**：端侧下载 URL 改为 `/models/apple_ripeness.onnx`（缓存文件名跟随 URL，旧 yolov8n 缓存不再命中 →
  自动重新下载）；`cloudEngine=det`，上传表单发 `engine=det`，响应 `engine:"det"` 归一化为「云端识别」，
  并兼容 `two-stage`；类别按 ONNX 通道 `0 unripe / 1 mature / 2 overripe` 映射，输出不出现 `ripe`。
* **端侧解码对齐**：onnxruntime + 前端 letterbox 640 / 114 灰边 + `inference.decodeYoloOutput`（conf 0.25 / iou 0.7 / max 100）：
  `1130.jpg` → 3（unripe 1 / mature 2）、`22000.jpg` → 5（mature 5）、`2340_noise.jpg` → 4（unripe 4），
  **与本文件 §9.5 / §9.1 的计数完全一致**；与 `val.json` GT 贪心匹配 **12/12**、类别一致 **12/12**、IoU **0.85–0.99**。
* **完整链路**：把上述真实端侧输出灌入 `detect.run` 端侧 mock 链路：`engine=device`、`total=3`、counts 正确、
  无云端上传、fallback 为空。
* **仍未验证**：真机 `wx.createInferenceSession` / `OffscreenCanvas` 路径（沙箱无真机/工具端已禁用端侧）——
  与 §8.1 / §10.4 的说明一致，需真机联调。
* **演示图**：mp-detect 已把识别演示图改为数据驱动（`config.INFER.demoSampleKeys`；留空时若有 `closeup_*` 近景示例则优先，
  否则展示全部），但 `data/demo-detections.js`、`images/samples`、`tools/gen_assets.py` 不在其写入范围，由 Lead 定夺。
  近景 4 张建议：`1130 / 22000 / 2340_noise / 3450`（3450 GT = unripe 2 + mature 1；新 val 无 overripe GT）。
* **Lead 重启 8787 后的 live 联调（mp-detect 报告，只读检查、无代码改动）**：
  * `/api/health`：`engines=["det"]`、`defaultEngine="det"`、`classifier=null`、`twoStage.enabled=false`、
    `weights=apple_ripeness_best.pt`、`onnx.endpoint="/models/apple_ripeness.onnx"`（10,625,741 B）；
  * `POST /api/detect`：`1130.jpg` + `engine=det` → `total=3 {u1,m2,o0}`、51 ms；`22000.jpg` → `total=5 {m5}`、56 ms；
    `engine=two-stage` → HTTP 200 且回退 `engine:"det"`、`cls_label==det_label`；
  * 真实响应经前端 `normalizeCloudResponse` 归一化正确（无 `ripe`、坐标 left/top 不越界）。
  * 后端随后只读复核 `/api/health`（8787，uptime ≈ 225 s）：`ok=true`、`engines=["det"]`、`defaultEngine="det"`、
    `classifier=null`、`twoStage.enabled=false`、`detector.weights=…\apple_ripeness_best.pt`、
    `modelNames=["unripe","ripe","overripe"]`、`classMapping={"ripe":"mature"}`、
    `onnx.endpoint="/models/apple_ripeness.onnx"`、`size_bytes=10625741`、`legacyAlias=true` —— 与上述一致。
  * 结论：云端（.pt）链路已在生产端口 8787 上完成端到端联调；仍待真机端侧（ONNX + wx.createInferenceSession）。

## 10. 已知限制（如实）

1. **域差异（最重要）**：新 YOLO11n 在 `apple_dataset`（369×277 近景、每图 1–5 果）训练；旧 1920×1080 果园场景
   （每图 20–40 果）漏检严重。抽查 30 张旧 val 图仅 13 张有 ≥1 个检测；3 张抽样对比见 §9.1。**前端/验收测试请使用新数据集风格图片**；
   旧场景请用回退路径或重新训练。
2. **只有 3 类、单阶段**：没有裁剪分类二次纠正；`overripe` 样本少，抽样中几乎全是 unripe/mature；没有做正式 mAP/验证集指标
   （后端只负责部署与服务；训练 run 自己保存指标；旧两阶段精度结论不能直接套到新模型）。
3. **抽样规模小**：本次实测 6 张对比图 + 10 张基准图 + 3 张 HTTP 图；不是全量评估。新 val 126 张中部分为噪声/亮度增强图，
   基准中 2/10 图为 0 检出。
4. **端侧 ONNX 未在真机验证**：只做了 onnxruntime CPU 与 torch 的数值对齐（§7）；10.6 MB 下载体积与 640 输入沿用旧流程。
5. **旧两阶段/csp2 仍是旧域模型**：仅作回退/兼容，不代表新数据上的效果；`engine=csp2` 在当前引擎契约下为检测器单阶段（无融合）。
6. **旧的 `yolov8n_apple.onnx` 端点别名**：`/models/yolov8n_apple.onnx` 现在返回新模型；要端侧回退旧模型需按 §11 重新导出/换文件。
7. **`last.pt` 未使用**（默认 best.pt）；需要时可显式 `APPLE_DETECTOR_WEIGHTS` 指定。
8. 无内置限流/HTTPS，仍为局域网本地服务（见 README §9/§12）。

## 11. 回退旧模型的方法

旧权重与旧 ONNX 均保留，不改代码即可回退：

**A. 回退到旧两阶段（最接近 round 6 的旧行为）** — `server/.env` 或进程环境：
```ini
APPLE_DETECTOR_WEIGHTS=C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\weights\baseline_yolov8n_best.pt
APPLE_ENABLE_TWO_STAGE=1
APPLE_ENGINE=two-stage
```
重启后 `/api/health` 应为 `weights=baseline_yolov8n_best.pt`、`engines=["det","two-stage"]`、`defaultEngine="two-stage"`、`classifier.arch="resnet18"`；
实测默认 detect = `engine:"two-stage"`、`9813a456….jpg` 34 果 {u5,m24,o5}、244 ms（§9.4）。

**B. 只回退检测器为旧 YOLOv8n、仍单阶段**：只设 `APPLE_DETECTOR_WEIGHTS=<旧 baseline>`（`APPLE_ENABLE_TWO_STAGE=0`、`APPLE_ENGINE=det`）。
前端无需改（仍是 `engine=det`，旧 URL 别名也仍返回 200）。

**C. 连端侧 ONNX 一起回退**：
```powershell
.venv\Scripts\python.exe server\scripts\export_onnx.py `
  --weights C:\Users\LENOVO\Desktop\apple_maturity_detection_v1\weights\baseline_yolov8n_best.pt `
  --out server\models\apple_ripeness.onnx --report server\models\export_report_yolov8n_legacy.json
```
之后 `/models/apple_ripeness.onnx` 与旧别名都返回旧模型 ONNX（输出仍是 `[1,7,8400]`、3 类、同一预处理）。
旧的 `yolov8n_apple.onnx` 文件（12,748,135 B，sha `e1fbcf05…`）仍在 `server/models/` 可手工替换；
回退前建议备份当前新 ONNX（sha `11a8b630…`）。要恢复新模型：删掉 `APPLE_DETECTOR_WEIGHTS` / 设 `APPLE_ENABLE_TWO_STAGE=0` /
`APPLE_ENGINE=det`，重新跑 `export_onnx.py` 生成 `apple_ripeness.onnx`。

## 12. 测试与验证

`cmd /c server\tests\run_tests.cmd` → **132 tests: 129 passed, 3 skipped in 45.45s**
（3 skip = Low-IL 沙箱的 real-SAPI voice，未变）。本轮：
* `test_api.py`（11→13）：按新默认 `det` 断言；新增 legacy `engine=two-stage` → `det` 回退、缺省 engine=DEFAULT_ENGINE；
  `test_health` 断言新权重/`modelNames`/`classMapping`/`defaultEngine`/`classifier:null`（默认）/`twoStage`/ONNX 端点；ONNX 新路由 + 旧别名同字节；
* `test_model_deploy.py`（新增 9 项）：配置默认值、`ripe→mature` 归一化、Detector 名称校验/拒绝错误布局、默认单阶段（`engines==["det"]`、
  `resolve_engine("two-stage")=="det"`、响应 `engine=="det"`、无 `ripe`）、`enable_two_stage=True` 走旧分类器（同一检测框、`engine=="two-stage"`）、
  分类器缺失时回退、ONNX 存在/形状/有限值/confident box/报告 sha、ONNX 与 torch parity <5e-3；
* 原 121 项全部保留（旧两阶段逻辑通过 `Pipeline(enable_two_stage=True)` 路径覆盖）。

## 13. 文件与证据索引

* 代码：`server/inference/{config,detector,pipeline}.py`、`server/app.py`、`server/scripts/{export_onnx,deploy_eval,check_api,benchmark}.py`、
  `server/tests/{test_api,test_model_deploy}.py`、`server/.env.example`、`server/.gitignore`、`server/README.md`（§1/§3/§4/§5/§6/§7/§8/§9/§12.6/§12.8）。
* 模型：`server/models/apple_ripeness_best.pt`、`apple_ripeness.onnx`、`yolov8n_apple.onnx`（旧，回退）、`crop_cls_resnet18.onnx`、
  `export_report.json`（新）、`export_report_yolov8n_legacy.json`（旧）。
* 可视化：`docs/assets/apple_ripeness_demo_1..3.jpg`（旧 `inference_demo_1..3.jpg` 保留）。
* 文档：本文件；`docs/assets/BACKEND_STATUS.md`（当前状态/限制/回退）；`server/README.md`。
* 运行时证据（gitignored，可重跑生成）：`server/.tmp/model_deploy_report.json`（逐图与聚合数据）、
  `.tmp/model-deploy-e2e/http_evidence.txt`（curl 记录）、`server/.tmp/benchmark_new_model.json`、`.tmp/check-api-new/`。
* 未触碰：`miniprogram/**`、`docs/` 其他文件、源权重目录；8787 未重启（Lead 统一重启）。
