// config/index.js — 全局配置（唯一配置入口）
// 说明：APP、接口地址、识别引擎、地区/品种字典、订阅模板、语音/字号等全部集中在此。
// 地区数据为真实苹果主产县的经纬度/海拔/市场名；气候参数由纬度与海拔推导，用于离线天气模拟。

const APP = {
  name: '果识',
  fullName: '果识 · 苹果成熟度识别与农事决策',
  slogan: '一拍识熟 · 知天卖果',
  version: '1.1.0',
  copyright: '示例数据仅供演示，实际决策请结合果园实测',
};

const API = {
  // 后端服务地址：默认使用本机当前 WiFi 局域网 IP（手机与电脑须在同一 WiFi）。
  // 如果电脑 IP 变化：可在小程序「登录页 / 我的 → 服务器设置」临时修改（存入 settings.apiBaseOverride），
  // 或改这里的默认值；微信开发者工具需勾选「不校验合法域名」，正式发布使用 HTTPS 域名。
  baseUrl: 'http://172.18.141.69:8788',
  timeout: 20000,
  enabled: true,
  healthPath: '/api/health',
  detectPath: '/api/detect',
};

const INFER = {
  // 识别引擎链：auto = 端侧（模型已缓存时）→ 云端 → 演示（仅示例照片）；device/cloud/demo 可强制指定
  engine: 'auto',
  useDevice: true,
  // 端侧模型：YOLO11n 单阶段苹果成熟度检测（3 类：unripe/ripe/overripe），由后端静态路由
  // /models/apple_ripeness.onnx 提供。该 URL 同时决定本地缓存文件名，URL/文件名变更后会自动重新下载。
  deviceModelUrl: '/models/apple_ripeness.onnx',
  // 端侧模型输出类别顺序（与训练 names 一致）；'ripe' 在前端统一映射为内部标签 'mature'（适熟）
  deviceClassNames: ['unripe', 'ripe', 'overripe'],
  // 云端 /api/detect 的 engine 参数：'det' = YOLO11n 单阶段检测（默认，推荐）；
  // 'two-stage' = 旧检测 + ResNet18 裁剪分类融合，仅服务端显式开启时可用（不可用时后端会回退 det）
  cloudEngine: 'det',
  // 识别页「示例照片体验」展示哪些示例（对应 data/demo-detections.js 的 key，按此顺序展示）；
  // 留空 = 自动：若 demo 数据含 closeup_* 近景示例（新 YOLO11n 适用场景）则只展示近景，否则展示全部示例
  demoSampleKeys: [],
  inputSize: 640,
  confThreshold: 0.25,
  iouThreshold: 0.7,
  maxDet: 100,
};

const AVG_APPLE_WEIGHT_G = 220;

// 气候推导：按纬度 + 海拔生成 12 个月平均气温、日较差、湿度（用于离线天气模拟）
function buildMonthlyMean(lat, elev) {
  const elevation = Number(elev) || 100;
  const annualMean = 15.8 - 0.35 * (lat - 30) - 0.0027 * Math.max(0, elevation - 200);
  const amplitude = 10.5 + 0.4 * (lat - 30) + 0.0015 * Math.max(0, elevation - 200);
  const out = [];
  for (let m = 1; m <= 12; m++) {
    const phase = (2 * Math.PI * (m - 7)) / 12;
    out.push(Math.round((annualMean + amplitude * Math.cos(phase)) * 10) / 10);
  }
  return out;
}

