# 果识 · 苹果成熟度识别与农事决策小程序

> 一拍识熟 · 知天卖果 —— 面向苹果种植户的「识别 + 决策」微信小程序。
> 拍照识别每颗苹果并判定成熟度（未熟 / 适熟 / 过熟），结合当地天气与批发价，直接给出「什么时候摘、什么时候卖」，并把结果按地块沉淀、由农事智能体用自然语言答疑。

![果识](docs/assets/readme-hero.png)

## 1. 它解决什么问题

苹果采摘窗口短、天气和行情变化快，农户常凭经验整园采摘，容易「采早了糖度不够、采晚了落果烂果」。果识把三件事串成闭环：

1. **看得清**：手机拍照 → 目标检测定位每颗苹果 → 两阶段成熟度分级 → 给出三档数量与占比；
2. **算得准**：把适熟比例、未来 7 天降雨/霜冻/大风、当地批发价与涨跌放进同一套决策规则，输出「建议 N 天内采第一批」「雨前抢收」「价格看涨可等 2~3 天再卖」等可执行结论；
3. **管得住**：识别记录按地块沉淀，形成成熟度趋势与产量估算；农事智能体结合识别/天气/价格上下文回答「这周能不能摘」「现在卖还是再等等」「雨天前要注意什么」。

## 2. 页面截图

| 首页（天气 / 预警 / 决策） | 识别与结果（真实云端推理） | 行情（价格走势） |
|---|---|---|
| ![home](docs/assets/screenshots/01-home.png) | ![detect](docs/assets/screenshots/02-detect.png) | ![market](docs/assets/screenshots/06-market-price.png) |
| ![result](docs/assets/screenshots/04-result.png) | ![agent](docs/assets/screenshots/12-agent-answer.png) | ![records](docs/assets/screenshots/07-records.png) |
| ![nearby](docs/assets/screenshots/16-nearby.png) | ![plot](docs/assets/screenshots/10b-plot-edit.png) | ![market](docs/assets/screenshots/06-market-price.png) |
| ![mine-voice-font](docs/assets/screenshots/13b-mine-lower.png) | ![mine-large](docs/assets/screenshots/18b-mine-large-lower.png) | ![home-large](docs/assets/screenshots/17-home-large.png) |

> 截图说明（第五轮）：截图使用**演示账号**（内置示例地块/记录，写作「演示农户」）或第四轮界面；第五轮新增的**登录/注册与同步状态、新用户空态、只读示例记录、任意位置地块、当前位置找收购点**已通过账号/页面自动化测试与开发者工具实测（自动登录后新用户 `plots=0 / records=0`；演示账号资料与数据写入个人库并显示已同步），因开发者工具截图环境在本轮不稳定，未重拍全部第五轮新增界面；功能验收以 `docs/VERIFICATION.md` 第 7 节为准。

更多页面截图（果园 / 地块趋势 / 记录详情 / 我的 / 数据来源 / 海报）见
[`docs/VERIFICATION.md`](docs/VERIFICATION.md) 与 [`docs/assets/screenshots/`](docs/assets/screenshots/)。

## 账号与个人数据

- **登录/注册**：微信登录（配置 AppSecret 后用 `wx.login` code 换 openid）或开发者模式（本机稳定 clientId），首次使用自动注册；默认昵称「果农」，可在「我的 → 编辑资料」用微信头像/昵称组件修改。
- **每农户一个个人数据库**：后端为每个用户在 `server/data/users/<uid>.db` 建立独立 SQLite 库（地块、识别记录、农事、设置），中央库 `server/data/app.db` 只管身份；后续登录自动恢复档案（同一账号在不同设备也可恢复）。
- **自动同步**：本机地块/记录/农事/设置变更后防抖推送；退出登录清空本机个人数据（示例保留）；断网时离线可用、恢复后重试；「我的」显示 开发者模式·已同步 / 微信登录·已同步 / 离线·仅本机。
- **新用户不造假**：新装没有任何示例地块/记录/农事（该空即空）；**示例照片、演示识别、示例记录只读区**始终保留，记录页可查看 4 条示例记录（不计入统计、不上传个人库）。
- **果园位置不限产区**：地块位置可地图选点/当前定位/城市搜索/手填地址任意设置；18 个产区仅作「就近参考产区」（用于参考行情/兜底），天气与附近收购点用真实坐标；附近收购点页可用「我的当前位置」找市场并「设为地块位置」。

### 手机连不上后端的关键原因（防火墙）

- 实测 Windows 防火墙只有 **其它路径的 Python** 入站规则（D:\miniconda、D:\anaconda、C:\program files\python310 等），**没有本项目 `.venv\Scripts\python.exe` 或 8788 端口的入站规则**；当前 WLAN 网络类型是 **Public**。所以电脑自己能访问 `127.0.0.1:8788`、手机却连不上——这就是“手机一直说没有连接服务器”的直接原因。
- 解决：右键项目根目录的 **`放行手机访问-8788.cmd`** → “以管理员身份运行”（只需一次）；它会添加 TCP 8788 入站规则（专用/公用网络均允许）。或管理员 PowerShell 执行：
  `New-NetFirewallRule -DisplayName "Guoshi Backend 8788" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8788 -Profile Any`
