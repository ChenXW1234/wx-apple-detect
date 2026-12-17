// data/seed.js — 种子数据与示例内容
// 语义（第五轮，见 docs/ACCOUNT_SYNC.md 第 5 节）：
//   ensure()      测试用示例种子：首次写入示例地块/记录/活动（既有测试 fresh() 依赖，语义不变）
//   ensureApp()   应用启动：新用户空数据（0 地块/0 记录/0 农事），并把旧版示例数据迁移清理（只删示例、保留自建）
//   reset()       清空本机数据 + ensureApp()（空用户状态，保留示例只读内容）
//   resetApp()    reset() 的同义别名（我的页「清空本机数据」用）
//   resetDemo()   清空 + ensure()（需要示例数据的测试用）
//   buildDemo()   只读示例数据 { plots, records, activities }，不写存储；记录 id 仍为 rec_demo_1..4
const config = require('../config/index');
const storage = require('../utils/storage');
const fmt = require('../utils/format');
const demo = require('./demo-detections');
const { buildWeather } = require('./weather-fixtures');
const { buildMarket } = require('./price-fixtures');
const decision = require('../services/decision');

// 应用数据版本（与 config.SEED_VERSION 解耦：后者是测试用示例种子版本，不升级）
const APP_VERSION = 5;

// 示例数据 ID（account 同步/迁移按此过滤；用户自建数据不会命中这些 id）
const DEMO_IDS = {
  plots: ['plot_1', 'plot_2', 'plot_3'],
  records: ['rec_demo_1', 'rec_demo_2', 'rec_demo_3', 'rec_demo_4'],
  recordPrefix: 'rec_demo_',
  activities: ['act_1', 'act_2', 'act_3', 'act_4', 'act_5', 'act_6', 'act_7', 'act_8'],
};

const ACTIVITY_TYPES = [
  { key: 'prune', name: '修剪' },
  { key: 'spray', name: '喷药' },
  { key: 'fertilize', name: '施肥' },
  { key: 'irrigate', name: '灌溉' },
  { key: 'harvest', name: '采收' },
  { key: 'other', name: '其他' },
];

function isDemoPlotId(id) {
  return DEMO_IDS.plots.indexOf(String(id || '')) >= 0;
}

function isDemoRecordId(id) {
  const s = String(id || '');
  if (!s) return false;
  if (s.indexOf(DEMO_IDS.recordPrefix) === 0) return true;
  return DEMO_IDS.records.indexOf(s) >= 0;
}

function isDemoActivityId(id) {
  return DEMO_IDS.activities.indexOf(String(id || '')) >= 0;
}

function typeName(key) {
  const t = ACTIVITY_TYPES.find((x) => x.key === key);
  return t ? t.name : '其他';
}

function ts(daysAgo, hh, mm) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hh === undefined ? 9 : hh, mm === undefined ? 0 : mm, 0, 0);
  return d.getTime();
}

function buildPlots() {
  const now = ts(0, 8, 0);
  return [
    {
      id: 'plot_1',
      name: '东坡 3 号园',
      varietyKey: 'fuji',
      varietyName: '红富士',
      treeAge: 8,
      areaMu: 12.5,
      treeCount: 420,
      regionKey: 'yantai',
      regionName: config.getRegion('yantai').name,
      lat: 37.3052,
      lon: 120.8421,
      city: '烟台市',
      district: '栖霞市',
      address: '山东省烟台市栖霞市桃村镇东坡村',
      note: '阳坡，树势中庸，着色好',
      createdAt: fmt.ymdhm(ts(420, 9, 0)),
      updatedAt: fmt.ymdhm(now),
    },
    {
      id: 'plot_2',
      name: '南岭 1 号园',
      varietyKey: 'fuji',
      varietyName: '红富士',
      treeAge: 12,
      areaMu: 8,
      treeCount: 260,
      regionKey: 'yantai',
      regionName: config.getRegion('yantai').name,
      lat: 37.2901,
      lon: 120.8612,
      city: '烟台市',
      district: '栖霞市',
      address: '山东省烟台市栖霞市唐家泊镇南岭村',
      note: '老园，需重点疏果与复壮',
      createdAt: fmt.ymdhm(ts(600, 9, 0)),
      updatedAt: fmt.ymdhm(ts(6, 16, 0)),
    },
    {
      id: 'plot_3',
      name: '河滩试验园',
      varietyKey: 'gala',
      varietyName: '嘎啦',
      treeAge: 5,
      areaMu: 5,
      treeCount: 180,
      regionKey: 'yantai',
      regionName: config.getRegion('yantai').name,
      lat: 37.3123,
      lon: 120.8711,
      city: '烟台市',
      district: '栖霞市',
      address: '山东省烟台市栖霞市庄园街道河滩村',
      note: '早熟品种试验，滴灌条件好',
      createdAt: fmt.ymdhm(ts(300, 9, 0)),
      updatedAt: fmt.ymdhm(ts(35, 17, 0)),
    },
  ];
}

