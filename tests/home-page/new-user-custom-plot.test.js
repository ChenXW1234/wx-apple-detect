// tests/home-page/new-user-custom-plot.test.js — 第六轮：新用户空数据 + 自定义地块（统一地点/我的位置）
// 运行：node tests/home-page/new-user-custom-plot.test.js
// 说明：使用自造 mock 地块 / 记录 / 天气 / 行情 + mock location（不调用 seed.ensure），覆盖：
//   A. 纯 viewModel：空用户、自定义地块（location 来自地块 source:'plot' / 参考产区 / GPS）、
//      「不把参考产区当真实地址」、行情「我的位置（就近参考）」与就近参考价；
//   B. 页面级（mock storage + location mock）：空用户、自定义地块、旧地块坐标不覆盖天气、
//      切换 18 产区不改 location、重进页面跟随统一地点。
const assert = require('assert');
const path = require('path');

const MP = path.join(__dirname, '..', '..', 'miniprogram');
const config = require(path.join(MP, 'config/index'));
const storage = require(path.join(MP, 'utils/storage'));
const loader = require(path.join(MP, 'pages/home/loader'));
const vm = require(path.join(MP, 'pages/home/viewmodel'));
const { createLocationMock, noneLocation, regionLocation, gpsLocation, plotLocation } = require('./location-mock');

const NOW = new Date('2026-12-15T09:00:00+08:00');
let passed = 0;

function ok(name, fn) {
  fn();
  passed += 1;
  process.stdout.write('[ok] ' + name + '\n');
}

async function okAsync(name, fn) {
  await fn();
  passed += 1;
  process.stdout.write('[ok] ' + name + '\n');
}

function tick(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms || 60));
}

function assertNoBad(obj, label) {
  const dump = JSON.stringify(obj);
  assert.ok(dump.indexOf('NaN') === -1, label + ' 出现 NaN');
  assert.ok(dump.indexOf('undefined') === -1, label + ' 出现 undefined');
}

function assertNoMarketWords(obj, label) {
  const dump = JSON.stringify(obj);
  ['行情', '元/斤', '销售时机', '批发价'].forEach((w) => {
    assert.ok(dump.indexOf(w) === -1, label + ' 不应出现「' + w + '」');
  });
}

/* ---------------- mock 数据（不依赖 seed） ---------------- */
const PLOT_CUSTOM = {
  id: 'plot_custom',
  name: '小院苹果树',
  varietyKey: 'gala',
  varietyName: '嘎啦',
  regionKey: 'linyi', // 就近参考产区（山西 · 运城临猗）
  regionName: '山东省济南市长清区', // 地块真实地区
  regionSource: 'nearest',
  lat: 36.55,
  lon: 117.12,
  address: '山东省济南市长清区张夏街道',
  city: '济南市',
  createdAt: '2026-12-10 09:00',
  updatedAt: '2026-12-15 09:00',
};

// 旧地块（烟台坐标），用于验证「定位优先、旧地块坐标不覆盖天气」
const PLOT_OLD = {
  id: 'plot_old',
  name: '东坡 3 号园',
  varietyKey: 'fuji',
  varietyName: '红富士',
  regionKey: 'yantai',
  regionName: '山东 · 烟台栖霞',
  lat: 37.3052,
  lon: 120.8421,
  address: '山东省烟台市栖霞市苏家店镇',
  city: '烟台市',
  createdAt: '2026-10-02 09:00',
  updatedAt: '2026-12-14 09:00',
};

const RECORD_CUSTOM = {
  id: 'rec_custom',
  plotId: 'plot_custom',
  plotName: '小院苹果树',
  varietyKey: 'gala',
  varietyName: '嘎啦',
  regionKey: 'linyi',
  createdAt: '2026-12-15 08:30',
  createdAtTs: NOW.getTime() - 3600000,
  counts: { unripe: 3, mature: 12, overripe: 2 },
  total: 17,
  ratios: { unripe: 3 / 17, mature: 12 / 17, overripe: 2 / 17 },
  advice: { title: '建议 3 天内采第一批' },
  engine: 'demo',
};