// 18 个真实苹果主产县（经纬度/海拔为产区中心近似值，市场名为产区参考市场）
const REGION_ROWS = [
  ['yantai', '山东 · 烟台栖霞', '烟台', 37.3052, 120.8421, 120, '烟台市', '栖霞市', '栖霞果品批发市场', 1.0],
  ['yiyuan', '山东 · 淄博沂源', '沂源', 36.1849, 118.1707, 300, '淄博市', '沂源县', '沂源果品批发市场', 0.95],
  ['luochuan', '陕西 · 延安洛川', '洛川', 35.7619, 109.4324, 1100, '延安市', '洛川县', '洛川苹果批发市场', 1.08],
  ['baishui', '陕西 · 渭南白水', '白水', 35.1775, 109.5904, 800, '渭南市', '白水县', '白水果品批发市场', 1.02],
  ['jingning', '甘肃 · 平凉静宁', '静宁', 35.5229, 105.7324, 1600, '平凉市', '静宁县', '静宁苹果交易市场', 1.12],
  ['tianshui', '甘肃 · 天水秦州', '天水', 34.5809, 105.7249, 1200, '天水市', '秦州区', '天水花牛苹果市场', 1.05],
  ['aksu', '新疆 · 阿克苏', '阿克苏', 41.1707, 80.2602, 1100, '阿克苏地区', '阿克苏市', '阿克苏农产品交易中心', 1.25],
  ['yili', '新疆 · 伊犁霍城', '霍城', 44.0539, 80.8742, 700, '伊犁州', '霍城县', '伊犁果品批发市场', 1.18],
  ['shunping', '河北 · 保定顺平', '顺平', 39.0905, 115.135, 100, '保定市', '顺平县', '顺平果品批发市场', 0.92],
  ['changli', '河北 · 秦皇岛昌黎', '昌黎', 39.7128, 119.1626, 50, '秦皇岛市', '昌黎县', '昌黎果品批发市场', 0.9],
  ['linyi', '山西 · 运城临猗', '临猗', 35.1443, 110.7746, 400, '运城市', '临猗县', '临猗果品交易市场', 0.95],
  ['jixian', '山西 · 临汾吉县', '吉县', 36.0982, 110.6815, 900, '临汾市', '吉县', '吉县苹果交易市场', 1.0],
  ['lingbao', '河南 · 三门峡灵宝', '灵宝', 34.5166, 110.8859, 500, '三门峡市', '灵宝市', '灵宝果品批发市场', 0.93],
  ['wafangdian', '辽宁 · 大连瓦房店', '瓦房店', 39.627, 121.9797, 60, '大连市', '瓦房店市', '瓦房店果品批发市场', 1.03],
  ['zhaotong', '云南 · 昭通昭阳', '昭通', 27.3389, 103.717, 1950, '昭通市', '昭阳区', '昭通苹果交易市场', 1.15],
  ['yanyuan', '四川 · 凉山盐源', '盐源', 27.4221, 101.5092, 2400, '凉山州', '盐源县', '盐源苹果交易市场', 1.1],
  ['zhongwei', '宁夏 · 中卫沙坡头', '中卫', 37.5149, 105.1896, 1200, '中卫市', '沙坡头区', '中卫果品批发市场', 1.05],
  ['ledu', '青海 · 海东乐都', '乐都', 36.4821, 102.4029, 2000, '海东市', '乐都区', '乐都果蔬批发市场', 1.02],
];

const REGIONS = REGION_ROWS.map((row) => ({
  key: row[0],
  name: row[1],
  short: row[2],
  lat: row[3],
  lon: row[4],
  elevation: row[5],
  city: row[6],
  district: row[7],
  market: row[8],
  priceFactor: row[9],
  monthlyMean: buildMonthlyMean(row[3], row[5]),
  diurnal: Math.round((7 + Math.abs(row[3] - 35) * 0.5 + (row[5] > 1000 ? 3 : 0)) * 10) / 10,
  humid: Math.round((44 + Math.max(0, 38 - Math.abs(row[3] - 35)) * 0.7) * 10) / 10,
}));

const VARIETIES = [
  { key: 'fuji', name: '红富士', desc: '晚熟主栽品种，着色好、耐储运', basePrice: 3.6, harvestHint: '10 月中下旬至 11 月上旬' },
  { key: 'gala', name: '嘎啦', desc: '早熟品种，果面红条纹，宜鲜食', basePrice: 2.6, harvestHint: '8 月上中旬' },
  { key: 'qinguan', name: '秦冠', desc: '中晚熟，抗性强，适合加工与储藏', basePrice: 2.2, harvestHint: '10 月上中旬' },
  { key: 'huaniu', name: '花牛', desc: '元帅系，果形高桩，色艳', basePrice: 3.0, harvestHint: '9 月中下旬' },
  { key: 'venus', name: '维纳斯黄金', desc: '黄色品种，甜度高，价格坚挺', basePrice: 5.6, harvestHint: '10 月下旬' },
  { key: 'ruixue', name: '瑞雪', desc: '晚熟黄绿品种，耐储，风味浓', basePrice: 4.8, harvestHint: '10 月下旬' },
];