function buildActivities() {
  const items = [
    ['act_1', 'plot_1', 'prune', '冬季修剪', 3, '疏除过密枝与病枝，调整树形'],
    ['act_2', 'plot_1', 'fertilize', '秋施基肥', 12, '有机肥 3 方/亩 + 复合肥 40 kg/亩'],
    ['act_3', 'plot_1', 'spray', '喷石硫合剂', 20, '清园药剂，叶面均匀喷雾'],
    ['act_4', 'plot_2', 'other', '清园', 8, '清理病果、落果与枯枝'],
    ['act_5', 'plot_2', 'irrigate', '冬灌', 15, '封冻前浇一次透水'],
    ['act_6', 'plot_3', 'other', '疏果', 40, '按 20~25 cm 留一个果'],
    ['act_7', 'plot_3', 'harvest', '采收', 35, '嘎啦采收，分级装筐'],
    ['act_8', 'plot_1', 'other', '记录复检', 2, '使用果识拍照记录成熟度'],
  ];
  return items.map((r) => ({
    id: r[0],
    plotId: r[1],
    type: r[2],
    typeName: typeName(r[2]),
    title: r[3],
    date: fmt.ymd(ts(r[4], 10, 0)),
    note: r[5],
    createdAt: fmt.ymdhm(ts(r[4], 10, 0)),
  }));
}

function buildRecords(plots) {
  const now = new Date();
  const plan = [
    { key: 'orchard_ripe', plot: plots[0], daysAgo: 2, hh: 9, mm: 20, source: 'camera' },
    { key: 'orchard_mixed', plot: plots[1], daysAgo: 6, hh: 15, mm: 40, source: 'camera' },
    { key: 'orchard_mid', plot: plots[0], daysAgo: 18, hh: 10, mm: 5, source: 'album' },
    { key: 'orchard_green', plot: plots[2], daysAgo: 35, hh: 16, mm: 20, source: 'album' },
  ];
  return plan.map((p, idx) => {
    const d = new Date(now.getTime() - p.daysAgo * 86400000);
    d.setHours(p.hh, p.mm, 0, 0);
    const sample = demo[p.key];
    const counts = sample.counts;
    const total = sample.total;
    const ratios = {
      unripe: total ? counts.unripe / total : 0,
      mature: total ? counts.mature / total : 0,
      overripe: total ? counts.overripe / total : 0,
    };
    const weather = buildWeather(p.plot.regionKey, d);
    const market = buildMarket(p.plot.regionKey, p.plot.varietyKey, d);
    const advice = decision.buildDetectionAdvice(
      { counts: counts, total: total, ratios: ratios },
      { weather: weather, market: market, plot: p.plot, engine: 'demo', now: d }
    );
    return {
      id: 'rec_demo_' + (idx + 1),
      plotId: p.plot.id,
      plotName: p.plot.name,
      varietyKey: p.plot.varietyKey,
      varietyName: p.plot.varietyName,
      regionKey: p.plot.regionKey,
      createdAt: fmt.ymdhm(d),
      createdAtTs: d.getTime(),
      image: sample.image,
      imageWidth: sample.width,
      imageHeight: sample.height,
      source: p.source,
      engine: 'demo',
      engineLabel: '演示数据',
      counts: counts,
      total: total,
      ratios: ratios,
      yieldKg: Math.round(total * (config.AVG_APPLE_WEIGHT_G / 1000) * 10) / 10,
      avgWeightG: config.AVG_APPLE_WEIGHT_G,
      advice: advice,
      detections: sample.detections,
      elapsedMs: 620,
      samplingArea: idx === 0 ? '坡顶区' : '',
      isDemo: true,
    };
  });
}

// 默认昵称与旧默认值迁移：旧版内置默认昵称不是用户自定义，统一迁移为「果农」；
// 自定义昵称保持不动。仅做一次兼容处理，不升级 SEED_VERSION、不清空用户数据。
const DEFAULT_NICKNAME = '果农';
const LEGACY_DEFAULT_NICKNAME = '栖霞果农';

function buildSettings() {
  const sub = {};
  config.SUBSCRIBE.items.forEach((it) => {
    sub[it.key] = !!it.defaultOn;
  });
  return {
    regionKey: config.DEFAULT_REGION,
    varietyKey: config.DEFAULT_VARIETY,
    nickname: DEFAULT_NICKNAME,
    activePlotId: 'plot_1',
    subscription: sub,
    subscribedAt: '',
    apiBaseOverride: '',
  };
}