- 当前电脑 WiFi IP 是 **172.18.141.69**，config 已更新；启动后黑窗口会打印 `LAN: http://172.18.141.69:8788`。手机浏览器打开 `http://172.18.141.69:8788/api/health` 看到 `ok:true` 后，小程序登录页/我的页服务器地址填这个（或保持默认）；改 IP 后需重新编译/预览。
- 若放行后手机仍打不开：确认手机与电脑在同一 WiFi（非访客网络/未开 AP 隔离），或让电脑连接手机热点后按黑窗口新 LAN 地址设置；预览时若被合法域名拦截，请在手机预览右上角开启“开发调试/不校验域名”，或使用可用的真机调试方式；正式发布需 HTTPS 合法域名。

### 后端必须用 .venv 启动（ultralytics 缺失）与 DevTools EMFILE

- **检测不成功的直接原因**：当前占用 8788 的后端是由缺少 `ultralytics` 的 Python 启动的（health 显示 `ok=false`、`models not loaded: No module named 'ultralytics'`）。项目 `.venvScriptspython.exe` 已实测有 ultralytics 8.4.237 / torch 2.15；用正确解释器临时端口 8799 实测：health ok、检测 `1130.jpg` → total=3 `{unripe:1,ripe:2,overripe:0}`。
- **启动脚本修复**：之前 `server/start.ps1` 里加入的中文提示在 Windows PowerShell 5.1（按 ANSI/GBK 读取 UTF-8 无 BOM 文件）下会解析失败，导致助手脚本可能启动不了、只能改用别的 Python。现已改为纯 ASCII 英文提示，并通过 Windows PowerShell 5.1 + 真实启动验证。新增 `重启果识后端.cmd`：先结束占用 8788 的旧后端，再用 `.venv` 启动；检测失败时请直接双击它。
- **DevTools 真机调试 EMFILE**（`too many open files ... corecompiler\...\common.js`）：是 DevTools 自身文件句柄耗尽（项目根目录含 `.venv`、server、缓存等数万文件，或 DevTools 句柄泄漏），不是小程序代码错误。已创建干净调试工程 **`devtools-project\`**，内含 `project.config.json`、`project.private.config.json` 与指向真实 `miniprogram\` 的 junction（改动实时同步）。请完全退出 DevTools 后打开 `C:\Users\LENOVO\Desktop\dazuoye\devtools-project` 再编译/预览；仍报错则清 DevTools 缓存、关闭其它实例、重装/更新 DevTools，必要时重启电脑。真机调试窗口的 `devtools://...ERR_INVALID_URL` 是工具自身 bug，优先用「预览」；若必须真机调试可试“真机调试 2.0”或重装。
- **手机连服务器**：需同时满足 ① 后端用正确 .venv 运行；② 防火墙放行 8788（右键 `放行手机访问-8788.cmd` → 以管理员身份运行）；③ 手机与电脑同一 WiFi；④ 小程序服务器地址为当前 IP `http://172.18.141.69:8788`（config 已设；旧 172.18.128.221 覆盖值自动忽略；重新编译/预览后生效）。

### 最新行情（北京新发地，元/斤）——解决“价格时间太旧”

- 用户提供的 xlsx 实际最新记录是 **2023-07-05**，没有 2026 年记录，无法把历史记录改成“最近”；已新增真正近期的公开行情：
  - 后端 `GET /api/market/live`：从北京新发地官网公开价格接口读取**今天/最近一天**的苹果报价（元/斤，批发价），缓存 20 分钟；失败返回 `ok:false`，不伪造。实测 2026-12-17：9 条苹果报价（富士纸+膜袋 2.50、纸袋70-84 3.25、纸袋85+ 4.50、花牛 3.50、国光 2.20、黄元帅、寒富、新疆阿克苏、丑苹果等）。
  - 行情页顶部新增 **“最新行情 · 北京新发地官网”** 卡片（显示 2026-12-17 日期、品种/规格/均价/最低最高，单位 元/斤）；原 xlsx 卡片改标 **“历史数据”**（历史数据日期 2022/2023，最新到 2023-07-05）并注明“今日最新见上方最新行情”。位置匹配仍用于历史数据；最新行情是北京批发市场参考，**不是本地收购价**。
  - 后端测试新增 `server/tests/test_market_live.py`；后端 131 passed / 3 skipped。
- 仍需注意：若要“本地当前收购价”，需要本地合作社/果商报价或更新的本地数据；当前仅能提供新发地近期公开批发价。

### 一键启动/修复脚本（含管理员提权）

