// pages/sources/index.js — 数据来源与说明
// 全部指标与口径来自项目实测结果与代码实现，页面只做展示，不硬编码业务判断。
const config = require('../../config/index');

const fontScale = require('../../utils/font-scale');
const MODEL = {
  dataset: [
    { value: '1,406', label: '张图像（训练 1,041 / 验证 126 / 测试 239）' },
    { value: '1~3', label: '单图果实数（近景）' },
    { value: '3', label: '类成熟度' },
  ],
  classes: ['未熟 unripe', '适熟 ripe', '过熟 overripe'],
  metrics: [
    { key: 'map50', value: '0.974', label: 'mAP50', desc: 'IoU=0.5 时的平均精度（第 50 轮验证集）' },
    { key: 'map50_95', value: '0.781', label: 'mAP50-95', desc: 'IoU 0.5~0.95 平均精度' },
    { key: 'map50_95', value: '0.783 / 0.999', label: 'Precision / Recall', desc: '验证集（126 张近景）' },
  ],
  pipeline: [
    {
      step: '01',
      title: '果实检测',
      desc: 'YOLO11n（用户新训练权重）单阶段定位并分类苹果，输入 640×640，置信度阈值 0.25、NMS IoU 0.7、最多 100 个框。',
    },
    {
      step: '02',
      title: '成熟度类别',
      desc: '模型直接输出 3 类：unripe / ripe / overripe，后端接口与检测结果直接使用同一套标签（ripe 即适熟，不再改名为 mature）。',
    },
    {
      step: '03',
      title: '可选两阶段（默认关闭）',
      desc: '历史 ResNet18 裁剪分类器仅在 server 开启 APPLE_ENABLE_TWO_STAGE=1 时参与融合；默认使用单阶段新模型，坐标统一归一化。',
    },
  ],
  latency:
    '新模型单阶段 CPU 实测约 30~90 ms/图（369×277 近景、1~3 个果，含预热后）。旧两阶段模型在 1080p 多果图上约 210 ms（历史数据）。注意：新模型在旧式 1080p 大场景果园图上会明显漏检，建议用近景/单果图或重新用大场景数据训练；端侧模型为同一检测器的 ONNX 版本（apple_ripeness.onnx），真机耗时随机型变化。',
};

const WEATHER = {
  source: '和风天气（经本机后端）· 降级示例数据',
  intro:
    '天气优先由本机后端代理和风天气 API 获取：实时天气、7 天逐日、24 小时逐小时、霜冻/暴雨等农业预警、分钟级降水、日出日落。密钥只保存在后端 server/.env，不下发到小程序；后端或 Key 不可用时自动降级为 data/weather-fixtures.js 的确定性示例数据，并在页面标注「示例数据」。',
  fields: '温度/体感、湿度、降水（mm）、气压、能见度、风向风力、天气现象、7 天预报、24 小时预报、分钟级降水、日出日落、农业预警',
  plan: [
    '在 server/.env 配置 QWEATHER_KEY（和风天气控制台，注意 Key 状态与 IP/域名白名单）。',
    '生产环境把后端 HTTPS 域名加入微信公众平台 request 合法域名。',
    '页面与 services/decision.js 无需改动：采摘窗口按未来 3 天降雨 / 霜冻 / 大风判断。',
  ],
  keywords: '和风天气（QWeather）· 心知天气',
};

const GEO = {
  source: '高德地图 Web 服务（经本机后端）· 离线时展示产区参考市场',
  intro:
    '附近收购点以「当前地块绑定的固定经纬度」为圆心，由本机后端代理高德地图 Web 服务 POI 搜索（苹果收购点、果品批发市场），返回名称、地址、距离与标签；地块没有坐标时先提示绑定位置。高德 Key 不可用时展示产区参考市场（真实产区市场的参考位置，距离为直线距离），并明确标注「产区参考点」，不伪造收购报价。',
  fields: '名称、地址、距离（haversine）、标签（苹果收购/批发市场）、坐标、电话；收购报价上游不提供，界面不伪造具体报价。',
  plan: [
    '在 server/.env 配置 AMAP_KEY，且 Key 的平台类型必须是「Web 服务」。',
    '在地块编辑页绑定果园固定坐标（地图选址 / 当前定位 / 城市搜索），后续天气、预警、附近收购点复用该坐标。',
    '点击列表中的导航按钮，使用微信内置地图打开对应收购点。',
  ],
  keywords: '高德地图开放平台 · 微信内置地图导航',
};