const SUBSCRIBE = {
  templateIds: {
    harvest: '',
    weather: '',
    price: '',
  },
  enabled: true,
  items: [
    { key: 'harvest', name: '采摘提醒', desc: '适熟比例达到开摘线时提醒', defaultOn: true },
    { key: 'weather', name: '天气预警', desc: '未来 48 小时降雨 / 霜冻 / 大风提醒', defaultOn: true },
    { key: 'price', name: '价格波动', desc: '当地批发价单日涨跌超过 3% 时提醒', defaultOn: false },
  ],
};

// 天气 / 地理服务配置（真实数据由后端代理和风天气、高德地图，密钥仅保存在后端）
const WEATHER = {
  backendPath: '/api/weather',
  geoPath: '/api/weather/geo',
  refreshMinutes: 10,
  days: 7,
  hourlyHours: 24,
};

// 附近收购点（高德 POI）配置
const GEO = {
  poiPath: '/api/poi',
  defaultRadiusMeters: 8000,
  radiusOptions: [5000, 10000, 20000],
  keywords: '苹果收购 果品批发市场',
  maxPoi: 20,
  fallbackRadiusKm: 30,
};

// 抽样区域（单园多抽样点，识别时选填）
const SAMPLING_AREAS = ['西南树行', '坡顶区', '东坡', '南坡', '河滩区', '其他'];

// 语音播报（适老化；后端 Windows SAPI 合成/识别，前端只播放与录音）
const VOICE = {
  ttsPath: '/api/tts',
  asrPath: '/api/asr',
  integrationsPath: '/api/integrations',
  maxTextChars: 120,
  defaults: { detect: true, weather: true, price: false },
};

// 全局字号（适老化）：scale 作用于全项目 font-size
const FONT_SCALE = {
  storageKey: 'fontScale',
  default: 'normal',
  options: [
    { key: 'small', label: '小', scale: 0.92 },
    { key: 'normal', label: '默认', scale: 1 },
    { key: 'large', label: '大', scale: 1.18 },
  ],
};

const AGENT = {
  name: 'Appily',
  title: 'Appily 农事助手',
  greeting:
    '我是 Appily，果识的农事智能助手。我会结合识别结果、地块、天气、行情和附近收购点回答你的问题，并给出结论、依据、风险和下一步。',
  suggestions: [
    '这周能不能摘？',
    '现在卖还是再等等？',
    '附近哪里收苹果？',
    '东坡 3 号园这一个月成熟情况怎么样？',
  ],
};

const DATA_SOURCE = {
  weather: '和风天气（经本机后端，密钥不下发）· 未连接时使用离线模拟',
  price: '示例行情数据（确定性模拟）· 预留农业农村部信息中心 / 惠农网接口',
  model: 'YOLO11n 苹果成熟度单阶段检测模型（3 类：未熟 / 适熟 / 过熟）',
  poi: '高德地图 Web 服务（经本机后端）· 未连接时展示产区参考市场',
  disclaimer: '识别与建议为辅助决策，实际采摘请结合田间抽样与果商验货。',
};

const SEED_VERSION = 4; // v4: 地块绑定坐标 + activePlotId + 抽样区域字段

module.exports = {
  APP,
  API,
  INFER,
  AVG_APPLE_WEIGHT_G,
  REGIONS,
  VARIETIES,
  SUBSCRIBE,
  WEATHER,
  GEO,
  SAMPLING_AREAS,
  VOICE,
  FONT_SCALE,
  AGENT,
  DATA_SOURCE,
  SEED_VERSION,
  DEFAULT_REGION: 'yantai',
  DEFAULT_VARIETY: 'fuji',
  getRegion(key) {
    return REGIONS.find((r) => r.key === key) || REGIONS[0];
  },
  getVariety(key) {
    return VARIETIES.find((v) => v.key === key) || VARIETIES[0];
  },
};