- `重启果识后端.cmd`：自动请求管理员权限 → 添加 8788 防火墙规则 → 结束占用 8788 的旧后端 → 用项目 `.venv` 启动；若旧进程权限特殊仍占用，请重启电脑后再运行。`启动果识后端.cmd` 现为它的入口（同样会请求管理员权限）。管理员方式启动后端可同时解决“旧错误后端占用 + 手机防火墙 + 正确 .venv”。
- `检查后端状态.cmd`：直接显示 `/api/health` JSON，便于确认 `ok=true` / `voice=ok` / 模型已加载。
- `放行手机访问-8788.cmd` 也会自动请求管理员权限。
- 说明：如果以管理员方式启动后语音不可用，可关闭该后端，在普通桌面 PowerShell 运行 `server\start.cmd`（端口 8788，防火墙规则已保留）；检测不受影响。
- 仍建议用 `devtools-project\` 干净工程解决 DevTools EMFILE；真机优先用「预览」。

## 第十轮交付修复（数据完整性 / 示例检测框 / 定位 / 最新价格）

- **地块丢失根因**：dev 匿名账号退出时会把 `authClientId` 删掉，再登录就变成新账号，原账号里的地块/记录自然“消失”。现改为**所有账号退出都保留 clientId**；并且本机快照为空时，启动恢复/退出不再把空数据推上去覆盖服务端已有地块。已用测试覆盖“退出→同账号登录→地块恢复”。当前测试账号（旧匿名账号 29 → 当前 30）丢失的“11”地块已合并恢复到当前个人库（原 DB 已备份到 server/.tmp/db-backup-*）。
- **示例白色框名称 undefined**：`components/detect-overlay` 只认 `ripe`，但示例/历史记录内部用 `mature`，导致色块没有颜色且文字变成 undefined。现同时支持 `ripe/mature`（都显示“适熟”），并加回归测试。
- **我的页“没有连接服务器”**：当前 8788 后端是缺 ultralytics 的 Python 启动的，`/api/health` 返回 ok:false/load_error。Mine/Detect 现在会区分“网络连不上”和“服务器已连上但模型未加载”，并提示用 `重启果识后端.cmd`。运行正确 .venv 后即恢复。
- **位置显示广东省**：微信开发者工具 `wx.getLocation` 是模拟定位（默认常为广东省广州市），不是手机真实定位。首页会显示“开发者工具模拟定位”提示；保存地块时若本次选/改了位置会把统一位置同步为地块位置；并新增首页“用此地定位”按钮，可一键把当前地块位置设为统一位置。
- **用户替换的新价格表**：已把新的 `2026全国各城市批发市场苹果价格信息 .xlsx` 复制到 `server/data/market/apple_prices.xlsx` 并重新生成 CSV。新表 23,248 行/113 市场/30 品种，**源日期 2026-01-01 至 2026-12-31**；后端过滤未来日期后，页面最新数据日期为 **2026-12-17**。行情主卡标签已从“历史数据”改为“数据表行情”。另保留北京新发地实时公开报价卡（2026-12-17，元/斤）作为最新参考。
- **每用户数据库审计**：30 个账号 / 30 个 `users/<uid>.db`，无缺失/多余；profile/plots/records/activities/settings 表齐全；所有 JSON 可解析；地块 payload id 与行 id 一致。未发现其它数据库结构错误。
- **模型命名检查**：detector 权重 `apple_ripeness_best.pt`、ONNX `apple_ripeness.onnx`；classes `unripe/ripe/overripe`；后端/API/schema/脚本已统一；临时端口实测 health ok、检测返回 ripe 标签；无模型命名错误。
- **测试**：后端 **131 passed / 3 skipped**；前端全部套件通过（含 overlay/weather-place 新测试）；check-mp、check-secrets 通过。

## 第九轮修复（天气地点 / 行情折叠 / 启动后端）

- **首页天气卡片不再显示参考县（如吉县）**：`pages/home/viewmodel.js` 的 `decorateLocation` 之前只覆盖了地址行，保留了 `weather.location.name`（回退时取的是最近参考产区短名）；现改为 GPS/地图选点/地块用真实城市（优先 `location.city`，其次从地址提取“XX市”），仅参考产区才用参考产区短名。实测 GPS 在安阳文峰区时天气卡片显示「文峰区」，不再是「吉县」；未设置位置/参考产区仍明确标注「按参考产区」。
- **行情「数据来源与口径」折叠**：默认收起，只显示一行摘要（数据表、实际日期、批发价元/公斤、非产地收购价），点击标题/摘要展开完整说明，`sourceExpanded` 控制。
- **行情顶部位置卡片文案**：GPS 与地图选点统一显示「我的位置：<地址/城市>」（不再显示「自定义位置」），副标题分别注明「按设备 GPS 定位」/「按地图选点位置（非 GPS 定位）」；参考产区仍为「参考位置」，未设置仍为「尚未设置位置」。
- **电脑 WiFi IP 变化**：当前 WiFi IPv4 已从 172.18.128.221 变为 **172.18.141.69**；`config/index.js` 与登录/我的页提示已更新为 `http://172.18.141.69:8788`；`api.baseUrl()` 会忽略旧的 172.18.128.221 覆盖值（避免旧地址残留）；仍可在登录页/我的页“设置服务器地址”手动改。
- **正常启动后端**：新增根目录 `启动果识后端.cmd`（双击即可、启动后保持窗口；退出时 pause 显示错误）。`server/start.ps1` 启动时会打印当前 WiFi 局域网地址 `LAN: http://<当前IP>:8788`（手机/开发者工具用）和语音提示；默认端口 8788。注意不要同时运行两个后端；旧 8787 的卡死窗口可忽略/关闭或重启电脑。当前用户桌面前端已启动的后端 `/api/health` 实测 `voice=ok`。
- **验证**：`weatherPlaceName/decorateLocation` 实测 GPS（文峰区）→「文峰区」；home 四套、voice 两套、font、account、runtime、login runtime、check-mp、check-secrets 均通过。

