# 账号、个人数据库与同步 · 开发契约（第五轮）

> 对应需求：① 同步用户真实信息并落库保存；② 农户可自设任意种植场地；③ 注册/登录后后台为该农户建立个人数据库，后续登录恢复档案；④ 调用微信位置 + 高德定位并找附近收购市场；⑤ 新用户默认数据为空（不伪造），但「示例」内容保留、人人可见。
> 产品原则：**小程序 → 自己的后端**；AppSecret、AUTH_SECRET 只存在后端 `server/.env`；小程序不出现任何密钥。

## 1. 账号与个人数据库（后端 server/，backend-vision）

### 1.1 身份
- 配置了 `WECHAT_APPID` + `WECHAT_SECRET`：`POST /api/auth/login` 用 `code` 调 `jscode2session` 换 openid（mode=`wechat`）；失败返回 `{ok:false,reason}`（不得静默降级）。
- 未配置（或 `AUTH_MODE=dev`）：使用前端稳定生成的 `clientId`（8~64 位）映射为 `dev:<clientId>`（mode=`dev`），便于演示/无 AppSecret 环境；真实部署配好 AppSecret 后自动切换微信登录。
- 首次登录自动注册（isNew=true），默认昵称「果农」；登录只更新 last_login_at，不覆盖既有昵称/头像。
- Token：HMAC-SHA256 自签（payload `{uid, mode, iat, exp}`，30 天），`Authorization: Bearer <token>`；无效/过期返回 HTTP 401 `{ok:false, reason}`。密钥取 `AUTH_SECRET`，缺省时生成并持久化到 `server/data/.auth_secret`（gitignore）。

### 1.2 数据库
- 中央库 `server/data/app.db`（SQLite，stdlib `sqlite3`）：`users(id INTEGER PK AUTOINCREMENT, openid TEXT UNIQUE, nickname TEXT, avatar TEXT, region_key TEXT, mode TEXT, created_at TEXT, updated_at TEXT, last_login_at TEXT)`。
- **每个农户一个个人库文件** `server/data/users/<uid>.db`：表 `profile(key,value)`、`plots(id,payload,updated_at)`、`records(id,payload,created_at_ts,updated_at)`、`activities(id,payload,updated_at)`、`settings(payload)`。首次登录即创建空库（满足「建立农户个人数据库」）；所有读写按 token 的 uid，禁止越权。
- 文件与目录加入 `.gitignore`（`server/data/`）。

### 1.3 接口
| 方法/路径 | 入参 | 成功返回 | 说明 |
|---|---|---|---|
| `POST /api/auth/login` | JSON `{code?, clientId?, nickname?}` | `{ok:true, token, mode, isNew, user}` | 自动注册；`user:{id,nickname,avatar,regionKey,mode,createdAt,lastLoginAt}` |
| `GET /api/auth/me` | Bearer | `{ok:true, user, data:{plots[],records[],activities[],settings{},voiceConfig{},updatedAt}}` | 新用户 data 为空数组/空对象 |
| `PUT /api/auth/profile` | Bearer JSON `{nickname?, avatar?, regionKey?}` | `{ok:true, user}` | nickname trim ≤12 字符；空则保留/回退「果农」；avatar 为 URL 字符串 |
| `PUT /api/auth/data` | Bearer JSON `{plots[],records[],activities[],settings{},voiceConfig{}}` | `{ok:true, updatedAt, counts}` | 全量快照；数组字段必须为数组；plots≤200、records≤2000、activities≤5000、JSON≤4MB，超限 `{ok:false,reason}` |
| `POST /api/auth/avatar` | Bearer multipart `image`（jpg/png/webp ≤500KB） | `{ok:true, avatar:"/api/avatar/<uid>?v=<ts>"}` | 存 `server/data/avatars/<uid>.<ext>`，同时写入 user.avatar |
| `GET /api/avatar/{uid}` | 无 | 图片字节 | 公开头像（带长缓存） |
| `POST /api/auth/logout` | Bearer | `{ok:true}` | 无状态，客户端删 token；可选 |
- 失败一律 HTTP 200 JSON `{ok:false, reason}`（鉴权失败 401 除外）；不 500、不返回 traceback/密钥。
- `/api/health`、`/api/integrations` 可加 `auth:{mode, configured, users}`（不暴露 openid/secret）。
- `.env.example` 增加 `WECHAT_APPID=`、`WECHAT_SECRET=`、`AUTH_SECRET=`、`AUTH_MODE=auto`；README 写清真实登录与 dev 模式、个人库位置、隐私与备份。