function mockWeather(regionKey) {
  const region = config.getRegion(regionKey);
  const daily = [];
  for (let i = 0; i < 7; i++) {
    daily.push({
      date: '2026-12-' + (15 + i),
      weekday: '周' + '一二三四五六日'[i],
      dateLabel: i === 0 ? '今天' : '12/' + (15 + i),
      text: i === 1 ? '多云' : '晴',
      icon: i === 1 ? 'cloudy' : 'sunny',
      tempMin: -1 + i,
      tempMax: 7 + i,
      rainProb: 10,
      rainMm: 0,
      windDir: '北风',
      windLevel: 3,
      frostRisk: i === 0,
    });
  }
  return {
    regionKey: region.key,
    regionName: region.name,
    updatedAt: '12-15 09:00',
    source: 'fixture',
    sourceLabel: '示例数据',
    now: {
      temp: 5,
      feelsLike: 3,
      text: '晴',
      icon: 'sunny',
      humidity: 55,
      precip: 0,
      pressure: 1020,
      vis: 15,
      windDir: '北风',
      windLevel: 3,
      windSpeed: 10,
      obsTime: '12-15 08:50',
    },
    daily: daily,
    alerts: [],
    location: {
      name: region.district || region.short || region.name,
      lat: region.lat,
      lon: region.lon,
      city: region.city || '',
      adcode: region.adcode || '',
    },
    integration: { backend: false, weather: 'unavailable', reason: '' },
  };
}

function mockMarket(regionKey, varietyKey, overrides) {
  const region = config.getRegion(regionKey);
  const variety = config.getVariety(varietyKey);
  const history = [];
  const forecast = [];
  for (let i = 0; i < 14; i++) history.push({ date: '12-' + String(i + 1).padStart(2, '0'), price: 3.5 + i * 0.01 });
  for (let i = 0; i < 7; i++) forecast.push({ date: '12-' + String(i + 16).padStart(2, '0'), price: 3.7 + i * 0.01 });
  const base = {
    regionKey: region.key,
    regionName: region.name,
    varietyKey: variety.key,
    varietyName: variety.name,
    marketName: region.market || '批发市场',
    unit: '元/斤',
    current: 3.65,
    changePct: 1.2,
    changeAmount: 0.04,
    updatedAt: '12-15 09:00',
    source: '示例行情数据',
    history: history,
    forecast: forecast,
    summary: { weekAvg: 3.6, weekHigh: 3.7, weekLow: 3.5, momPct: 1.5 },
    markets: [
      { name: '本地批发市场', price: 3.65, tag: '本地批发' },
      { name: '产地收购点', price: 3.47, tag: '产地收购' },
      { name: '冷库出库价', price: 3.87, tag: '冷库出库' },
    ],
  };
  return Object.assign(base, overrides || {});
}

const yantaiIndex = config.REGIONS.findIndex((r) => r.key === 'yantai');
const linyiIndex = config.REGIONS.findIndex((r) => r.key === 'linyi');
const luochuanIndex = config.REGIONS.findIndex((r) => r.key === 'luochuan');

/* ======================================================================
 * A. 纯 viewModel（不依赖 storage / seed / 真实定位）
 * ==================================================================== */

ok('空用户 VM：未选择位置→「选择位置」，天气按参考产区，无地块/无记录不伪造数据，决策引导先建地块', () => {
  const weather = mockWeather('luochuan');
  const home = vm.buildHomeVM({
    regionKey: 'luochuan',
    weather: weather,
    records: [],
    plots: [],
    activePlot: null,
    location: noneLocation(),
    now: NOW,
  });
  assert.strictEqual(home.locationView.source, 'none');
  assert.strictEqual(home.locationView.isNone, true);
  assert.strictEqual(home.locationView.title, '选择位置');
  assert.strictEqual(home.locationView.badge, '');
  assert.strictEqual(home.locationView.hasCoord, false);
  assert.strictEqual(home.locationView.regionKey, 'luochuan', 'none 用 regionKey 参考产区兜底');
  assert.strictEqual(home.region.key, 'luochuan');
  assert.strictEqual(home.hasPlots, false);
  assert.strictEqual(home.hasRecords, false);
  assert.strictEqual(home.activePlot, null);
  assert.strictEqual(home.plots.list.length, 0);
  assert.strictEqual(home.plots.summary.countText, '0');
  assert.strictEqual(home.decision.hasRecord, false);
  assert.strictEqual(home.decision.emptyKind, 'no-plot');
  assert.strictEqual(home.decision.title, '先建地块，再拍照识别');
  assert.strictEqual(home.decision.levelLabel, '待建地块');
  assert.deepStrictEqual(home.decision.chips.map((c) => c.label), ['识别', '天气']);
  assert.strictEqual(home.decision.chips[0].value, '暂无地块与记录');
  assert.ok(home.decision.summary.indexOf('还没有地块和识别记录') >= 0);
  assert.ok(home.decision.summary.indexOf('行情') === -1 && home.decision.summary.indexOf('价格') === -1);
  // 天气仍可用：按参考产区
  assert.ok(home.weather);
  assert.strictEqual(home.weather.days.length, 7);
  assert.strictEqual(home.weather.location.positionLabel, '按参考产区');
  assert.strictEqual(home.weather.location.line, '陕西 · 延安洛川');
  assert.strictEqual(home.weather.location.fromCoord, false);
  assert.strictEqual(home.weather.location.isNone, true);
  assert.strictEqual(home.weather.location.plotName, '');
  // 今日提示空态
  assert.ok(home.dailyTip);
  assert.ok(home.dailyTip.items[0].text.indexOf('还没有识别记录') >= 0, home.dailyTip.items[0].text);
  assert.ok(home.dailyTip.voiceText.length > 0);
  assertNoMarketWords(home.dailyTip, '今日提示');
  // 宫格 / 无行情 / 无假数据
  assert.strictEqual(home.quickLinks.length, 6);
  assert.strictEqual(home.quickLinks.filter((q) => q.key === 'agent')[0].label, 'Appily 农事助手');
  assert.strictEqual(home.price, undefined);
  assert.strictEqual(home.footer.priceSource, undefined);
  assert.ok(home.footer.weatherSource.length > 0);
  assertNoBad(home, '空用户首页');
});