## 第八轮修复（账号记录 / 头像 / 真实行情 / 端口）

- **后端端口**：原 8787 被一个无响应的旧 Python 监听占用且当前会话无权结束，已统一迁到 **8788**（`miniprogram/config/index.js`、`server/start.ps1` 默认值、登录/我的提示与排查均已更新）。旧后端窗口请关闭或重启电脑；新环境运行 `server\start.cmd` 即监听 8788。手机访问 `http://电脑IP:8788/api/health`，防火墙需放行 8788。
- **检测标签**：后端/API 统一输出 `unripe / ripe / overripe`（不再把 ripe 改名 mature）；legacy 旧权重里的 mature 在回退时归一为 ripe。小程序端沿用内部适熟键 `mature` 做兼容，界面展示中文「未熟/适熟/过熟」，真实响应中的 `ripe` 已实测可正常归一。
- **账号与记录**：
  - 退出登录前先 `pushData()` 把本机记录刷到个人库，成功后才清本机；推送失败会按 uid 备份，下次同 uid 登录合并恢复；切换账号不串号。
  - 老用户登录时，本机游客/未同步数据与服务端快照按 id 合并后推送，不再被服务端空数据覆盖；`account.test` 33/33、`account-credentials` 18/18、真实后端联调 9/9。
  - 密码/微信/注册/登录页服务器诊断/地址设置均正常；每个用户仍是独立 `server/data/users/<uid>.db`（profile/plots/records/activities/settings）+ `avatars/<uid>.*`，未注册用户不会自动建号。
- **头像上传**：除微信 `chooseAvatar` 外新增「从相册选择头像」（`wx.chooseMedia`，回退 `wx.chooseImage`）；保存前 `wx.compressImage` 压缩并检查 ≤500KB（超限给明确提示），登录后上传 `/api/auth/avatar` 并由服务端 `/api/avatar/<uid>?v=` 持久化；游客只保存本机并提示登录后同步；修正了“点右上角头像按钮”的旧文案。
- **真实行情（用户 Excel/CSV）**：行情页主展示改为用户数据表 `2026全国各城市批发市场苹果价格信息.xlsx`（转成 `server/data/market/apple_prices_xlsx.csv` 由后端读取；23,248 条有效记录、113 个市场、29 个归一后的苹果种类，实际记录日期 **2020-05-01 至 2023-07-05**，单位 **元/公斤（批发市场价，非产地收购价）**）。
  - 后端新增 `GET /api/market/meta`、`GET /api/market/quotes`（按 `region/city/address` 匹配同城 > 同省 > 全国最新；返回真实记录，无预测/无假行情；无数据品种返回 supported:false）。
  - 行情页顶部显示**设备/统一位置**并可按位置匹配附近市场；「苹果种类」下拉取自数据表（富士/花牛/金帅/蛇果/青苹果/黄香蕉/国光/伏苹果/姬娜/嘎啦/阿克苏/秦冠/黄元帅…）；主卡展示真实市场、最新均价/min/max、数据日期、较上一记录涨跌与历史走势；不再显示吉县等参考产区羊头/7 天预测/假周边价。未设置位置或解析不到城市时显示全国最新并明确提示，不再回退成某个参考苹果县。
  - 已实测：济南定位 → 济南堤口果品批发市场（2022-01-21，3.00 元/公斤）；烟台产区 → 青岛市城阳（2023-07-05，10.60 元/公斤）；数据真实日期与文件名字含 2026 的差异已在页面/接口 warnings 明示。
  - 更新 xlsx 后可运行 `python server/scripts/import_market_xlsx.py`（需 openpyxl；本项目随附转换好的 CSV）。