## 2. 小程序账号与同步（mp-agent-tools）

### 2.1 `miniprogram/services/account.js`（新建）
```js
getStatus() -> {ready, loggedIn, mode:'wechat'|'dev'|'offline'|'none', user:{id,nickname,avatar,regionKey}|null,
                syncing, lastSyncAt, lastError, offline}
bootstrap() -> Promise<status>          // app.onLaunch 调用：有 token→GET me；无 token→自动 login（后端可达时）
login({nickname}) -> Promise<{ok, mode, isNew, status, reason}>  // wx.login 取 code + 本机 clientId；成功后按合并策略同步
logout() -> Promise<{ok}>               // 清 token + 清空本机用户数据（保留示例/天气缓存/设备偏好），dev 模式重置 clientId
updateProfile({nickname, avatarTempPath}) -> Promise // 更新本地 settings.nickname/avatar；PUT profile；头像先上传
refreshData() -> Promise<{ok}>          // GET /api/auth/me 并用服务端 data 覆盖本机 plots/records/activities/settings/voiceConfig
pushData() -> Promise<{ok}>             // PUT /api/auth/data 全量快照
syncNow() -> Promise<{ok, reason}>      // 未登录/离线直接返回 ok:false；成功后更新 lastSyncAt
onLocalDataChanged()                    // 防抖 1.5s 调用 pushData；收到本机用户数据 key 变更时触发
applyServerData(data) / collectLocalData()
```
- 存储（均走 utils/storage）：`auth` 存 `{token, mode, user, lastSyncAt}`；`authClientId` 存稳定随机串（`wx.getStorageSync('gs:authClientId')`，用 utils/id 生成）；token 失效（401）→ 清 auth 并自动重新 login；网络失败 → status.offline，保留本机数据，不阻塞页面，mine 可重试。
- **合并策略**：
  - 新用户（isNew）：保留本机非示例数据（本项目新装为空；旧演示数据由 seed 迁移清理）；把 `settings.nickname`（若用户改过则用，否则用登录参数/默认「果农」）推到服务端 profile；若本机有用户数据则 pushData；随后 refreshData（服务端为准）或保持本机（等价）。绝不把 `plot_1..plot_3 / rec_demo_*` 等示例数据当作用户数据上传（按 seed.DEMO_IDS 过滤）。
  - 老用户：`refreshData()` 用服务端覆盖本机；登录后由调用页刷新显示。
  - 应用启动（已有 token）：GET me 成功 → applyServerData；本地先按本机数据显示，不要求页面等待；失败保持离线。
  - 头像：`avatarTempPath`（chooseAvatar 临时路径）→ `wx.uploadFile` POST `/api/auth/avatar`（字段 image），成功后 user.avatar = `/api/avatar/...`；页面显示 `API.baseUrl + avatar`（或本地临时路径）。
- 防循环：`applyServerData` 期间置 `applyingRemote`，不触发 `onLocalDataChanged` 推送。
- 测试：`tests/account/`（Node mock wx.request/login/uploadFile）：登录/自动注册、401 重新登录、离线降级、新用户空数据、老用户拉取、push 防抖、头像上传失败兜底、示例数据不进入快照、退出登录清空本机数据；不得依赖真实网络。

### 2.2 我的页与登录/资料 UI（`pages/mine/**`）
- 用户卡：头像（远程 `API.baseUrl+avatar` 或 logo 兜底）、昵称、地区、登录/同步状态徽标（微信登录·已同步 / 开发者模式·已同步 / 离线模式·仅本机 / 未登录）；同步按钮（同步中/已同步 时间/失败重试）。
- 未登录或离线：显示「微信登录 / 注册」按钮 → `account.login()`，成功 toast「已登录」并刷新页面数据；失败给原因。
- 编辑资料弹层（替换/升级原昵称弹层）：头像选择 `<button open-type="chooseAvatar" bindchooseavatar>` + 昵称 `<input type="nickname" maxlength="12">` + 保存/取消；保存调 `account.updateProfile`，即时更新用户卡；失败保留本地并提示。
- 账号操作：退出登录（二次确认；提示会清空本机数据、下次登录从云端恢复）；「清空本机数据」改为 `seed.resetApp()`（空数据，保留示例），若已登录则再 `account.syncNow()` 推空？——清空个人数据应同步为空；提供明确二次确认；保留原「清除演示数据」测试语义更新。
- 保留语音播报、文字大小、订阅、服务状态、数据来源、分享、关于等全部既有能力；页面不阻塞。
- sources 数据来源页：新增「账号与数据同步」「位置与个人数据」小节（本机+个人数据库说明、微信 openid/昵称/头像用途、可退出/清空、不共享给第三方；高德仅接收查询坐标）；由 mp-agent-tools 负责文案（Lead 复核）。