ok('空用户 VM 行情：首项仍是「我的位置（就近参考）」，按参考产区取价并标注', () => {
  const view = vm.buildMarketVM({
    regionKey: 'luochuan',
    varietyKey: 'fuji',
    market: mockMarket('luochuan', 'fuji'),
    location: noneLocation(),
    regionMode: 'location',
  });
  assert.strictEqual(view.regionNames.length, config.REGIONS.length + 1);
  assert.strictEqual(view.regionNames[0], '我的位置（就近参考）');
  assert.strictEqual(view.regionOptions[0].kind, 'location');
  assert.strictEqual(view.regionOptions[0].sub, '陕西 · 延安洛川');
  assert.strictEqual(view.regionOptions[1].kind, 'region');
  assert.strictEqual(view.regionOptions[1].key, config.REGIONS[0].key);
  assert.strictEqual(view.regionMode, 'location');
  assert.strictEqual(view.regionIndex, 0);
  assert.strictEqual(view.regionTitle, '我的位置（就近参考）');
  assert.strictEqual(view.region.key, 'luochuan');
  assert.strictEqual(view.locationLabel, '陕西 · 延安洛川');
  assert.strictEqual(view.price.regionName, '陕西 · 延安洛川');
  assert.strictEqual(view.referenceBadge, '就近参考价');
  assert.strictEqual(view.referenceHint, '当前按参考产区 陕西 · 延安洛川 的行情展示，价格仅供参考');
  assert.strictEqual(view.locationView.isNone, true);
  assert.strictEqual(view.locationView.badge, '');
  assert.strictEqual(view.price.forecastRows.length, 7);
  assert.strictEqual('weather' in view, false);
  assertNoBad(view, '空用户行情');
});