- **手机打不开**：旧 8787 后端无响应是“电脑显示正常但手机连不上”的原因之一；新端口 8788 已实测局域网可达。若仍打不开，用「预览」扫码而不是坏掉的「真机调试」窗口，并确认手机浏览器能访问 8788、AppID 为本人小程序且手机微信在该小程序体验/开发成员中。
- **测试**：后端 129 passed / 3 skipped；前端 core 20、home 13/9/12/冒烟、location 27+9、geo 29+21+26、account 33+18、voice 25+11、agent 63+50、login 15、detect 25、font 21、storage 24、records 19 全绿；check-mp（16 页/主包约 1.28MB）、check-secrets 通过。

## 第七轮真实用户问题修复（定位 / 连接 / 语音 / 排查）

- **后端地址**：默认改为当前电脑 WiFi 局域网 IP（`config/index.js` 中 `http://172.18.141.69:8787`，timeout 20s）；登录页/我的页新增「服务器连接」诊断（当前地址、健康检查、失败排查、重试）与「设置服务器地址」（`settings.apiBaseOverride`，无需改代码；退出/清空/同步均保留）。
- **统一位置**：新增 `pages/location/index`，支持 GPS / 地图选点（wx.chooseLocation，带地点名）/ 18 个预设产区；选中后写入 `gs:location`，首页天气、行情参考、附近收购点、地块编辑统一使用；**GPS/附近定位不再覆盖果园地块**，只有「设为地块位置」才写回。无位置不再伪造默认产区（显示「尚未选择位置」/「参考产区」明确标注），我的页位置不再用 regionKey 冒充定位。
- **GPS 地址**：逆地理成功显示真实地址/城市；失败会弹窗引导地图确认（wx.chooseLocation），取消则显示「我的位置（地址待确认）」，不再把经纬度或参考产区名当地址（自动解析仍依赖高德 Web 服务 Key）。
- **附近收购点**：彻底移除「参考市场」假兜底；高德不可用/未配置时显示可读原因 + 重试 + 更换位置 + 去设置；仅高德真实 POI 才展示。当前位置卡片重排（标题+来源徽标+地址+坐标+可换行按钮行），大字号适配。
- **语音无声**：修复 `voice.js` 中 `onPlay` 触发 `settle→destroyAudio` 导致音频刚开始即被销毁的 bug；改为 `onEnded` 才结束并销毁，超时 8s→60s，播放前 `wx.setInnerAudioOption({obeyMuteSwitch:false,mixWithOther:true})`；失败时提示「语音服务不可用：请从普通桌面终端启动后端后重试」。结果页/首页/行情「播报中↔停止」状态修正。
- **识别演示说明**：示例照片固定走离线演示数据；真实识别请用「拍照/相册」上传近景图（新 YOLO11n 模型）；连接后端后引擎显示云端识别。
- **测试**：首页四套（13 组/冒烟/9 组/12 组）、location 27+9、geo 29+21+26、voice 25+11、agent 63+50、login 15、account 33+18、detect 25 等全绿；`check-mp` 16 页/1.23MB、`check-secrets` 通过；后端 129 passed / 3 skipped。
- 说明：本机当前后端由自动化环境启动，Windows 语音 SAPI 被低完整性策略禁用；语音播报需在普通桌面终端运行 `server\start.cmd` 重启后端（前端 bug 已修复）。真实附近收购点需在 `server/.env` 配置高德 **Web 服务** Key；真实收购价仍需你选定数据源（当前行情为参考数据）。

## 第七轮：用户新训练模型接入（当前默认）

- 当前检测模型：用户新训练的 **YOLO11n 单阶段 3 类**（unripe/ripe/overripe → 契约 unripe/mature/overripe），权重已复制到 `server/models/apple_ripeness_best.pt`；后端默认 `engine=det`，旧 ResNet18 两阶段仅在 `APPLE_ENABLE_TWO_STAGE=1` 时启用（默认关闭）。
- 端侧 ONNX：`server/models/apple_ripeness.onnx`（10.6MB，opset12/640），静态地址 `/models/apple_ripeness.onnx`；小程序相机识别先尝试端侧（真机），失败自动走云端；示例照片仍走内置演示。
- 性能/验证：新验证集近景图单阶段约 `31.7ms` 均值（10 图，CPU）；`1130.jpg` 实测 3 果（未熟 1/适熟 2）、`22000.jpg` 5 果均与标注一致；后端 129 passed/3 skipped，识别单测 25/25。
- ⚠️ 域偏移：新模型训练图为 369×277 近景（1~5 果/图），旧 1080p 果园大图漏检严重；实际拍摄请优先近景/单果，或回退旧模型（`.env` 设 `APPLE_DETECTOR_WEIGHTS=旧 baseline`、`APPLE_ENABLE_TWO_STAGE=1`、`APPLE_ENGINE=two-stage`）。详见 [MODEL_DEPLOY.md](docs/assets/MODEL_DEPLOY.md)。
- 真实附近收购点：需有效高德 **Web 服务** Key（当前 Key 仍 10009，POI 走参考市场兜底）；真实收购价无免费权威接口，方案见本次回复与 README「真实行情」说明。