## 3. 真实位置与任意果园（mp-geo）

- `app.json`：补 `permission.scope.userLocation` 描述；`requiredPrivateInfos` 加 `getLocation`、`chooseLocation`（微信隐私合规）。
- 地块位置不再受 18 个产区限制：
  - `plot-edit`：保留地图选点/当前定位/城市搜索/清除；地区 picker 改为**可选参考产区**（首项「不指定（用地图/定位）」）；城市搜索走现有后端 `searchCity`（高德可用时任意城市，不可用时 18 产区兜底）；支持手动填写省/市/详细地址（`addressManual`）并在无坐标时保存地址；选中任意坐标后自动推导「就近参考产区」（`regionKey = 最近参考产区`，标 `regionSource:'nearest'`、`regionName` 用定位城市/地址，不限制果园所在地）；校验：名称必填 +（已绑定位置 或 已填地址）即可，不再强制选择 18 产区；保存写入 `lat/lon/address/city/regionKey/regionName/regionSource`。
  - `nearby`：支持「使用我的当前位置」——`wx.getLocation`（拒绝/失败给引导，不崩）→ 逆地理编码显示地址 → 以当前位置为圆心查高德 POI；有地块时默认用地块坐标，可切换；无地块也能用当前位置找市场；展示当前中心来源（地块位置/我的位置）；可「设为地块位置」（有 plotId 时写回地块坐标；无 plotId 提示先建地块，或仅用于查找）。
  - 高德可用时用真实 POI（名称/地址/距离/电话/导航）；Key 不可用时仍为较近参考市场兜底并明确标注，不伪造报价。
- 更新 `tests/geo-page/**`；core 等回归通过。app.json 只加上述字段。

## 4. 首页/行情适配（mp-home-market）
- 新用户无地块/无记录：首页天气仍可用（无地块时按 settings.regionKey 参考产区，界面说明按参考产区；不伪造记录/决策，决策卡走「拍照识别」空态）；今日提示显示「还没有识别记录…」；下拉刷新正常。
- 有自定义地块（regionSource=nearest/regionKey 为就近参考）：首页/行情默认采用「当前地块」的参考产区（天气用真实经纬度）；行情地区 picker 增加「我的地块（就近参考）」首项并默认选中（有活动地块时）；价格旁标注「就近参考价」；仍可切换 18 产区浏览。
- 更新 `tests/home-page/**`（含新用户空态、自定义地块）。

## 5. 示例内容保留 / 新用户空数据（mp-records-orchard）
- `seed.ensureApp()`（app.js 调用）：新用户无任何地块/记录/农事，仅初始化设置（`activePlotId:''`、默认昵称「果农」、地区参考默认）；旧版本演示数据迁移：仅清理示例 ID（`plot_1..plot_3`、`rec_demo_*`、示例活动、指向示例地块的记录/活动），保留用户自建数据；设置 seedAppVersion=5；不清空用户自定义数据。`seed.ensure()` 保留为测试用示例数据种子（**仅测试代码调用**）；`seed.reset()` 改为清空 + ensureApp（空），新增 `seed.resetDemo()` 供需要的测试用；`seed.DEMO_IDS` 导出。
- 示例保留：`seed.buildDemo()` 返回示例地块/4 条示例记录/示例活动（只读、不进入用户数据/不上传）；记录页在用户记录下方始终展示「示例记录（演示）」只读区（4 条，带示例徽标，点击进 `record-detail?id=rec_demo_x&demo=1`）；用户记录为空时显示空态 + 示例区。记录统计只统计用户记录。
- `record-detail`：`demo=1` 时加载示例记录，显示「示例记录 · 只读」徽标，隐藏删除/海报；问 Appily 可用（上下文为示例）；返回正常。
- 果园页空态文案友好（去建第一块地）；清除数据后回到空用户状态（示例区保留）。
- 测试：`seed.ensureApp()` 新装为空/旧数据迁移只删示例/保留自建；record-detail demo 只读；记录页示例区；`seed.reset` 语义；既有套件（测试通过 `seed.ensure()` 仍获示例数据）不回归。更新 `tests/` 中调用 `seed.reset()` 的用例（如需改用 resetDemo）。