const PRICE = {
  source: '示例数据 · 确定性模拟',
  intro:
    '当前行情来自 data/price-fixtures.js：按地区、品种与日期确定性生成 14 天历史批发价与 7 天预测，并给出周均价、最高、最低与环比。',
  caliber: '单位统一为 元/斤，口径为产地批发价（非零售价）；品种按红富士、嘎啦、秦冠、花牛、维纳斯黄金、瑞雪等主栽品种模拟。',
  plan: [
    '在 config/index.js 的 API 中登记农业农村部信息中心 / 惠农网等数据接口。',
    '在 services/market.js 的 getPrice 内替换数据源，保持 Market 字段结构不变。',
    '7 天预测为线性外推，仅用于演示「卖还是等」的决策逻辑，不构成价格承诺。',
  ],
  keywords: '农业农村部信息中心 · 惠农网',
};

const ALGO = {
  rules: [
    { label: '开摘线', value: '适熟比例 ≥ 60% 可开摘；40%~60% 先试采；< 40% 暂缓采摘。' },
    { label: '采摘天数', value: '目标适熟 75%，按日均温估算上色增糖速率，推荐 1~10 天内分批采摘。' },
    { label: '天气窗口', value: '未来 3 天降雨概率 ≥60% 或雨量 ≥10mm、最低温 ≤0℃、风力 ≥6 级时调整计划。' },
    { label: '销售时机', value: '7 日预测涨幅 ≥3% 且成熟度允许时入库等待；跌幅 ≤-3% 时当前价位出货。' },
    { label: '置信度', value: '综合果实数量、识别引擎与天气/行情完整度，取值 0.5~0.95，样本过少自动降权。' },
  ],
  disclaimer:
    '识别结果与农事建议均为辅助决策，不构成专业农技指导。实际采摘、用药、防冻与销售请结合田间抽样、当地气象预报与果商验货。',
};

const ELDERLY = {
  voice: {
    title: '语音播报与语音提问',
    source: '本机后端 Windows SAPI（中文语音 Huihui / 中文识别器）',
    intro:
      '识别完成后可自动语音播报三档数量与采收建议；天气预警、行情也可一键播报。Appily（农事智能体）支持「语音提问 → 转写 → 回答 → 朗读」，方便视力不便或识字不多的年长农户。语音合成/识别均在本机后端完成，不经过第三方云，也不使用付费 Key。',
    fields: '识别结果播报、天气预警播报、行情播报、语音提问、回答朗读；可在「我的 → 语音播报」开关与试听。',
    note: '语音依赖后端所在系统安装中文语音包与识别器（当前 Windows SAPI：Microsoft Huihui Desktop / Microsoft Speech Recognizer 8.0 zh-CN）；后端不可用时自动跳过播报，不影响识别与查看结果。',
  },
  font: {
    title: '字号调节',
    intro: '在「我的 → 文字大小」可切换小 / 默认 / 大字号，页面正文、提示文字与关键数字会整体放大或缩小（基于全局 CSS 变量），无需逐个页面设置。',
  },
};

const ACCOUNT = {
  title: '账号与个人数据',
  source: '微信 openid / 本机 clientId · 个人数据库',
  intro:
    '果识用微信登录识别你的账号：配置了小程序 AppSecret 时由后端用 wx.login 的 code 换取 openid（mode=wechat）；未配置时使用本机生成的稳定随机 clientId（mode=dev）便于演示与无 AppSecret 环境。首次登录自动注册并创建只属于你的个人数据库（一人一库），后续登录自动恢复档案。',
  points: [
    '登录身份：微信 openid（wechat）或本机 clientId（dev）；后端只保存映射后的账号标识与昵称、头像、参考地区，不保存你的微信密码或手机号。',
    '保存内容：昵称、头像、参考地区，以及地块、识别记录、农事记录、设置、语音开关；本机存一份（Storage），登录后同步到你的个人数据库。',
    '资料只经你主动选择/输入：头像通过微信 chooseAvatar 选择，昵称通过 type=nickname 输入框或手动输入，不伪造真实姓名/手机号。',
    '用途：仅用于为你本人提供识别记录、地块管理、天气/行情/建议与跨设备恢复；不向第三方共享、不出售。',
    '你随时可以：在「我的 → 退出登录」清空本机数据（下次登录从云端恢复）；在「我的 → 清空本机数据」清空本机并同步清空云端个人数据。',
    '示例地块/记录（plot_1..3 / rec_demo_*）只读展示，不进入你的个人数据、不上传、不参与同步。',
  ],
  server:
    '同步接口：POST /api/auth/login、GET /api/auth/me、PUT /api/auth/profile、PUT /api/auth/data、POST /api/auth/avatar、POST /api/auth/logout；数据经本机后端（默认 172.18.141.69:8788）传输，生产环境请使用 HTTPS。',
  security:
    '密钥（WECHAT_SECRET / AUTH_SECRET）只保存在后端 server/.env，小程序端不包含任何密钥；登录令牌（token）仅保存在本机 Storage，不打印、不上传到第三方。',
};