## 第六轮增量：登录注册页 + 统一地点

- **登录/注册页**（`pages/login/index`）：未登录进入应用先到登录页；支持**用户名 + 密码**登录、**注册并登录**（用户名 3~20 位、密码 6~32 位）、微信一键登录、游客体验（仅本机、不同步）；下次打开若本机仍有登录态则直接进入首页，退出后可在登录页用用户名/密码登录并恢复个人库。
- **密码安全**：PBKDF2-HMAC-SHA256（20 万次）+ 随机盐，密码/哈希/盐永不返回或记录；已有微信/开发者账号可在登录页「设置用户名与密码」绑定（保留 uid 与数据）。生产须 HTTPS 并加限流。
- **统一地点**：新增 `services/location.js` 单一地点源；进入首页首次弹出「是否允许访问地理位置」说明，允许后 `wx.getLocation` + 逆地理 → 首页天气、行情参考产区、附近收购点、地块编辑全部跟随；首页/行情可切换参考产区或「重新定位」，全站同步；地块编辑选择地图/定位后也会同步全局地点。
- **语音仍未完善**：仍依赖后端 Windows SAPI；本 Agent 环境启动的后端为低完整性级别，SAPI 不可用。请从普通桌面终端运行 `server\start.cmd` 后使用；详见 VOICE_STATUS。

## 适老化亮点

- **语音播报**：识别完成自动播报三档数量与采收建议；天气预警、行情可一键播报；响应式朗读（智能体回答可点「朗读」）；
- **语音提问**：智能体支持「录音 → 中文语音识别 → 回答 → 朗读」，方便不便打字的年长农户；
- **字号调节**：我的 → 文字大小（小 / 默认 / 大），全局字号整体缩放（CSS 变量 + page-meta），覆盖正文、提示与指标数字；
- 语音基于 Windows SAPI 中文语音（Huihui）与中文识别器，本机后端完成、无需第三方 Key；不可用时自动跳过，不阻塞任何主流程。

## 3. 功能清单

| 模块 | 能力 |
|---|---|
| 首页 | 真实天气（和风天气，经后端代理）：温度/湿度/降水/风力、7 天预报、分钟降水、日出日落、霜冻/暴雨等农业预警；**今日个性化提示**（识别 + 天气 + 物候）；决策卡与「播报天气」；地块概览、快捷入口（行情在底部「行情」tab，不在首页重复展示） |
| 识别 | 拍照/相册识别，端侧模型优先、云端服务兜底、示例照片演示；四步进度；结果可保存 |
| 结果 | 检测框叠加（三色图例）、三档占比环、预估产量、采摘建议（依据/风险/下一步）、天气影响、保存/问智能体/分享海报 |
| 行情 | 纯行情页：地区/品种切换、当前批发价与涨跌、14 天历史 + 7 天预测走势、未来 7 天预测列表、周统计与周边市场对比、「播报行情」；不再重复展示天气 |
| 记录 | 用户识别记录、按日期分组、按地块筛选、统计卡、记录详情、删除；固定展示「示例记录（演示）·只读」4 条（不计入统计、不写个人库） |
| 果园 | 地块管理（品种/树龄/面积/株数）、**任意位置绑定**（地图选址/当前定位/城市搜索/手填地址，不再限定 18 产区）、就近参考产区、成熟度趋势、产量估算、农事记录时间线；新用户空态引导 |
| 附近收购点 | 以当前地块坐标或**我的当前位置**为圆心，高德 POI 搜索附近苹果收购点/批发市场：名称、距离、地址、标签、地图导航；可「设为地块位置」；无有效 Key 时展示产区参考市场并明确标识 |
| Appily 农事助手（原「果识智能体」） | 上下文（识别结果 / 地块 / 天气 / 行情 / 附近收购点 / 历史记录）+ 自然语言问答：采收建议、行情解读、气象风险、台账总结、产量统计、收购渠道、种植常识、巡检简报；支持**语音提问与朗读**；输出「结论 / 依据 / 风险 / 下一步」 |
| 我的 | **账号与同步**（登录/注册、当前模式、同步状态、立即同步、退出登录）、**头像 + 昵称可编辑**（chooseAvatar + 微信昵称输入）、订阅消息提醒、**语音播报开关与试听**、**文字大小**、分享海报、推理服务状态、清空本机数据、数据来源 |
| 数据来源 | 模型指标、数据集、天气/价格数据口径与真实 API 接入说明、隐私与免责声明 |

## 4. 技术架构