ok('自定义地块（nearest）：location 来自地块 → 真实地址/坐标、当前地块位置徽标，行情我的位置', () => {
  const loc = plotLocation(); // 模拟 location.setFromPlot / 历史地块回退
  const home = vm.buildHomeVM({
    regionKey: 'linyi',
    weather: mockWeather('linyi'),
    records: [RECORD_CUSTOM],
    plots: [PLOT_CUSTOM],
    activePlot: PLOT_CUSTOM,
    location: loc,
    now: NOW,
  });
  // 地点：来自地块的真实地址与坐标（不显示参考产区当地址）
  assert.strictEqual(home.locationView.badge, '当前地块位置');
  assert.strictEqual(home.locationView.badgeClass, 'plot');
  assert.strictEqual(home.locationView.title, '山东省济南市长清区张夏街道');
  assert.strictEqual(home.locationView.hasCoord, true);
  assert.strictEqual(home.locationView.source, 'plot');
  assert.strictEqual(home.locationView.coordText, '36.5500, 117.1200');
  assert.strictEqual(home.locationView.regionKey, 'linyi');
  assert.strictEqual(home.locationView.locateLabel, '使用当前定位');
  // 天气以 location 为准
  assert.strictEqual(home.weather.location.fromPlot, true);
  assert.strictEqual(home.weather.location.positionLabel, '当前地块位置');
  assert.strictEqual(home.weather.location.line, '山东省济南市长清区张夏街道');
  assert.strictEqual(home.weather.location.coordText, '36.5500, 117.1200');
  assert.ok(home.weather.location.line.indexOf('临猗') === -1, '不把参考产区当真实地址');
  // 当前地块标签保留
  assert.ok(home.activePlot);
  assert.strictEqual(home.activePlot.id, 'plot_custom');
  assert.strictEqual(home.activePlot.name, '小院苹果树');
  assert.strictEqual(home.activePlot.isNearest, true);
  assert.strictEqual(home.activePlot.addressText, '山东省济南市长清区张夏街道');
  // 决策用该参考产区的记录，不展示行情
  assert.strictEqual(home.decision.hasRecord, true);
  assert.strictEqual(home.decision.emptyKind, undefined);
  assert.deepStrictEqual(home.decision.chips.map((c) => c.label), ['适熟', '天气']);
  assert.strictEqual(home.decision.chips[0].value, '70.6%');
  assert.ok(home.decision.recordLine.indexOf('小院苹果树') === 0);
  assertNoMarketWords(home.decision, '决策卡');
  assert.strictEqual(home.plots.list[0].addressText, '山东省济南市长清区张夏街道');
  assert.strictEqual(home.region.key, 'linyi');
  assert.strictEqual(home.regionIndex, linyiIndex);
  assertNoMarketWords(home.dailyTip, '今日提示');
  assertNoBad(home, '自定义地块首页');

  // 行情：我的位置（就近参考）→ 地块地址，价格按 linyi 参考产区
  const view = vm.buildMarketVM({
    regionKey: 'linyi',
    varietyKey: 'gala',
    market: mockMarket('linyi', 'gala', { varietyName: '嘎啦' }),
    location: loc,
    regionMode: 'location',
  });
  assert.strictEqual(view.regionNames[0], '我的位置（就近参考）');
  assert.strictEqual(view.regionOptions[0].kind, 'location');
  assert.strictEqual(view.regionOptions[0].sub, '山东省济南市长清区张夏街道');
  assert.strictEqual(view.regionIndex, 0);
  assert.strictEqual(view.regionMode, 'location');
  assert.strictEqual(view.region.key, 'linyi');
  assert.strictEqual(view.price.regionName, '山西 · 运城临猗');
  assert.strictEqual(view.price.varietyName, '嘎啦');
  assert.strictEqual(view.locationLabel, '山东省济南市长清区张夏街道');
  assert.strictEqual(view.referenceBadge, '就近参考价');
  assert.strictEqual(
    view.referenceHint,
    '我的位置（山东省济南市长清区张夏街道）按就近参考产区 山西 · 运城临猗 的行情估算，价格仅供参考'
  );
  assert.strictEqual(view.locationView.badge, '当前地块位置');
  assert.strictEqual(view.price.forecastRows.length, 7);
  assertNoBad(view, '自定义地块行情');
});

ok('不把参考产区当真实地址：地块 location 只有参考产区名 + 坐标时，地点回退坐标文本', () => {
  const refNameOnly = plotLocation({
    address: '',
    city: '',
    regionName: '山西 · 运城临猗', // 参考产区名（不是真实地址）
    regionKey: 'linyi',
    source: 'plot',
  });
  const home = vm.buildHomeVM({
    regionKey: 'linyi',
    weather: mockWeather('linyi'),
    records: [],
    plots: [PLOT_CUSTOM],
    activePlot: PLOT_CUSTOM,
    location: refNameOnly,
    now: NOW,
  });
  assert.strictEqual(home.locationView.title, '坐标 36.5500, 117.1200', '不应把参考产区名当地址');
  assert.strictEqual(home.locationView.badge, '当前地块位置');
  assert.strictEqual(home.weather.location.line, '坐标 36.5500, 117.1200');
  assert.ok(home.weather.location.line.indexOf('临猗') === -1);
  // 行情标签同理，但参考说明仍指出就近参考产区
  const view = vm.buildMarketVM({
    regionKey: 'linyi',
    varietyKey: 'fuji',
    market: mockMarket('linyi', 'fuji'),
    location: refNameOnly,
    regionMode: 'location',
  });
  assert.strictEqual(view.locationLabel, '坐标 36.5500, 117.1200');
  assert.strictEqual(view.regionOptions[0].sub, '坐标 36.5500, 117.1200');
  assert.ok(view.referenceHint.indexOf('坐标 36.5500, 117.1200') >= 0);
  assert.ok(view.referenceHint.indexOf('就近参考产区 山西 · 运城临猗') >= 0);
  assert.ok(view.referenceHint.indexOf('临猗）') === -1, '不应把参考产区写成位置标签');
});