const LOCATION = {
  title: '位置与高德地图',
  intro:
    '地块位置由你主动绑定：在地块编辑页使用微信地图选点（wx.chooseLocation）或当前定位（wx.getLocation），也可以手动填写地址。绑定的坐标用于该地块的天气查询与附近收购点搜索；没有绑定坐标时按参考产区兜底，不伪造位置。',
  points: [
    '微信定位/选点仅在你点击时调用；拒绝授权或定位失败不影响使用，会提示你手动选点、搜索城市或填写地址。',
    '天气按地块坐标（或参考产区）经本机后端向和风天气查询；附近收购点按地块坐标（或「我的当前位置」）经本机后端向高德地图 Web 服务发起 POI 搜索。',
    '高德地图仅接收查询所需的坐标与搜索关键词（如「苹果收购」），不接收你的昵称、头像、识别照片等个人资料；请求由本机后端代理，高德 Key 只保存在 server/.env。',
    '高德 Key 不可用或超出配额时，附近收购点降级为产区参考市场并明确标注「参考点」，不伪造收购报价与联系方式。',
    '位置信息保存在你的地块档案中（同步到个人数据库），可在地块编辑页随时修改或清除。',
  ],
  wechat:
    '权限说明：getLocation / chooseLocation 已在 app.json 的 requiredPrivateInfos 中声明；首次使用会请求位置权限，拒绝后仍可手动填写地址。',
};

const PRIVACY = {
  points: [
    '拍摄的照片默认在本机处理：演示版使用端侧 / 本地推理与内置示例检测结果，不上传照片。',
    '识别记录（图片路径、三档数量与占比、建议快照）保存在本机 Storage，键名以 gs: 开头；登录后同步到你的个人数据库。',
    '开启云端识别时，照片才会发送到本机配置的推理服务（config.API.baseUrl，默认 127.0.0.1），不经过第三方。',
    '语音播报的文本由本机后端合成为音频；语音提问的录音仅上传到本机配置的后端进行识别，不经过第三方，保存后不用于其他用途。',
    '清除方式：在「我的 → 清空本机数据」可清空本机的地块、识别记录、农事记录与对话并恢复默认设置（示例记录保留）；「退出登录」清空本机数据但保留云端个人库。',
  ],
  clearPath: '我的 → 清空本机数据（二次确认；已登录时同步清空云端个人数据）',
};

Page({
  onLoad() {
    this.setData({ pageMetaStyle: fontScale.style() });
  },
  data: {
    pageMetaStyle: '--fs:1',
    appName: config.APP.name,
    fullName: config.APP.fullName,
    slogan: config.APP.slogan,
    version: config.APP.version,
    seedVersion: config.SEED_VERSION,
    copyright: config.APP.copyright,
    model: MODEL,
    weather: WEATHER,
    geo: GEO,
    price: PRICE,
    algo: ALGO,
    elderly: ELDERLY,
    account: ACCOUNT,
    location: LOCATION,
    privacy: PRIVACY,
    api: {
      baseUrl: config.API.baseUrl,
      enabled: config.API.enabled,
      timeout: config.API.timeout,
    },
    modelSource: 'apple_dataset/runs/apple_ripeness-9/results.csv（第 50 轮验证集，126 张近景图）',
  },

  onShareAppMessage() {
    return {
      title: config.APP.name + ' · 数据来源与说明',
      path: '/pages/sources/index',
    };
  },
});