```
┌──────────────────────── 微信小程序（原生，无 npm 依赖，主包 0.97 MB） ─────────────────────┐
│ 14 个页面 + 6 个组件 + 自定义 tabBar（中间识别按钮抬升）                                    │
│                                                                                          │
│ services/decision.js   决策引擎（成熟度阈值 + 天气窗口 + 价格趋势 → 建议/问答，纯函数可测）  │
│ services/detect.js     识别编排：端侧 → 云端 → 演示（示例照片）+ 结果归一化/建议/估产        │
│ services/inference.js  端侧 wx.createInferenceSession + ONNX 下载缓存 + letterbox/解码/NMS  │
│ services/weather.js    天气服务（后端和风天气代理优先，失败降级确定性示例数据）
│ services/geo.js        附近收购点（后端高德 Web 服务代理优先，失败降级产区参考市场）                        │
│ services/market.js     行情服务（确定性示例数据，可替换农业农村部信息中心/惠农网）            │
│ services/records.js · plots.js · agent.js · subscription.js · poster.js · voice.js · account.js │
│ utils/storage.js 等    本地存储（gs: 前缀）/ 格式化 / UI / 图表 / tabBar / font-scale（全局字号） │
└───────────────────────────────┬──────────────────────────────────────────────────────────┘
                                │ HTTP multipart（仅识别请求；照片不留存云端）
┌───────────────────────────────▼──────────────────────────────────────────────────────────┐
│ Python 推理服务 server/（FastAPI + PyTorch，0.0.0.0:8787）                                  │
│  YOLOv8n 检测器（unripe/mature/overripe）→ 每框 1.8× 上下文裁剪 → ResNet18 分级 → 融合      │
│  /api/health · /api/detect · /models/yolov8n_apple.onnx（端侧模型）                        │
│  天气/Geo/POI 代理：/api/weather · /api/weather/geo · /api/poi（和风天气 + 高德，密钥不下发）│
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

- **离线可演示**：天气/行情为确定性示例数据，记录/地块/智能体全部本地可用；无后端时示例照片走内置演示检测结果，开发者工具打开即可完整体验。
- **端侧推理**：`services/inference.js` 探测 `wx.createInferenceSession`，按需下载 ONNX 模型并做 letterbox + 解码 + NMS；不支持时自动降级到云端或演示模式（详见 `docs/ARCHITECTURE.md`）。
- **隐私**：照片只用于识别链路；识别记录图片保存在本机文件系统，不上传云存储。

## 5. 目录结构

```
dazuoye/
├─ miniprogram/                 微信小程序（13 页面 / 6 组件 / 服务 / 数据 / 工具）
├─ server/                      Python 后端（FastAPI + PyTorch + ONNX + 账号/个人 SQLite + 天气/POI 代理 + 测试）
├─ docs/                        设计说明书、架构、API、数据来源、验证、截图与推理样例
├─ tools/                       静态检查、核心单测、资源生成、开发者工具自动化脚本
├─ project.config.json          微信开发者工具项目配置（miniprogramRoot: miniprogram/）
└─ README.md
```

## 6. 快速开始

### 6.1 打开小程序（无需后端即可浏览）

1. 微信开发者工具 → 导入项目 → 选择本仓库根目录，AppID 使用测试号（或 `project.config.json` 中的 AppID）；
2. 详情 → 本地设置 → 勾选「不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书」；
3. 首次启动自动写入演示数据：3 个地块、4 条识别记录、8 条农事记录；「我的 → 清除演示数据」可重置。

### 6.2 启动真实推理服务

```powershell
cd server
.\scripts\setup_env.ps1     # 首次：创建 .venv，安装 CPU torch / ultralytics / fastapi 等
.\start.cmd                 # 启动 0.0.0.0:8787（或 .\start.ps1 -EnableCsp2 启用改进检测器）
```

服务启动后，「识别」页引擎状态显示「云端识别」；真机调试时把 `miniprogram/config/index.js` 的 `API.baseUrl` 改成电脑局域网 IP。

**启用语音（适老化）**：请在**普通桌面 PowerShell / 双击 `server\start.cmd`** 启动后端（Windows SAPI 需要正常完整性级别；从受限沙箱/CI 启动时语音会自动降级为不可用）。启动后 `/api/health` 的 `voice.tts/asr` 应为 `ok`，可用 `.\.venv\Scripts\python.exe server\scripts\check_voice.py --base-url http://127.0.0.1:8787` 验收。

**天气 / 附近收购点密钥（仅后端）**：在 `server/.env` 配置 `QWEATHER_KEY`（和风天气）与 `AMAP_KEY`（高德 **Web 服务** Key），重启后端生效；小程序任何文件都不包含密钥。
> 当前提供的两个 Key 实测不可用：和风返回 403 `Invalid Host`（新账号需使用项目专属 API Host，写入 `QWEATHER_HOST`）；高德返回 10009（需要「Web服务」类型 Key）。全站会自动降级为「示例数据」并在界面标识；修复步骤见 [`docs/WEATHER_GEO.md`](docs/WEATHER_GEO.md)，换用有效 Key 后无需改代码。
端侧推理需先导出 ONNX（`server/scripts/export_onnx.py`，服务 `/models/yolov8n_apple.onnx` 提供下载），且需真机/新版基础库。

## 7. 模型与数据

