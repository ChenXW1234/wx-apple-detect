# 测试脚本索引

所有脚本均可直接用 Node（v24+）或 Python 运行，无需微信开发者工具。

| 脚本 | 命令 | 覆盖内容 | 最近结果 |
|---|---|---|---|
| 核心逻辑 | `node tools/tests/core.test.js` | 决策引擎、天气/行情生成、种子数据、格式化、智能体四段结构 | 20/20 |
| 天气服务 | `node tests/home-page/weather-service.test.js` | 后端映射/失败降级/缓存/旧签名兼容 + 页面瘦身约束 | 9 组 |
| 首页 viewModel | `node tests/home-page/viewmodel.test.js` | 首页/行情 viewModel（统一位置、空用户、无行情首页、行情纯价格、防 NaN） | 13 组 |
| 首页页面 | `node tests/home-page/pages.smoke.js` | 首页/行情页 onLoad/onShow/切换/下拉刷新/瘦身约束 | 10 项 |
| 新用户与自定义地块 | `node tests/home-page/new-user-custom-plot.test.js` | 空用户首页、就近参考产区、我的地块行情、真实坐标优先 | 15 组 |
| 附近收购点服务 | `node tests/geo-page/geo-services.test.js` | 距离计算、真实 POI 无假兜底、城市搜索、当前地块、任意位置工具 | 29/29 |
| 附近收购点/地块页面 | `node tests/geo-page/geo-pages.test.js` | nearby/plot-edit/plot-detail/orchard 运行时（统一位置/无假点/布局） | 21/21 |
| 任意位置与当前定位 | `node tests/geo-page/location-anywhere.test.js` | 权限声明、任意位置、定位拒绝与 openSetting、地址兜底、设为地块位置、仅地址地块 | 26/26 |
| 记录/地块服务 | `node miniprogram/services/__tests__/storage-services.test.js` | CRUD、排序、聚合、估产、洞察、删除保留记录、地块坐标/当前地块 | 24/24 |
| 示例保留与空用户 | `node tests/seed/seed-app.test.js` | ensureApp 空用户、旧示例迁移只删示例、DEMO_IDS、buildDemo 只读、reset 语义 | 19/19 |
| 记录页示例只读 | `node tests/mp-records-orchard/records-demo.test.js` | 记录页示例区、示例详情只读、用户记录为空仍可看示例 | 13/13 |
| 账号与同步服务 | `node tests/account/account.test.js` | restore/登录、401 重登、离线降级、资料/头像、快照防抖、示例过滤、退出 | 33/33 |
| 账号凭据/游客 | `node tests/account/account-credentials.test.js` | restore、密码登录/注册/绑定、游客、退出、apiBaseOverride 保留 | 18/18 |
| 统一地点 | `node tests/location/location.test.js` | 单一地点源、无位置不伪造、定位提示/拒绝、逆地理失败地图确认、不覆盖果园 | 27/27 |
| 位置设置页 | `node tests/location/location-page.test.js` | 位置页 GPS/地图选点/预设产区、返回与刷新 | 9/9 |
| 真实后端账号联调 | `node tests/account/live-backend.check.js` | 真实后端（未启动自动 SKIP）：bootstrap/profile/avatar/快照/401/离线/退出 | 8/8（后端在线时） |
| 智能体扩展 | `node tests/agent-decision.test.js` | 新意图/今日提示/巡检简报/知识库/渠道推荐 | 11/11 |
| 语音服务 | `node tests/voice/voice-service.test.js` | 开关/播报（onEnded 结束/超时 60s/静音开关）/录音转写/文本模板 | 25/25 |
| 语音页面 | `node tests/voice/pages-voice.test.js` | 结果页自动播报/播报中到 onEnded/失败提示/我的语音开关 | 11/11 |
| 字号调节 | `node tests/font-scale/font-scale.test.js` | 字号服务/全项目注入/运行时 | 21/21 |
| 识别链路 | `node miniprogram/services/__tests__/detect.test.js` | demo/云端归一化（engine=det）、YOLO11n ripe→mature 映射、端侧模型缓存/下载、端侧优先→云端降级、离线报错、结果字段 | 25/25 |
| 记录/果园页面 | `node miniprogram/services/__tests__/pages-smoke.test.js` | 5 个页面 onLoad/onShow/交互/跳转（stub wx/Page） | 19/19 |
| 智能体/工具服务 | `node tests/mp-agent-tools/test-agent-tools.js` | agent / subscription / poster（含海报兜底与四段回答） | 63/63 |
| 智能体/工具页面 | `node tests/mp-agent-tools/test-pages-runtime.js` | agent / mine / sources / poster（含我的位置、服务器诊断/地址设置、登录流程） | 50/50 |
| 登录/注册页 | `node tests/mp-agent-tools/test-login-runtime.js` | 登录/注册/微信/游客/绑定/服务器诊断/地址设置 | 15/15 |
| 小程序静态验收 | `node tools/check-mp.js` | 页面四件套、JSON、JS 语法、require、WXML 闭合、组件注册、事件函数、图片资源、包体 | 全部通过（16 页 / 主包 1.23MB） |
| 密钥泄漏检查 | `node tools/check-secrets.js` | Key 只能在 server/.env，不得进入小程序/文档/工具 | 通过 |
| 后端接口与真实推理 | `cd server; .\tests\run_tests.cmd` | FastAPI 契约、新 YOLO11n 模型/ONNX、天气/Geo/POI、语音、账号/个人库/快照/头像/密码登录（mock 上游；真实 SAPI 可跳过） | 129 passed / 3 skipped |
| 页面截图 | `node tools/automator/screenshot.js --ws ws://127.0.0.1:9431` | 微信开发者工具逐页截图（演示账号 + 新用户空态，见 docs/VERIFICATION.md） | 见 VERIFICATION |

> `miniprogram/services/__tests__/` 与 `tests/` 下的脚本只在开发时运行，不参与小程序运行时打包逻辑（`__tests__` 目录被开发者工具忽略）。

## 环境要求

- Node.js ≥ 18（建议 24）；
- Python 环境只需运行后端测试时使用（`.venv` 由 `server/scripts/setup_env.ps1` 创建）；
- 截图脚本需要已安装并登录微信开发者工具，先执行：
  `cli.bat auto --project <repo> --auto-port 9431 --trust-project`；
- 账号真实后端联调需先启动后端；`live-backend.check.js` 会在后端不可用时自动 SKIP。