/**
 * 旧数据兼容：把旧默认昵称 / 空昵称迁移为「果农」。
 * 用户自定义昵称一律保留；无变化时不写存储。
 * @param {Object} settings
 * @returns {boolean} 是否发生了迁移
 */
function migrateSettings(settings) {
  if (!settings || typeof settings !== 'object') return false;
  const nick = settings.nickname;
  const needMigrate = nick === LEGACY_DEFAULT_NICKNAME || nick === undefined || nick === null || nick === '';
  if (!needMigrate) return false;
  settings.nickname = DEFAULT_NICKNAME;
  storage.set('settings', settings);
  return true;
}

function ensure() {
  const version = storage.get('seedVersion', 0);
  if (version === config.SEED_VERSION && storage.get('plots', null)) {
    const existing = storage.get('settings', null);
    if (!existing) storage.set('settings', buildSettings());
    else migrateSettings(existing);
    return false;
  }
  const plots = buildPlots();
  storage.set('plots', plots);
  storage.set('activities', buildActivities());
  storage.set('records', buildRecords(plots));
  storage.set('settings', buildSettings());
  storage.set('agentHistory', []);
  storage.set('seedVersion', config.SEED_VERSION);
  return true;
}

/** 订阅默认值（与 buildSettings 保持一致） */
function defaultSubscription() {
  const sub = {};
  config.SUBSCRIBE.items.forEach((it) => {
    sub[it.key] = !!it.defaultOn;
  });
  return sub;
}

/** 昵称旧默认值迁移：旧默认/空昵称 →「果农」，自定义昵称保留 */
function normalizeNickname(nick) {
  if (nick === LEGACY_DEFAULT_NICKNAME || nick === undefined || nick === null || nick === '') return DEFAULT_NICKNAME;
  return nick;
}

/**
 * 应用设置（新用户默认 + 保留已有设备/用户偏好）
 * 与 buildSettings（示例种子，activePlotId='plot_1'）不同：新用户 activePlotId 为空。
 * @param {Object} [existing] 已有 settings
 */
function buildAppSettings(existing) {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};
  const sub = defaultSubscription();
  if (base.subscription && typeof base.subscription === 'object' && !Array.isArray(base.subscription)) {
    Object.keys(base.subscription).forEach((k) => {
      sub[k] = !!base.subscription[k];
    });
  }
  return Object.assign({}, base, {
    regionKey: base.regionKey || config.DEFAULT_REGION,
    varietyKey: base.varietyKey || config.DEFAULT_VARIETY,
    nickname: normalizeNickname(base.nickname),
    activePlotId: base.activePlotId || '',
    subscription: sub,
    subscribedAt: base.subscribedAt || '',
    apiBaseOverride: base.apiBaseOverride || '',
  });
}

/** activePlotId 有效则保留；指向已删/示例地块时回退到第一块自建地，没有则置空 */
function resolveActivePlotId(current, plots) {
  const list = Array.isArray(plots) ? plots : [];
  const id = String(current || '');
  if (id && list.some((p) => p && p.id === id)) return id;
  return list.length && list[0] ? list[0].id : '';
}

function writeIfMissingArray(key, raw, fallback) {
  if (Array.isArray(raw)) return false;
  storage.set(key, fallback || []);
  return true;
}

/**
 * 应用启动初始化 / 迁移（新用户空数据，绝不写入示例数据）
 * - 新装：plots=[]、records=[]、activities=[]；settings 默认 activePlotId=''、昵称「果农」、默认参考产区。
 * - 旧版示例数据迁移：仅删示例（plot_1..3 / rec_demo_* / act_1..8）以及指向示例地块的记录与活动；
 *   用户自建地块/记录/农事/设备偏好（fontScale、语音、订阅等）全部保留；旧默认昵称迁移为「果农」。
 * - activePlotId 指向已删/示例地块 → 回退第一块自建地（没有则置空）。
 * - 写 seedAppVersion=5 与 seedVersion 兼容标记（避免旧逻辑 ensure() 再次写入示例数据）。
 * @returns {boolean} 是否执行了初始化/迁移或修复
 */