- 数据集：4,195 张果园图（3,356 训练 / 839 验证），31,117 个标注框，三类 `unripe / mature / overripe`；
- 权重：`baseline_yolov8n_best.pt`（mAP50 0.700 / mAP50-95 0.577）、`csp2_gloattn_best.pt`（0.710 / 0.594，需 patch，可选用 `-EnableCsp2`）、`crop_cls_resnet18_best.pt`（裁剪分级器）；
- 两阶段融合（验证集）：P 0.631 / R 0.706 / **mAP50 0.745 / mAP50-95 0.621**；
- CPU 实测：两阶段单张平均 **210 ms**（中位 120 ms / P95 617 ms），仅检测 49 ms；
- ONNX：12.75 MB（640 / opset 12），onnxruntime 与 torch 最大误差 1.86e-03。

细节与复现命令见 [`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md)、[`server/README.md`](server/README.md)。

## 8. 验证

```powershell
# 核心决策/数据逻辑单测（20 项）
node tools/tests/core.test.js

# 小程序静态验收：页面四件套、JSON、JS 语法、require、WXML 闭合、组件注册、事件函数、图片资源、包体积
node tools/check-mp.js

# 后端接口与真实推理测试（含天气/Geo/POI、语音、账号与个人库）
cd server; .\tests\run_tests.cmd

# 密钥泄漏检查（确保 Key 只存在 server/.env）
node tools/check-secrets.js

# 微信开发者工具自动化截图（需已登录开发者工具）
& "C:\Program Files (x86)\Tencent\微信web开发者工具\cli.bat" auto --project <repo> --auto-port 9431 --trust-project
node tools/automator/screenshot.js --ws ws://127.0.0.1:9431
```

**已通过**：核心逻辑 20/20、首页四套（viewmodel 9 组、pages.smoke 10 项、weather-service 9 组、new-user-custom-plot 15 组）、附近收购点/任意位置三套（27/27、20/20、19/19）、记录/地块 24/24、示例保留/只读 19/19 + 13/13、账号/同步 33/33 + 凭据/游客 16/16（真实后端联调 8/8）、识别 16/16、智能体工具 63/63、智能体页面 43/43、智能体扩展 11/11、语音 24/24 + 8/8、字号 21/21、记录/果园页面 19/19、后端 **118 passed / 3 skipped**（121 项，含账号密码注册登录/凭据绑定；3 项真实 SAPI 跳过）、密钥检查通过、静态检查全部通过。
完整证据与截图见 [`docs/VERIFICATION.md`](docs/VERIFICATION.md)。

## 9. 数据来源与免责声明

- 天气、价格当前为**确定性模拟示例数据**，仅用于产品演示；替换为和风天气 / 农业农村部信息中心等真实数据的方法见 [`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md)；
- 识别与建议为辅助决策工具，不替代田间抽样与果商验货；照片、记录默认仅保存在本机。

## 10. 文档索引

| 文档 | 内容 |
|---|---|
| [`docs/设计说明书.md`](docs/设计说明书.md) | 课程设计说明书（背景、方案、实现、测试、总结） |
| [`docs/DESIGN_SPEC.md`](docs/DESIGN_SPEC.md) | 产品/页面/服务/数据契约与设计系统 |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | 架构、识别链路、存储模型、决策规则 |
| [`docs/API.md`](docs/API.md) | 推理服务 API 与小程序服务层接口 |
| [`docs/DATA_SOURCES.md`](docs/DATA_SOURCES.md) | 天气/价格/模型数据来源与替换指南 |
| [`docs/VERIFICATION.md`](docs/VERIFICATION.md) | 验证记录与页面截图 |
| [`docs/ELDERLY_VOICE.md`](docs/ELDERLY_VOICE.md) | 适老化（语音播报/语音提问/字号）+ 智能体扩展 + 真实产区数据契约 |
| [`docs/assets/VOICE_STATUS.md`](docs/assets/VOICE_STATUS.md) | 语音后端实测状态、降级证据与启用步骤 |
| [`docs/ACCOUNT_SYNC.md`](docs/ACCOUNT_SYNC.md) | 账号、个人数据库、同步、任意果园位置与空用户示例保留契约 |
| [`docs/assets/ACCOUNT_STATUS.md`](docs/assets/ACCOUNT_STATUS.md) | 账号/个人库/快照实测与验收记录 |
| [`docs/WEATHER_GEO.md`](docs/WEATHER_GEO.md) | 真实天气/GeoAPI/高德附近收购点接入契约与 Key 诊断 |
| [`docs/assets/WEATHER_STATUS.md`](docs/assets/WEATHER_STATUS.md) | 和风/高德真实调用状态与修复指引 |
| [`docs/assets/BACKEND_STATUS.md`](docs/assets/BACKEND_STATUS.md) | 推理后端真实运行状态 |
| [`server/README.md`](server/README.md) | 后端环境、启动、接口与性能 |