ok('预设参考产区（region）：无真实坐标按参考产区并标注，行情说明按参考产区', () => {
  const loc = regionLocation('linyi');
  const home = vm.buildHomeVM({
    regionKey: 'linyi',
    weather: mockWeather('linyi'),
    records: [],
    plots: [PLOT_CUSTOM],
    activePlot: PLOT_CUSTOM,
    location: loc,
    now: NOW,
  });
  assert.strictEqual(home.locationView.source, 'region');
  assert.strictEqual(home.locationView.badge, '参考产区');
  assert.strictEqual(home.locationView.title, '参考位置：山西 · 运城临猗');
  assert.strictEqual(home.locationView.hasCoord, false);
  assert.strictEqual(home.weather.location.positionLabel, '按参考产区');
  assert.strictEqual(home.weather.location.line, '山西 · 运城临猗');
  assert.strictEqual(home.weather.location.fromCoord, false);
  // 有地块但该参考产区无记录 → 引导识别
  assert.strictEqual(home.decision.emptyKind, 'no-record');
  assert.ok(home.decision.title.indexOf('先拍一张照片') === 0, '有地块无记录应引导识别');
  const view = vm.buildMarketVM({
    regionKey: 'linyi',
    varietyKey: 'fuji',
    market: mockMarket('linyi', 'fuji'),
    location: loc,
    regionMode: 'location',
  });
  assert.strictEqual(view.regionMode, 'location');
  assert.strictEqual(view.regionIndex, 0);
  assert.strictEqual(view.referenceBadge, '就近参考价');
  assert.strictEqual(view.referenceHint, '当前按参考产区 山西 · 运城临猗 的行情展示，价格仅供参考');
  assert.strictEqual(view.regionOptions[0].sub, '山西 · 运城临猗');
  assertNoBad(home, '预设参考产区首页');
});

/* ======================================================================
 * B. 页面级（mock storage + mock location，不依赖 seed）
 * ==================================================================== */
const pageDefs = {};

function loadPageDef(name) {
  if (pageDefs[name]) return pageDefs[name];
  const abs = path.join(MP, 'pages', name, 'index.js');
  delete require.cache[require.resolve(abs)];
  let def = null;
  global.Page = (cfg) => {
    def = cfg;
  };
  require(abs);
  assert.ok(def, name + ' 页面未调用 Page()');
  pageDefs[name] = def;
  return def;
}

function instantiate(def) {
  const page = { data: JSON.parse(JSON.stringify(def.data || {})) };
  Object.keys(def).forEach((k) => {
    if (k !== 'data') page[k] = def[k];
  });
  page.setData = function (patch, cb) {
    Object.keys(patch || {}).forEach((k) => {
      page.data[k] = patch[k];
    });
    if (typeof cb === 'function') setTimeout(cb, 0);
  };
  page.getTabBar = function () {
    return null;
  };
  return page;
}