## 6. Lead 负责
- `docs/ACCOUNT_SYNC.md`（本文）、`docs/ACCOUNT_STATUS.md`（实测）；`app.js`（`seed.ensureApp()` + `account.bootstrap()` + onHide `syncNow`）；`utils/storage.js` 用户数据 key 变更通知 `account.onLocalDataChanged()`；README/设计说明书/VERIFICATION/API/DATA_SOURCES；全量测试、截图、最终交付。
- 数据 key：`plots`、`records`、`activities`、`settings`、`voiceConfig`（存储前缀 gs:）；示例快照排除在同步之外。

## 7. 验收
1. 后端：登录→token→me（空）→ profile→ data（快照）→ me 恢复；两个 clientId 数据互不可见；401 正确；旧 81 项测试全过 + 新账号测试全过。
2. 小程序：新装 `ensureApp` 空数据；能微信/自动登录并显示状态；编辑头像/昵称落库；退出→再登录恢复；离线可用；记录页示例区可看可读；首页决策空态；行情/附近按地块或当前定位工作。
3. 自定义果园：任意地图选点/当前定位/城市搜索（高德可用时任意城市）能保存并用于天气、POI；18 产区仅作参考/兜底，不再是限制。
4. 位置：拒绝/失败有引导；getLocation+chooseLocation 声明合规；附近页可用当前位置找市场，导航可用；高德 Key 失效时明确提示并回退参考市场。
5. 全量测试与静态/密钥检查通过；截图更新（新用户空态、登录/资料、示例记录、自定义位置、附近定位）。

---

## 8. 第六轮增量：用户名/密码登录 + 统一地点

### 8.1 账号（后端 + 登录页）
- users 表迁移增加 `username TEXT UNIQUE`、`password_hash TEXT`、`password_salt TEXT`；旧库用 ALTER TABLE 自动补列；user 对象增加 `username`（未设置为空串）；hash 用 PBKDF2-HMAC-SHA256（≥12 万次，随机盐），永不返回/记录明文或 hash。
- `POST /api/auth/register`：JSON `{username,password,nickname?}`；username 3~20 位字母数字下划线，唯一；password 6~32；重复用户名 `{ok:false,reason}`；成功创建 mode='password' 用户并返回 token/user/isNew。
- `POST /api/auth/login`：在现有 `{code|clientId}` 之外支持 JSON `{username,password}`：校验成功返回 token/user（mode='password'）；密码错/用户不存在统一 `{ok:false,reason:'用户名或密码错误'}`；不自动注册。
- `POST /api/auth/credentials`（Bearer）：JSON `{username,password}` 给当前账号绑定/修改用户名密码（保留 uid 与个人库），唯一性校验；用于已有微信/开发者账号升级为可密码登录。
- 登录接口优先级：body 含 username/password → 密码模式；否则原有 code/clientId 逻辑。`/api/auth/me`、profile 返回 username。
- 测试：注册/重复/非法用户名密码、密码登录成功/错误/不存在、绑定凭据后用密码登录仍是同一 uid 且数据保留、旧 dev/wechat 登录不受影响、401/不泄露 hash；原 104 项全过。

### 8.2 小程序登录/注册页（`pages/login/index`）
- 新页面（app.json 注册，路径 `/pages/login/index`），不使用自定义 tabBar。
- 未登录状态：品牌头 + 「登录 / 注册」切换；登录：用户名 + 密码；注册：用户名 + 密码 + 确认密码 + 昵称（可选，默认「果农」）；按钮「登录」「注册并登录」；辅助入口「微信一键登录」（调用 account.login()）、「游客体验」（account.continueAsGuest()，仅本机、不同步，我的页可再登录）。
- 已登录状态：显示当前账号（微信/开发者/用户名）；提供「为当前账号设置用户名与密码」表单（account.bindCredentials），成功 toast 并回首页；提供「切换账号」= 退出登录（保持本机数据清空语义）→ 回到登录/注册表单。
- 登录/注册成功：token 落库、拉取个人库数据（老用户覆盖本机；新注册用户：若本机有非示例用户数据则推送上去，否则空库），清除游客标记，`wx.reLaunch('/pages/home/index')`；错误中文提示、按钮 loading、防重复提交。
- account.js 新增：`restore()`（仅 token 存在时 GET me；**不再自动注册/登录**）、`loginWithPassword(username,password)`、`registerWithPassword({username,password,nickname})`、`bindCredentials({username,password})`、`continueAsGuest()`、`isGuest()`、`clearGuest()`；`logout()` 不再重置后自动登录、清 guest；状态增加 `guest`。
- app.js 流程（Lead）：onLaunch 用 `seed.ensureApp()` + `account.restore()`；无 token 且非 guest → `wx.reLaunch('/pages/login/index')`；有 token/guest → 正常首页。mine 的「登录/注册」按钮跳登录页；退出登录后 `wx.reLaunch('/pages/login/index')`；账号卡显示用户名/模式；未设置用户名时可跳登录页绑定。
- 测试：account 凭据/游客/restore；登录页运行时（切换 tab、校验、注册/登录成功、失败、已登录绑定、切换账号、微信/游客入口）；mine 相关更新；check-mp 等回归。