function ensureApp() {
  const appVersion = Number(storage.get('seedAppVersion', 0)) || APP_VERSION - 1;
  const rawPlots = storage.get('plots', null);
  const rawRecords = storage.get('records', null);
  const rawActivities = storage.get('activities', null);
  const rawSettings = storage.get('settings', null);
  const rawHistory = storage.get('agentHistory', null);
  const legacyVersion = Number(storage.get('seedVersion', 0)) || 0;
  const firstRun = appVersion !== APP_VERSION;
  let changed = false;

  if (firstRun) {
    // 1) 只剔除示例 id 与指向示例地块的数据，保留用户自建内容
    const srcPlots = Array.isArray(rawPlots) ? rawPlots : [];
    const srcRecords = Array.isArray(rawRecords) ? rawRecords : [];
    const srcActivities = Array.isArray(rawActivities) ? rawActivities : [];
    const plots = srcPlots.filter((p) => p && !isDemoPlotId(p.id));
    const records = srcRecords.filter((r) => r && !isDemoRecordId(r.id) && !(r.plotId && isDemoPlotId(r.plotId)));
    const activities = srcActivities.filter((a) => a && !isDemoActivityId(a.id) && !(a.plotId && isDemoPlotId(a.plotId)));

    if (!Array.isArray(rawPlots) || plots.length !== srcPlots.length) {
      storage.set('plots', plots);
      changed = true;
    }
    if (!Array.isArray(rawRecords) || records.length !== srcRecords.length) {
      storage.set('records', records);
      changed = true;
    }
    if (!Array.isArray(rawActivities) || activities.length !== srcActivities.length) {
      storage.set('activities', activities);
      changed = true;
    }

    // 2) 设置：新装默认；旧数据保留偏好并做昵称/当前地块迁移
    const settings = buildAppSettings(rawSettings);
    settings.activePlotId = resolveActivePlotId(settings.activePlotId, plots);
    const sameSettings =
      rawSettings && typeof rawSettings === 'object' && !Array.isArray(rawSettings) && JSON.stringify(settings) === JSON.stringify(rawSettings);
    if (!sameSettings) {
      storage.set('settings', settings);
      changed = true;
    }

    // 3) 对话历史：保留已有；缺失时补空数组
    if (writeIfMissingArray('agentHistory', rawHistory)) changed = true;

    // 4) 版本标记：seedAppVersion=5；seedVersion 写兼容标记，阻止旧 ensure() 再次写入示例
    if (legacyVersion !== config.SEED_VERSION) {
      storage.set('seedVersion', config.SEED_VERSION);
      changed = true;
    }
    storage.set('seedAppVersion', APP_VERSION);
    return true;
  }

  // 已初始化过：只保证结构完整/偏好迁移，不改写用户数据
  if (writeIfMissingArray('plots', rawPlots)) changed = true;
  if (writeIfMissingArray('records', rawRecords)) changed = true;
  if (writeIfMissingArray('activities', rawActivities)) changed = true;
  if (writeIfMissingArray('agentHistory', rawHistory)) changed = true;
  const plotsNow = Array.isArray(rawPlots) ? rawPlots : [];
  const settingsNow = buildAppSettings(rawSettings);
  settingsNow.activePlotId = resolveActivePlotId(settingsNow.activePlotId, plotsNow);
  const sameNow =
    rawSettings && typeof rawSettings === 'object' && !Array.isArray(rawSettings) && JSON.stringify(settingsNow) === JSON.stringify(rawSettings);
  if (!sameNow) {
    storage.set('settings', settingsNow);
    changed = true;
  }
  if (legacyVersion !== config.SEED_VERSION) {
    storage.set('seedVersion', config.SEED_VERSION);
    changed = true;
  }
  return changed;
}

/** 清空本机数据并初始化为空用户状态（保留示例只读内容，示例由 buildDemo() 提供） */
function reset() {
  storage.clearAll();
  return ensureApp();
}

/** reset() 同义别名（我的页「清空本机数据」调用） */
function resetApp() {
  return reset();
}

/** 清空并写入示例数据（测试用；示例记录只读展示仍走 buildDemo()） */
function resetDemo() {
  storage.clearAll();
  return ensure();
}

/**
 * 只读示例数据（不写存储、不进入用户统计/同步）
 * @returns {{plots:Array, records:Array, activities:Array}}
 */
function buildDemo() {
  const plots = buildPlots();
  return {
    plots: plots,
    records: buildRecords(plots),
    activities: buildActivities(),
  };
}

module.exports = {
  ACTIVITY_TYPES,
  DEFAULT_NICKNAME,
  LEGACY_DEFAULT_NICKNAME,
  APP_VERSION,
  DEMO_IDS,
  typeName,
  isDemoPlotId,
  isDemoRecordId,
  isDemoActivityId,
  ensure,
  ensureApp,
  reset,
  resetApp,
  resetDemo,
  buildDemo,
  buildSettings,
  buildAppSettings,
  migrateSettings,
};