(async function main() {
  const homeDef = loadPageDef('home');
  const marketDef = loadPageDef('market');

  // ---------- 空用户：无 plots/records；location = none（未选择位置）；定位提示被拒绝也保持 none ----------
  storage.clearAll();
  storage.set('settings', { regionKey: 'luochuan', activePlotId: '', nickname: '果农' });
  const emptyLoc = createLocationMock(noneLocation());
  emptyLoc.__setPromptResult('deny'); // 用户拒绝定位
  loader.__setLocationService(emptyLoc);

  await okAsync('页面级·空用户：首页不崩、天气按参考产区、决策引导建地块（拒绝定位保持当前）', async () => {
    const home = instantiate(homeDef);
    home.onLoad();
    home.onShow();
    await tick(130);
    assert.strictEqual(home.data.loading, false);
    assert.strictEqual(home.data.ready, true);
    assert.strictEqual(emptyLoc.__spy.ensurePrompt.length, 1, '首次 onShow 应询问一次定位');
    assert.strictEqual(home.data.region.key, 'luochuan');
    assert.strictEqual(home.data.regionIndex, luochuanIndex);
    assert.strictEqual(home.data.activePlot, null);
    assert.strictEqual(home.data.hasPlots, false);
    assert.ok(home.data.weather, '空用户仍应有天气');
    assert.strictEqual(home.data.locationView.source, 'none');
    assert.strictEqual(home.data.locationView.isNone, true);
    assert.strictEqual(home.data.locationView.title, '选择位置');
    assert.strictEqual(home.data.locationView.badge, '');
    assert.strictEqual(home.data.weather.location.positionLabel, '按参考产区');
    assert.strictEqual(home.data.weather.location.line, '陕西 · 延安洛川');
    assert.strictEqual(home.data.weather.location.fromCoord, false);
    assert.strictEqual(home.data.decision.hasRecord, false);
    assert.strictEqual(home.data.decision.emptyKind, 'no-plot');
    assert.strictEqual(home.data.decision.title, '先建地块，再拍照识别');
    assert.strictEqual(home.data.plots.list.length, 0);
    assert.strictEqual(home.data.plots.summary.countText, '0');
    assert.ok(home.data.dailyTip.items[0].text.indexOf('还没有识别记录') >= 0);
    assert.strictEqual(home.data.quickLinks.length, 6);
    assert.strictEqual(home.data.price, undefined);
  });

  await okAsync('页面级·空用户：行情首项「我的位置（就近参考）」按参考产区取价，18 产区可浏览', async () => {
    const market = instantiate(marketDef);
    market.onLoad();
    market.onShow();
    await tick(90);
    assert.strictEqual(market.data.regionMode, 'location');
    assert.strictEqual(market.data.regionIndex, 0);
    assert.strictEqual(market.data.regionNames.length, config.REGIONS.length + 1);
    assert.strictEqual(market.data.regionNames[0], '我的位置（就近参考）');
    assert.strictEqual(market.data.region.key, 'luochuan');
    assert.strictEqual(market.data.price.regionName, '陕西 · 延安洛川');
    assert.strictEqual(market.data.referenceBadge, '就近参考价');
    assert.strictEqual(market.data.referenceHint, '当前按参考产区 陕西 · 延安洛川 的行情展示，价格仅供参考');
    assert.strictEqual('weather' in market.data, false);
    assert.strictEqual('tab' in market.data, false);
    // 浏览产区：不改 location
    market.onRegionChange({ detail: { value: 1 + yantaiIndex } });
    await tick(70);
    assert.strictEqual(market.data.regionMode, 'region');
    assert.strictEqual(market.data.region.key, 'yantai');
    assert.strictEqual(market.data.referenceBadge, '');
    assert.strictEqual(emptyLoc.__spy.useRegion.length, 0, '行情浏览产区不改 location');
    assert.strictEqual(loader.loadCurrentLocation().regionKey, 'luochuan');
  });

  // ---------- 自定义地块：location 来自地块（source plot）；行情我的位置 ----------
  storage.clearAll();
  storage.set('plots', [PLOT_CUSTOM]);
  storage.set('records', [RECORD_CUSTOM]);
  storage.set('settings', { regionKey: 'luochuan', activePlotId: 'plot_custom', nickname: '果农' });
  const plotLocMock = createLocationMock(plotLocation());
  plotLocMock.__setPromptResult('deny'); // 不触发重新定位，保持地块位置
  loader.__setLocationService(plotLocMock);

  await okAsync('页面级·自定义地块：首页地点来自地块（真实地址/坐标），决策含记录，当前地块标签保留', async () => {
    const home = instantiate(homeDef);
    home.onLoad();
    home.onShow();
    await tick(130);
    assert.strictEqual(home.data.region.key, 'linyi');
    assert.strictEqual(home.data.regionIndex, linyiIndex);
    assert.strictEqual(home.data.locationView.badge, '当前地块位置');
    assert.strictEqual(home.data.locationView.title, '山东省济南市长清区张夏街道');
    assert.strictEqual(home.data.locationView.hasCoord, true);
    assert.strictEqual(home.data.weather.location.fromCoord, true);
    assert.strictEqual(home.data.weather.location.positionLabel, '当前地块位置');
    assert.strictEqual(home.data.weather.location.line, '山东省济南市长清区张夏街道');
    assert.strictEqual(home.data.weather.location.coordText, '36.5500, 117.1200');
    assert.ok(home.data.activePlot);
    assert.strictEqual(home.data.activePlot.id, 'plot_custom');
    assert.strictEqual(home.data.activePlot.name, '小院苹果树');
    assert.strictEqual(home.data.activePlot.addressText, '山东省济南市长清区张夏街道');
    assert.strictEqual(home.data.decision.hasRecord, true);
    assert.deepStrictEqual(home.data.decision.chips.map((c) => c.label), ['适熟', '天气']);
    assert.strictEqual(home.data.plots.list.length, 1);
    assert.strictEqual(home.data.price, undefined);
  });

  await okAsync('页面级·自定义地块：行情默认我的位置（就近参考）+ 就近参考价；浏览/切回不改 location', async () => {
    const market = instantiate(marketDef);
    market.onLoad();
    market.onShow();
    await tick(90);
    assert.strictEqual(market.data.regionMode, 'location');
    assert.strictEqual(market.data.regionIndex, 0);
    assert.strictEqual(market.data.regionNames[0], '我的位置（就近参考）');
    assert.strictEqual(market.data.regionOptions[0].sub, '山东省济南市长清区张夏街道');
    assert.strictEqual(market.data.region.key, 'linyi');
    assert.strictEqual(market.data.price.regionName, '山西 · 运城临猗');
    assert.strictEqual(market.data.referenceBadge, '就近参考价');
    assert.ok(market.data.referenceHint.indexOf('我的位置（山东省济南市长清区张夏街道）') === 0, market.data.referenceHint);
    assert.ok(market.data.referenceHint.indexOf('就近参考产区 山西 · 运城临猗') > 0);
    assert.strictEqual(market.data.plotLabel, undefined, '已统一为我的位置');

    // 品种切换仍保持我的位置
    market.onVarietyChange({ detail: { value: 1 } });
    await tick(70);
    assert.strictEqual(market.data.varietyName, '嘎啦');
    assert.strictEqual(market.data.regionMode, 'location');
    assert.strictEqual(market.data.referenceBadge, '就近参考价');

    // 浏览 18 产区：不改 location
    market.onRegionChange({ detail: { value: 1 + yantaiIndex } });
    await tick(70);
    assert.strictEqual(market.data.regionMode, 'region');
    assert.strictEqual(market.data.region.key, 'yantai');
    assert.strictEqual(market.data.referenceBadge, '');
    assert.strictEqual(market.data.referenceHint, '');
    assert.strictEqual(plotLocMock.__spy.useRegion.length, 0);
    assert.strictEqual(loader.loadCurrentLocation().regionKey, 'linyi');

    // 切回我的位置：按 location
    market.onRegionChange({ detail: { value: 0 } });
    await tick(70);
    assert.strictEqual(market.data.regionMode, 'location');
    assert.strictEqual(market.data.region.key, 'linyi');
    assert.strictEqual(market.data.price.regionName, '山西 · 运城临猗');
    assert.strictEqual(market.data.referenceBadge, '就近参考价');
    assert.strictEqual(market.data.varietyName, '嘎啦');
    assert.strictEqual(plotLocMock.__spy.useRegion.length, 0);
  });

  // ---------- 旧地块坐标不覆盖天气（定位优先）：活动地块在烟台，定位在济南 ----------
  storage.clearAll();
  storage.set('plots', [PLOT_OLD, PLOT_CUSTOM]);
  storage.set('records', [RECORD_CUSTOM]);
  storage.set('settings', { regionKey: 'yantai', activePlotId: 'plot_old', nickname: '果农' });
  const gpsMock = createLocationMock(gpsLocation());
  gpsMock.__setGps(gpsLocation());
  gpsMock.__setPromptResult('deny'); // 保持当前 gps 地点，不重新定位
  loader.__setLocationService(gpsMock);

  await okAsync('页面级·定位优先：活动地块有旧坐标也不覆盖天气（以 location 为准），当前地块标签仅显示名称', async () => {
    const home = instantiate(homeDef);
    home.onLoad();
    home.onShow();
    await tick(130);
    assert.strictEqual(home.data.region.key, 'linyi', '参考产区跟随定位（linyi），不是旧地块 yantai');
    assert.strictEqual(home.data.regionIndex, linyiIndex);
    assert.strictEqual(home.data.locationView.badge, '当前定位');
    assert.strictEqual(home.data.locationView.title, '山东省济南市长清区张夏街道');
    assert.strictEqual(home.data.weather.location.positionLabel, '当前定位');
    assert.strictEqual(home.data.weather.location.line, '山东省济南市长清区张夏街道');
    assert.strictEqual(home.data.weather.location.coordText, '36.5500, 117.1200', '天气用定位坐标，不用旧地块坐标');
    assert.ok(home.data.weather.location.line.indexOf('东坡 3 号园') === -1, '天气地点不用旧地块地址');
    // 当前地块标签保留旧地块名称/地址（仅标签）
    assert.ok(home.data.activePlot);
    assert.strictEqual(home.data.activePlot.id, 'plot_old');
    assert.strictEqual(home.data.activePlot.name, '东坡 3 号园');
    assert.strictEqual(home.data.activePlot.addressText, '山东省烟台市栖霞市苏家店镇');
    // 决策按定位参考产区（linyi）取记录
    assert.strictEqual(home.data.decision.hasRecord, true);
    assert.strictEqual(home.data.decision.chips[0].value, '70.6%');
    assert.strictEqual(home.data.plots.list.length, 2);

    // 行情默认我的位置 = 定位（linyi / 长清区）
    const market = instantiate(marketDef);
    market.onLoad();
    market.onShow();
    await tick(90);
    assert.strictEqual(market.data.regionMode, 'location');
    assert.strictEqual(market.data.regionIndex, 0);
    assert.strictEqual(market.data.region.key, 'linyi');
    assert.strictEqual(market.data.price.regionName, '山西 · 运城临猗');
    assert.strictEqual(market.data.regionOptions[0].sub, '山东省济南市长清区张夏街道');
    assert.strictEqual(market.data.referenceBadge, '就近参考价');
    assert.strictEqual(gpsMock.__spy.useRegion.length, 0);
  });

  await okAsync('页面级·重进：首页/行情页均跟随统一地点（定位），不沿用旧地块/上次浏览', async () => {
    const home2 = instantiate(homeDef);
    home2.onLoad();
    home2.onShow();
    await tick(120);
    assert.strictEqual(home2.data.region.key, 'linyi');
    assert.strictEqual(home2.data.locationView.badge, '当前定位');
    assert.strictEqual(home2.data.weather.location.coordText, '36.5500, 117.1200');

    const market2 = instantiate(marketDef);
    market2.onLoad();
    market2.onShow();
    await tick(90);
    assert.strictEqual(market2.data.regionMode, 'location');
    assert.strictEqual(market2.data.regionIndex, 0);
    assert.strictEqual(market2.data.region.key, 'linyi');
    assert.strictEqual(market2.data.referenceBadge, '就近参考价');
  });

  await okAsync('静态约束：不硬编码固定地区、行情页无天气、首页无行情、统一地点入口齐全', async () => {
    const fs = require('fs');
    const strip = (s) =>
      s
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
    const read = (f) => strip(fs.readFileSync(path.join(MP, f), 'utf8'));
    const homeJs = read('pages/home/index.js');
    const homeWxml = read('pages/home/index.wxml');
    const homeVmSrc = read('pages/home/viewmodel.js');
    const marketJs = read('pages/market/index.js');
    const marketWxml = read('pages/market/index.wxml');
    // 不硬编码固定地区冒充用户位置
    assert.ok(homeJs.indexOf('烟台') === -1 && homeWxml.indexOf('烟台') === -1, '首页不应硬编码烟台');
    assert.ok(marketJs.indexOf('烟台') === -1 && marketWxml.indexOf('烟台') === -1, '行情页不应硬编码烟台');
    // 首页：统一位置入口（点击进位置设置页 + 预设产区快捷 picker + 使用当前定位）
    assert.ok(homeJs.indexOf('ensureLocationPrompt') >= 0 && homeJs.indexOf('loadWeatherForLocation') >= 0);
    assert.ok(homeJs.indexOf('onRelocate') >= 0 && homeJs.indexOf('useRegion') >= 0);
    assert.ok(homeJs.indexOf('onOpenLocation') >= 0 && homeJs.indexOf('/pages/location/index') >= 0, '应能跳转位置设置页');
    assert.ok(homeWxml.indexOf('onRelocate') >= 0 && homeWxml.indexOf('locate-btn') >= 0);
    assert.ok(homeWxml.indexOf('onOpenLocation') >= 0 && homeWxml.indexOf('preset-picker') >= 0, '位置行可点进设置页且保留预设 picker');
    assert.ok(homeWxml.indexOf('locationView.badge') >= 0 && homeWxml.indexOf('locationView.title') >= 0);
    // 行情：我的位置 + 不改 location + 无天气
    assert.ok(homeVmSrc.indexOf('我的位置（就近参考）') >= 0);
    assert.ok(homeVmSrc.indexOf('参考位置：') >= 0, '预设参考产区标题应标「参考位置：」');
    assert.ok(homeVmSrc.indexOf('选择位置') >= 0, '未选择位置应显示「选择位置」');
    assert.ok(marketJs.indexOf('loadCurrentLocation') >= 0 && marketJs.indexOf('useRegion') === -1);
    assert.ok(marketJs.indexOf('loadWeather') === -1);
    assert.ok(marketWxml.indexOf('天气') === -1 && marketWxml.indexOf('weather') === -1);
    assert.ok(marketWxml.indexOf('referenceBadge') >= 0 && marketWxml.indexOf('referenceHint') >= 0);
    // 首页：无行情
    assert.ok(homeJs.indexOf('loadMarket') === -1);
    assert.ok(homeWxml.indexOf('行情') === -1 && homeWxml.indexOf('价格') === -1);
  });

  loader.__setLocationService(null);
  process.stdout.write('\n共 ' + passed + ' 组断言全部通过 ✓\n');
})().catch((e) => {
  process.stderr.write(String(e && e.stack ? e.stack : e) + '\n');
  process.exit(1);
});