### 8.3 统一地点（`miniprogram/services/location.js`）
- 单一真源 `gs:location = {lat, lon, city, address, regionKey, regionName, source:'gps'|'manual'|'reference'|'plot', updatedAt}`；`settings.regionKey` 与之同步。
- 接口：
  - `getCurrent()`：gs:location；无则按活动地块坐标 → 参考产区中心（source:'reference'）返回；`getLocation()` 同义。恒有 `regionKey`（可回退默认）与显示名。
  - `ensurePrompt()`：每个应用会话仅提示一次（`gs:locationPromptedAt` 或内存标志）；`wx.showModal` 说明「允许访问位置？用于首页天气、附近收购与地块定位」，允许 → `wx.getLocation({type:'gcj02'})`（拒绝/失败用 openSetting 引导或提示，不崩）→ 逆地理 → `setCurrent(...,{source:'gps'})`（若有活动地块同步写入该地块坐标/地址/就近产区，locationSource='当前定位'）；拒绝则保持当前；返回 `{allowed, location, reason}`。
  - `setCurrent(loc,{applyToActivePlot=false,persist=true})`：写 gs:location + settings.regionKey；applyToActivePlot 时把活动地块更新为同一坐标/地址/就近参考产区；`useRegion(regionKey)`：设为该参考产区中心（source:'manual'，applyToActivePlot 可传 false）；`setFromPlot(plot)`；`distance/label` 帮助函数；`subscribe(fn)` 可选。
- 首页（mp-home-market）：onShow 首次调用 `location.ensurePrompt()`（允许后刷新天气）；天气/位置显示改用 location：有坐标按坐标（并显示 location.address/city/regionName），无则参考产区；地区 picker 选择 → `location.useRegion(regionKey)` → 全站同步；「当前地块」标签/参考产区 badge 保持；页面显示真实定位地点。
- 行情（mp-home-market）：默认参考产区取 `location.getCurrent().regionKey`；picker 首项为「我的位置（就近参考）」（有地块且有坐标时可用「我的地块（就近参考）」或统一「我的位置」），价格按该产地参考；仍可浏览 18 产区（浏览不改 location）；从其他产区切回「我的位置」用 location。参考标注保留。
- 附近收购点（mp-geo）：默认中心 = `location.getCurrent()` 坐标（有则用；否则地块/参考产区）；保留「使用我的当前位置」→ 会更新 location + 查询；「设为地块位置」同时更新 location（applyToActivePlot）；plotId 指定时以该地块坐标为准（不改 location）；逆地理/参考市场兜底保留。
- 地块编辑（mp-geo）：地图选点/当前定位/城市搜索得到坐标后，除写地块外调用 `location.setCurrent(..., {applyToActivePlot:false, source:'plot'|'gps'})`，使首页/行情/附近跟随；手动仅地址不更新坐标地点。
- 其他页面（记录/果园/地块详情）继续使用地块自身位置；首页/行情/附近/我的显示的统一地点来自 location。
- 测试：location 服务（无 wx 内存、mock getLocation/逆地理/拒绝/失败、useRegion、setCurrent applyToActivePlot、默认参考）；home/market 页面用 location（地点同步、picker 更新 location、天气用定位坐标）；nearby/plot-edit 同步；grep 不应再有「固定烟台/默认地区」冒充用户地点。

### 8.4 语音说明（本轮）
- 语音仍依赖后端 Windows SAPI；Agent/受限环境启动的后端无法调用 SAPI；普通桌面终端 `server\\start.cmd` 可正常播报/识别。前端在不可用时的 toast/说明保留；不做不可靠的在线 TTS 依赖。README/VERIFICATION 需继续如实说明。
