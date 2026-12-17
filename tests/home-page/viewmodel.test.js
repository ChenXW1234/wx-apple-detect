// tests/home-page/viewmodel.test.js — 纯 Node 单测（不需要 wx / 微信开发者工具）
// 用法：node tests/home-page/viewmodel.test.js
// 契约（第六轮统一地点）：首页 = 统一地点(location) + 天气 + 今日提示 + 农事决策 + 地块 + 宫格（无行情）；
//   行情页 = 纯价格（首项「我的位置（就近参考）」，数据源 = location；浏览 18 产区不改 location）。
const assert = require('assert');
const path = require('path');

const MP = path.join(__dirname, '..', '..', 'miniprogram');
const config = require(path.join(MP, 'config/index'));
const storage = require(path.join(MP, 'utils/storage'));
const seed = require(path.join(MP, 'data/seed'));
const weatherFixtures = require(path.join(MP, 'data/weather-fixtures'));
const priceFixtures = require(path.join(MP, 'data/price-fixtures'));
const vm = require(path.join(MP, 'pages/home/viewmodel'));

const NOW = new Date('2026-12-15T09:00:00+08:00');
let passed = 0;

function ok(name, fn) {
  fn();
  passed += 1;
  process.stdout.write('[ok] ' + name + '\n');
}

// 模拟后端返回的 Weather v2（source/sourceLabel/integration 与真实来源一致）
function asQweather(weather) {
  return Object.assign({}, weather, {
    source: 'qweather',
    sourceLabel: '和风天气',
    integration: { backend: true, weather: 'ok', reason: '', cached: false },
  });
}

// 统一地点 mock：预设参考产区（source:'region'，带产区中心坐标，不是用户真实定位）
function refLoc(regionKey) {
  const region = config.getRegion(regionKey);
  return {
    lat: region.lat,
    lon: region.lon,
    city: region.city || '',
    address: '',
    regionKey: region.key,
    regionName: region.name,
    source: 'region',
  };
}

// 统一地点 mock：未选择位置（source:'none'，regionKey 为空）
function noneLoc() {
  return { lat: null, lon: null, city: '', address: '', regionKey: '', regionName: '尚未选择位置', source: 'none' };
}

// 统一地点 mock：自定义位置（source:'manual'，地图选点/城市搜索，带真实坐标与地点名）
function manualLoc(regionKey, extra) {
  return Object.assign(
    {
      lat: 36.55,
      lon: 117.12,
      city: '济南市',
      address: '山东省济南市长清区张夏街道',
      regionKey: regionKey || 'linyi',
      regionName: '山东省济南市长清区',
      source: 'manual',
    },
    extra || {}
  );
}

// 统一地点 mock：GPS（真实坐标 + 真实地址；regionKey = 就近参考产区）
function gpsLoc(regionKey, extra) {
  return Object.assign(
    {
      lat: 36.55,
      lon: 117.12,
      city: '济南市',
      address: '山东省济南市长清区张夏街道',
      regionKey: regionKey || 'linyi',
      regionName: '山东省济南市长清区',
      source: 'gps',
    },
    extra || {}
  );
}

function assertNoMarketWords(obj, label) {
  const dump = JSON.stringify(obj);
  ['行情', '元/斤', '销售时机', 'priceSource', '批发价'].forEach((word) => {
    assert.ok(dump.indexOf(word) === -1, label + ' 不应出现「' + word + '」');
  });
}

seed.ensure();
const plots = storage.get('plots', []);
const records = storage.get('records', []);
const activePlot = plots[0];

ok('seed 数据可用（地块带坐标/地址）', () => {
  assert.ok(plots.length >= 3, '地块数量不足');
  assert.ok(records.length >= 4, '识别记录不足');
  assert.ok(isFinite(Number(activePlot.lat)) && isFinite(Number(activePlot.lon)), '当前地块缺少坐标');
  assert.ok(String(activePlot.address || '').length > 4, '当前地块缺少地址');
});

ok('首页：参考产区地点（无定位）完整 viewModel（地点/天气按参考产区，决策/地块/宫格齐全，无行情）', () => {
  const weather = weatherFixtures.buildWeather('yantai', NOW);
  const market = priceFixtures.buildMarket('yantai', 'fuji', NOW);
  const home = vm.buildHomeVM({
    regionKey: 'yantai',
    // 即使调用方误传 market，首页也不应渲染行情；location 为参考产区
    market: market,
    weather: weather,
    records: records,
    plots: plots,
    activePlot: activePlot,
    location: refLoc('yantai'),
    now: NOW,
  });
  // 统一地点视图：参考产区
  assert.ok(home.locationView, '缺少统一地点视图');
  assert.strictEqual(home.locationView.badge, '参考产区');
  assert.strictEqual(home.locationView.badgeClass, 'ref');
  assert.strictEqual(home.locationView.title, '参考位置：山东 · 烟台栖霞', '预设参考产区应显示「参考位置：产区名」');
  assert.strictEqual(home.locationView.isNone, false);
  assert.strictEqual(home.locationView.regionKey, 'yantai');
  assert.strictEqual(home.locationView.hasCoord, false);
  assert.strictEqual(home.locationView.isReference, true);
  assert.strictEqual(home.locationView.source, 'region');
  assert.strictEqual(home.locationView.locateLabel, '使用当前定位');
  // 天气：数据 v2 字段完整；位置按参考产区并标注
  assert.strictEqual(home.weather.days.length, 7);
  assert.strictEqual(home.weather.days[0].label, '今天');
  assert.ok(typeof home.weather.now.temp === 'number');
  assert.strictEqual(home.weather.sourceLabel, '示例数据');
  assert.strictEqual(home.weather.isReal, false);
  assert.ok(home.weather.updatedAt.length > 0);
  assert.ok(home.weather.updatedText.indexOf('更新于') === 0);
  assert.strictEqual(home.weather.location.positionLabel, '按参考产区');
  assert.strictEqual(home.weather.location.line, '山东 · 烟台栖霞');
  assert.strictEqual(home.weather.location.fromCoord, false);
  assert.strictEqual(home.weather.location.hasCoord, false);
  assert.strictEqual(home.weather.location.regionName, '山东 · 烟台栖霞');
  assert.strictEqual(home.weather.location.refRegionName, '山东 · 烟台栖霞');
  assert.strictEqual(home.weather.details.length, 6);
  ['湿度', '降水', '风力', '气压', '能见度', '体感'].forEach((label, i) => {
    assert.strictEqual(home.weather.details[i].label, label);
    assert.ok(String(home.weather.details[i].value).length > 0, label + ' 为空');
    assert.ok(String(home.weather.details[i].value).indexOf('NaN') === -1, label + ' 出现 NaN');
  });
  assert.ok(home.weather.now.precipText.indexOf('mm') > 0);
  assert.ok(home.weather.now.pressureText.indexOf('hPa') > 0);
  assert.ok(home.weather.now.visText.indexOf('km') > 0);
  assert.ok(/^\d{2}:\d{2}$/.test(home.weather.astro.sunrise), '日出格式异常');
  assert.ok(/^\d{2}:\d{2}$/.test(home.weather.astro.sunset), '日落格式异常');
  assert.ok(home.weather.astro.moonPhase.length > 0);
  assert.strictEqual(home.weather.minutely.bars.length, 12, '分钟降水应为 12 个点');
  assert.ok(home.weather.minutely.summary.length > 0);
  assert.strictEqual(home.alertCount, home.alerts.length);
  home.alerts.forEach((a) => {
    assert.ok(a.title && a.level && a.detail, '预警字段不完整');
    assert.ok(a.source.length > 0, '预警缺少来源');
    assert.ok(a.pubTime.length > 0, '预警缺少发布时间');
    assert.ok(a.pubLine.indexOf(a.source) === 0);
  });
  // 当前地块标签保留（不覆盖天气定位）
  assert.ok(home.activePlot, '应保留当前地块标签');
  assert.strictEqual(home.activePlot.id, activePlot.id);
  assert.strictEqual(home.activePlot.isNearest, false);
  assert.ok(home.activePlot.addressText.length > 4);
  // 决策卡：采摘窗口 / 适熟 / 天气，无销售时机与价格
  assert.strictEqual(home.decision.hasRecord, true);
  assert.ok(home.decision.title.length > 4, '决策标题为空');
  assert.ok(home.decision.summary.length > 10, '决策摘要为空');
  assert.strictEqual(home.decision.chips.length, 2, '决策 chips 应只剩适熟 + 天气');
  assert.deepStrictEqual(home.decision.chips.map((c) => c.label), ['适熟', '天气']);
  assert.ok(/^\d+(\.\d+)?%$/.test(home.decision.chips[0].value), '适熟 chip 格式错误');
  assert.ok(home.decision.pickWindow.length > 2);
  assert.strictEqual(home.decision.sellTiming, undefined, '决策卡不应再有销售时机');
  assert.strictEqual('sellTiming' in home.decision, false);
  // 首页不渲染任何行情字段
  assert.strictEqual(home.price, undefined, '首页不应再返回 price');
  assert.strictEqual('price' in home, false);
  assert.strictEqual(home.varietyNames, undefined, '首页不应再有品种选择');
  assert.strictEqual(home.footer.priceSource, undefined, '首页 footer 不应有行情来源');
  assert.ok(home.footer.weatherSource.length > 0);
  // 今日个性化提示不含行情
  assert.ok(home.dailyTip, '今日提示缺失');
  assert.ok(home.dailyTip.items.length >= 2);
  home.dailyTip.items.forEach((it) => {
    assert.ok(it.text.indexOf('行情') === -1, '今日提示不应含行情条目：' + it.text);
    assert.ok(it.text.indexOf('元/斤') === -1, '今日提示不应含价格：' + it.text);
  });
  home.dailyTip.tags.forEach((t) => {
    assert.ok(t.indexOf('行情') === -1, '今日提示标签不应含行情：' + t);
    assert.ok(t.indexOf('元/斤') === -1, '今日提示标签不应含价格：' + t);
  });
  assert.ok(home.dailyTip.voiceText.length > 0);
  assert.ok(home.dailyTip.voiceText.indexOf('行情') === -1 && home.dailyTip.voiceText.indexOf('元/斤') === -1);
  assert.ok(home.dailyTip.phenology.length > 0);
  assertNoMarketWords(home.decision, '首页决策卡');
  // 地块
  assert.strictEqual(home.plots.list.length, plots.length);
  assert.strictEqual(home.plots.summary.countText, String(plots.length));
  assert.ok(home.plots.summary.avgText !== '--', '平均适熟未计算');
  assert.ok(home.plots.list[0].segments.length >= 1);
  home.plots.list.forEach((p) => {
    assert.ok(p.hasAddress, '地块缺少地址');
    assert.ok(p.addressText.length > 4);
  });
  // 快捷入口 6 宫格（Appily 农事助手）
  assert.strictEqual(home.quickLinks.length, 6);
  const keys = home.quickLinks.map((q) => q.key);
  ['detect', 'records', 'nearby', 'agent', 'orchard', 'poster'].forEach((k) => {
    assert.ok(keys.indexOf(k) >= 0, '缺少快捷入口 ' + k);
  });
  const agentLink = home.quickLinks.filter((q) => q.key === 'agent')[0];
  assert.strictEqual(agentLink.label, 'Appily 农事助手', '快捷入口应显示 Appily 农事助手');
  assert.ok(home.footer.weatherSource.indexOf('示例数据') === 0);
  assert.ok(home.dateLine.indexOf('12/15') === 0);
});

ok('首页：定位地点（GPS）→ 天气按定位坐标、地点显示真实地址、不再被旧地块坐标覆盖', () => {
  const weather = asQweather(weatherFixtures.buildWeather('yantai', NOW));
  const gps = gpsLoc('yantai', {
    lat: 37.4,
    lon: 120.95,
    city: '烟台市',
    address: '山东省烟台市福山区永达街 1 号',
    regionName: '山东省烟台市福山区',
  });
  const home = vm.buildHomeVM({
    regionKey: 'yantai',
    weather: weather,
    records: records,
    plots: plots,
    activePlot: activePlot, // 旧地块坐标 37.3052 / 120.8421，不应覆盖定位
    location: gps,
    now: NOW,
  });
  assert.strictEqual(home.locationView.badge, '当前定位');
  assert.strictEqual(home.locationView.badgeClass, 'gps');
  assert.strictEqual(home.locationView.title, '山东省烟台市福山区永达街 1 号');
  assert.strictEqual(home.locationView.hasCoord, true);
  assert.strictEqual(home.locationView.isReference, false);
  assert.strictEqual(home.locationView.source, 'gps');
  assert.strictEqual(home.locationView.locateLabel, '重新定位');
  assert.strictEqual(home.locationView.coordText, '37.4000, 120.9500');
  assert.strictEqual(home.weather.sourceLabel, '和风天气');
  assert.strictEqual(home.weather.isReal, true);
  assert.ok(home.weather.sourceLine.indexOf('和风天气') === 0);
  assert.strictEqual(home.weather.reasonLine, '');
  assert.strictEqual(home.footer.weatherSource, home.weather.sourceLine);
  // 天气位置以定位为准
  assert.strictEqual(home.weather.location.positionLabel, '当前定位');
  assert.strictEqual(home.weather.location.line, '山东省烟台市福山区永达街 1 号');
  assert.strictEqual(home.weather.location.fromCoord, true);
  assert.strictEqual(home.weather.location.hasCoord, true);
  assert.strictEqual(home.weather.location.coordText, '37.4000, 120.9500');
  assert.ok(home.weather.location.line.indexOf('东坡 3 号园') === -1, '不应显示旧地块地址为定位');
  assert.ok(home.weather.location.line.indexOf('烟台栖霞') === -1, '不应把参考产区当真实地址');
  // 当前地块标签仍保留
  assert.strictEqual(home.activePlot.id, activePlot.id);
  assert.ok(home.activePlot.addressText.length > 4);
  // 决策仍按定位参考产区（yantai）匹配记录
  assert.strictEqual(home.decision.hasRecord, true);
  assertNoMarketWords(home.decision, '决策卡');
  assertNoMarketWords(home.dailyTip, '今日提示');
});

ok('首页：有地块但该参考产区无识别记录 → 引导识别（按参考产区，无行情）', () => {
  const weather = weatherFixtures.buildWeather('luochuan', NOW);
  const home = vm.buildHomeVM({
    regionKey: 'luochuan',
    weather: weather,
    records: [],
    plots: plots,
    location: refLoc('luochuan'),
    now: NOW,
  });
  assert.strictEqual(home.decision.hasRecord, false);
  assert.strictEqual(home.decision.emptyKind, 'no-record');
  assert.ok(home.decision.title.indexOf('先拍一张照片') === 0);
  assert.strictEqual(home.decision.levelLabel, '待识别');
  assert.ok(home.decision.summary.length > 20);
  assert.ok(home.decision.summary.indexOf('行情') === -1, '空态摘要不应提行情');
  assert.ok(home.decision.summary.indexOf('销售') === -1, '空态摘要不应提销售');
  assert.strictEqual(home.decision.chips.length, 2);
  assert.deepStrictEqual(home.decision.chips.map((c) => c.label), ['识别', '天气']);
  assert.strictEqual(home.decision.chips[0].value, '暂无记录');
  assert.strictEqual(home.decision.sellTiming, undefined);
  assert.strictEqual(home.price, undefined);
  assert.strictEqual(home.footer.priceSource, undefined);
  assert.strictEqual(home.hasPlots, true);
  assert.strictEqual(home.locationView.badge, '参考产区');
  assert.strictEqual(home.locationView.title, '参考位置：陕西 · 延安洛川');
  assert.strictEqual(home.weather.location.positionLabel, '按参考产区');
  assert.strictEqual(home.weather.location.line, '陕西 · 延安洛川');
  assert.strictEqual(home.weather.location.fromCoord, false);
  assert.strictEqual(home.activePlot, null);
  assert.ok(home.dailyTip.items[0].text.indexOf('还没有识别记录') >= 0, '今日提示应提示还没有识别记录');
  assertNoMarketWords(home.dailyTip, '今日提示');
});

ok('首页：新用户（无地块 / 无记录）→ 不伪造数据，天气按参考产区，引导先建地块', () => {
  const weather = weatherFixtures.buildWeather('luochuan', NOW);
  const home = vm.buildHomeVM({
    regionKey: 'luochuan',
    weather: weather,
    records: [],
    plots: [],
    activePlot: null,
    location: refLoc('luochuan'),
    now: NOW,
  });
  assert.strictEqual(home.hasPlots, false);
  assert.strictEqual(home.hasRecords, false);
  assert.strictEqual(home.activePlot, null);
  assert.strictEqual(home.plots.list.length, 0);
  assert.strictEqual(home.plots.summary.countText, '0');
  assert.strictEqual(home.plots.summary.avgText, '--');
  assert.strictEqual(home.decision.hasRecord, false);
  assert.strictEqual(home.decision.emptyKind, 'no-plot');
  assert.strictEqual(home.decision.title, '先建地块，再拍照识别');
  assert.strictEqual(home.decision.levelLabel, '待建地块');
  assert.strictEqual(home.decision.chips[0].value, '暂无地块与记录');
  assert.ok(home.decision.summary.indexOf('还没有地块和识别记录') >= 0);
  assert.ok(home.decision.summary.indexOf('行情') === -1 && home.decision.summary.indexOf('价格') === -1);
  assert.strictEqual(home.price, undefined);
  // 天气仍可用：按参考产区
  assert.ok(home.weather, '空用户也应有天气');
  assert.strictEqual(home.weather.days.length, 7);
  assert.strictEqual(home.locationView.badge, '参考产区');
  assert.strictEqual(home.locationView.hasCoord, false);
  assert.strictEqual(home.weather.location.positionLabel, '按参考产区');
  assert.strictEqual(home.weather.location.line, '陕西 · 延安洛川');
  assert.strictEqual(home.weather.location.fromCoord, false);
  assert.strictEqual(home.quickLinks.length, 6);
  assert.ok(home.dailyTip && home.dailyTip.items[0].text.indexOf('还没有识别记录') >= 0);
  assert.ok(home.dailyTip.voiceText.length > 0);
  const dump = JSON.stringify(home);
  assert.ok(dump.indexOf('NaN') === -1 && dump.indexOf('undefined') === -1);
});

ok('行情页：纯价格 viewModel（默认「我的位置（就近参考）」+ 参考产区回退，无 weather / 无 tab）', () => {
  const market = priceFixtures.buildMarket('yantai', 'fuji', NOW);
  const view = vm.buildMarketVM({
    regionKey: 'yantai',
    varietyKey: 'fuji',
    market: market,
    location: refLoc('yantai'),
    // 即使误传 weather 也应被忽略：行情页不再依赖天气
    weather: weatherFixtures.buildWeather('yantai', NOW),
  });
  assert.strictEqual('weather' in view, false, '行情页不应再返回 weather');
  assert.strictEqual(view.weather, undefined);
  assert.strictEqual('tab' in view, false, '行情页不应再有 tab 状态');
  assert.strictEqual(view.price.chart.history.length, 14);
  assert.strictEqual(view.price.chart.forecast.length, 7);
  assert.strictEqual(view.price.chart.labels.length, 21);
  assert.strictEqual(view.price.markets.length, 3);
  assert.ok(view.price.summary.weekAvgText.length > 3);
  assert.ok(/^[+-]\d/.test(view.price.summary.momText));
  assert.ok(view.price.trendText.indexOf('7 日预测') >= 0);
  assert.ok(/^[+-]?\d+\.\d\d$/.test(view.price.currentText));
  // 预测列表：7 天，含日期 / 预测价 / 相对现价涨跌
  assert.strictEqual(view.price.forecastRows.length, 7);
  assert.strictEqual(view.price.forecastRows[0].date, market.forecast[0].date);
  assert.ok(/^\d+\.\d\d$/.test(view.price.forecastRows[0].priceText));
  assert.ok(/^[+-]\d/.test(view.price.forecastRows[0].diffText));
  view.price.forecastRows.forEach((row) => {
    assert.ok(['is-up', 'is-down', 'is-flat'].indexOf(row.diffClass) >= 0, '预测涨跌样式类异常');
  });
  assert.strictEqual(view.footer.priceSource, market.source);
  assert.strictEqual(view.footer.weatherSource, undefined, '行情页 footer 不应含天气来源');
  // 地区首项统一「我的位置（就近参考）」+ 18 参考产区
  assert.strictEqual(view.regionNames.length, config.REGIONS.length + 1);
  assert.strictEqual(view.regionNames[0], '我的位置（就近参考）');
  assert.strictEqual(view.regionOptions.length, config.REGIONS.length + 1);
  assert.strictEqual(view.regionOptions[0].kind, 'location');
  assert.strictEqual(view.regionOptions[0].key, '__my_location__');
  assert.strictEqual(view.regionOptions[0].sub, '山东 · 烟台栖霞');
  assert.strictEqual(view.regionOptions[1].kind, 'region');
  assert.strictEqual(view.regionOptions[1].key, config.REGIONS[0].key);
  assert.strictEqual(view.regionMode, 'location');
  assert.strictEqual(view.regionIndex, 0, '默认选中我的位置（就近参考）');
  assert.strictEqual(view.regionTitle, '我的位置（就近参考）');
  assert.strictEqual(view.region.key, 'yantai');
  assert.strictEqual(view.locationLabel, '山东 · 烟台栖霞');
  assert.strictEqual(view.referenceBadge, '就近参考价');
  assert.strictEqual(view.referenceHint, '当前按参考产区 山东 · 烟台栖霞 的行情展示，价格仅供参考');
  assert.strictEqual(view.locationView.badge, '参考产区');
  assert.strictEqual(view.varietyNames.length, config.VARIETIES.length);
  assert.strictEqual(view.varietyName, '红富士');
});

ok('行情页：定位地点（GPS）→ 我的位置按 location 参考产区；浏览 18 产区不改 location、不标就近参考价', () => {
  const loc = gpsLoc('linyi');
  const market = priceFixtures.buildMarket('linyi', 'fuji', NOW);
  const view = vm.buildMarketVM({
    regionKey: 'linyi',
    varietyKey: 'fuji',
    market: market,
    location: loc,
    regionMode: 'location',
  });
  assert.strictEqual(view.regionMode, 'location');
  assert.strictEqual(view.regionIndex, 0);
  assert.strictEqual(view.region.key, 'linyi');
  assert.strictEqual(view.price.regionName, config.getRegion('linyi').name);
  assert.strictEqual(view.locationLabel, '山东省济南市长清区张夏街道');
  assert.strictEqual(view.regionOptions[0].sub, '山东省济南市长清区张夏街道');
  assert.strictEqual(view.referenceBadge, '就近参考价');
  assert.strictEqual(
    view.referenceHint,
    '我的位置（山东省济南市长清区张夏街道）按就近参考产区 山西 · 运城临猗 的行情估算，价格仅供参考'
  );
  assert.strictEqual(view.locationView.badge, '当前定位');
  assert.strictEqual(view.locationView.hasCoord, true);

  // 浏览 18 产区：仅本页浏览（regionMode:'region'），location 仍是我的位置
  const browse = vm.buildMarketVM({
    regionKey: 'yantai',
    varietyKey: 'fuji',
    market: priceFixtures.buildMarket('yantai', 'fuji', NOW),
    location: loc,
    regionMode: 'region',
  });
  assert.strictEqual(browse.regionMode, 'region');
  assert.strictEqual(browse.regionIndex, 1 + config.REGIONS.findIndex((r) => r.key === 'yantai'), '18 产区从索引 1 开始');
  assert.strictEqual(browse.region.key, 'yantai');
  assert.strictEqual(browse.regionTitle, '山东 · 烟台栖霞');
  assert.strictEqual(browse.referenceBadge, '');
  assert.strictEqual(browse.referenceHint, '');
  assert.strictEqual(browse.regionNames[0], '我的位置（就近参考）', '浏览其他产区时首项仍保留');
  assert.strictEqual(browse.regionNames.length, config.REGIONS.length + 1);
  assert.strictEqual(browse.regionOptions[0].kind, 'location');
  assert.strictEqual(browse.locationView.badge, '当前定位', '浏览产区不改统一地点');
  assert.strictEqual(browse.price.regionName, config.getRegion('yantai').name);
});

ok('全部地区 × 品种组合均可组装（不抛错、无 NaN/undefined、首页无行情文案）', () => {
  const now = NOW;
  config.REGIONS.forEach((region) => {
    config.VARIETIES.forEach((variety) => {
      const weather = weatherFixtures.buildWeather(region.key, now);
      const market = priceFixtures.buildMarket(region.key, variety.key, now);
      const home = vm.buildHomeVM({
        regionKey: region.key,
        weather: weather,
        records: records,
        plots: plots,
        activePlot: plots[0],
        location: refLoc(region.key),
        now: now,
      });
      const marketVM = vm.buildMarketVM({
        regionKey: region.key,
        varietyKey: variety.key,
        market: market,
        location: refLoc(region.key),
      });
      const dump = JSON.stringify(home) + JSON.stringify(marketVM);
      assert.ok(dump.indexOf('NaN') === -1, region.key + '/' + variety.key + ' 出现 NaN');
      assert.ok(dump.indexOf('undefined') === -1, region.key + '/' + variety.key + ' 出现 undefined');
      assert.strictEqual(home.weather.days.length, 7);
      assert.strictEqual(home.price, undefined);
      assert.strictEqual(home.decision.chips.length, 2);
      assert.strictEqual(home.locationView.badge, '参考产区');
      assert.strictEqual(marketVM.price.chart.forecast.length, 7);
      assert.strictEqual(marketVM.price.forecastRows.length, 7);
      assert.strictEqual('weather' in marketVM, false);
      assert.strictEqual(marketVM.regionMode, 'location');
      assert.strictEqual(marketVM.regionNames.length, config.REGIONS.length + 1);
      assert.strictEqual(marketVM.regionIndex, 0);
      assertNoMarketWords(home.decision, '决策卡');
      assertNoMarketWords(home.dailyTip, '今日提示');
    });
  });
});

ok('空数据兜底：weather / market / location 缺失时不抛错（回退参考产区）', () => {
  const home = vm.buildHomeVM({ regionKey: 'yantai', records: [], plots: [], now: NOW });
  assert.strictEqual(home.weather, null);
  assert.strictEqual(home.price, undefined);
  assert.deepStrictEqual(home.alerts, []);
  assert.strictEqual(home.decision.hasRecord, false);
  assert.strictEqual(home.decision.emptyKind, 'no-plot');
  assert.strictEqual(home.decision.title, '先建地块，再拍照识别');
  assert.strictEqual(home.hasPlots, false);
  assert.strictEqual(home.activePlot, null);
  assert.strictEqual(home.locationView.badge, '参考产区');
  assert.strictEqual(home.locationView.title, '参考位置：山东 · 烟台栖霞');
  assert.strictEqual(home.footer.weatherSource, '示例天气数据');
  assert.strictEqual(home.footer.priceSource, undefined);
  assert.strictEqual(home.quickLinks.length, 6);
  assert.ok(home.dailyTip && home.dailyTip.items[0].text.indexOf('还没有识别记录') >= 0);

  const marketVM = vm.buildMarketVM({ regionKey: 'yantai', varietyKey: 'fuji' });
  assert.strictEqual(marketVM.price, null);
  assert.strictEqual(marketVM.footer.priceSource, '示例行情数据');
  assert.strictEqual('weather' in marketVM, false);
  assert.strictEqual(marketVM.weather, undefined);
  assert.strictEqual(marketVM.region.key, 'yantai');
  assert.strictEqual(marketVM.varietyName, '红富士');
  assert.strictEqual(marketVM.regionMode, 'location');
  assert.strictEqual(marketVM.regionNames.length, config.REGIONS.length + 1);
  assert.strictEqual(marketVM.regionNames[0], '我的位置（就近参考）');
  assert.strictEqual(marketVM.referenceBadge, '就近参考价');
  assert.strictEqual(marketVM.referenceHint, '当前按参考产区 山东 · 烟台栖霞 的行情展示，价格仅供参考');
});

ok('天气缺失关键字段时仍有兜底（首页无 NaN/空白）', () => {
  const weather = {
    regionKey: 'yantai',
    updatedAt: '12-15 08:30',
    source: 'fixture',
    sourceLabel: '示例数据',
    now: { temp: 6 },
    daily: [{ date: '2026-12-15', tempMin: 1, tempMax: 6, text: '晴', icon: 'sunny', rainProb: 0, rainMm: 0, windDir: '北风', windLevel: 3 }],
    location: {},
    integration: { backend: true, weather: 'unavailable', reason: '后端超时' },
  };
  const view = vm.buildHomeVM({
    regionKey: 'yantai',
    weather: weather,
    records: [],
    plots: [],
    activePlot: null,
    location: refLoc('yantai'),
    now: NOW,
  });
  assert.ok(view.weather);
  assert.strictEqual(view.weather.minutely.bars.length, 0);
  assert.ok(view.weather.astro.sunrise.length > 0 || view.weather.astro.sunrise === '--:--');
  assert.ok(view.weather.reasonLine.indexOf('后端超时') >= 0);
  assert.strictEqual(view.decision.hasRecord, false);
  assert.strictEqual(view.price, undefined);
  assert.strictEqual(view.weather.location.positionLabel, '按参考产区');
  assert.strictEqual(view.weather.location.line, '山东 · 烟台栖霞');
  const dump = JSON.stringify(view);
  assert.ok(dump.indexOf('NaN') === -1);
  assert.ok(dump.indexOf('undefined') === -1);
});

ok('未选择位置（none）：顶部「选择位置」，天气/行情按参考产区并明确标注（不冒充用户定位）', () => {
  const home = vm.buildHomeVM({
    regionKey: 'luochuan',
    weather: weatherFixtures.buildWeather('luochuan', NOW),
    records: [],
    plots: plots,
    activePlot: activePlot,
    location: noneLoc(),
    now: NOW,
  });
  assert.strictEqual(home.locationView.source, 'none');
  assert.strictEqual(home.locationView.isNone, true);
  assert.strictEqual(home.locationView.title, '选择位置', '未选择位置应显示「选择位置」');
  assert.strictEqual(home.locationView.badge, '', 'none 不显示定位/参考 badge');
  assert.strictEqual(home.locationView.hasCoord, false);
  assert.strictEqual(home.locationView.regionKey, 'luochuan', 'none 用 regionKey（settings.regionKey）参考产区兜底');
  assert.strictEqual(home.region.key, 'luochuan');
  assert.strictEqual(home.weather.location.positionLabel, '按参考产区');
  assert.strictEqual(home.weather.location.line, '陕西 · 延安洛川');
  assert.strictEqual(home.weather.location.fromCoord, false);
  assert.strictEqual(home.weather.location.isNone, true);
  assert.strictEqual(home.weather.location.line.indexOf('尚未选择位置') === -1, true, '天气不显示「尚未选择位置」当地点');
  assert.strictEqual(home.activePlot.id, activePlot.id, '当前地块标签仍保留');
  assert.strictEqual(home.decision.hasRecord, false);
  assert.strictEqual(home.decision.emptyKind, 'no-record');
  assert.strictEqual(home.price, undefined);
  assertNoMarketWords(home.dailyTip, '今日提示');

  const marketVM = vm.buildMarketVM({
    regionKey: 'luochuan',
    varietyKey: 'fuji',
    market: priceFixtures.buildMarket('luochuan', 'fuji', NOW),
    location: noneLoc(),
    regionMode: 'location',
  });
  assert.strictEqual(marketVM.regionMode, 'location');
  assert.strictEqual(marketVM.regionIndex, 0);
  assert.strictEqual(marketVM.region.key, 'luochuan', 'none 时行情用参考产区');
  assert.strictEqual(marketVM.regionOptions[0].kind, 'location');
  assert.strictEqual(marketVM.regionOptions[0].sub, '陕西 · 延安洛川');
  assert.strictEqual(marketVM.locationLabel, '陕西 · 延安洛川');
  assert.strictEqual(marketVM.referenceBadge, '就近参考价');
  assert.strictEqual(marketVM.referenceHint, '当前按参考产区 陕西 · 延安洛川 的行情展示，价格仅供参考');
  assert.strictEqual(marketVM.locationView.isNone, true);
  assert.strictEqual('weather' in marketVM, false);
});

ok('自定义位置（manual）：真实地址/坐标，标「自定义位置」，行情说明用我的位置', () => {
  const loc = manualLoc('linyi');
  const home = vm.buildHomeVM({
    regionKey: 'linyi',
    weather: weatherFixtures.buildWeather('linyi', NOW),
    records: records,
    plots: plots,
    activePlot: activePlot,
    location: loc,
    now: NOW,
  });
  assert.strictEqual(home.locationView.source, 'manual');
  assert.strictEqual(home.locationView.badge, '自定义位置');
  assert.strictEqual(home.locationView.badgeClass, 'custom');
  assert.strictEqual(home.locationView.title, '山东省济南市长清区张夏街道');
  assert.strictEqual(home.locationView.hasCoord, true);
  assert.strictEqual(home.locationView.isReference, false);
  assert.strictEqual(home.weather.location.positionLabel, '自定义位置');
  assert.strictEqual(home.weather.location.line, '山东省济南市长清区张夏街道');
  assert.strictEqual(home.weather.location.fromCoord, true);
  assert.strictEqual(home.weather.location.coordText, '36.5500, 117.1200');
  assert.strictEqual(home.region.key, 'linyi');
  assert.strictEqual(home.activePlot.id, activePlot.id, '活动地块不覆盖统一位置');
  assertNoMarketWords(home.dailyTip, '今日提示');

  const view = vm.buildMarketVM({
    regionKey: 'linyi',
    varietyKey: 'fuji',
    market: priceFixtures.buildMarket('linyi', 'fuji', NOW),
    location: loc,
    regionMode: 'location',
  });
  assert.strictEqual(view.regionMode, 'location');
  assert.strictEqual(view.regionIndex, 0);
  assert.strictEqual(view.region.key, 'linyi');
  assert.strictEqual(view.locationLabel, '山东省济南市长清区张夏街道');
  assert.strictEqual(view.regionOptions[0].sub, '山东省济南市长清区张夏街道');
  assert.strictEqual(view.referenceBadge, '就近参考价');
  assert.strictEqual(
    view.referenceHint,
    '我的位置（山东省济南市长清区张夏街道）按就近参考产区 山西 · 运城临猗 的行情估算，价格仅供参考'
  );
  assert.strictEqual(view.locationView.badge, '自定义位置');
});

ok('兼容旧版 manual（参考产区中心，带 city）：按预设参考产区展示，不当自定义位置/真实地址', () => {
  // 旧版 useRegion 写入：source manual + 参考产区中心坐标 + city=产区城市 + address='' + regionName=产区名
  const region = config.getRegion('yantai');
  const legacy = {
    lat: region.lat,
    lon: region.lon,
    city: region.city || '烟台市',
    address: '',
    regionKey: 'yantai',
    regionName: region.name,
    source: 'manual',
  };
  const home = vm.buildHomeVM({
    regionKey: 'yantai',
    weather: weatherFixtures.buildWeather('yantai', NOW),
    records: records,
    plots: plots,
    location: legacy,
    now: NOW,
  });
  assert.strictEqual(home.locationView.source, 'region', '旧 manual 参考产区应归一为 region');
  assert.strictEqual(home.locationView.badge, '参考产区');
  assert.strictEqual(home.locationView.title, '参考位置：山东 · 烟台栖霞');
  assert.strictEqual(home.locationView.hasCoord, false);
  assert.strictEqual(home.locationView.isReference, true);
  assert.strictEqual(home.weather.location.positionLabel, '按参考产区');
  assert.strictEqual(home.weather.location.line, '山东 · 烟台栖霞');
  assert.strictEqual(home.weather.location.fromCoord, false);
  // 新语义 manual（有真实地址）不受影响：仍为自定义位置
  const custom = manualLoc('linyi');
  const homeCustom = vm.buildHomeVM({
    regionKey: 'linyi',
    weather: weatherFixtures.buildWeather('linyi', NOW),
    records: records,
    plots: plots,
    location: custom,
    now: NOW,
  });
  assert.strictEqual(homeCustom.locationView.source, 'manual');
  assert.strictEqual(homeCustom.locationView.badge, '自定义位置');
  assert.strictEqual(homeCustom.locationView.title, '山东省济南市长清区张夏街道');
});

process.stdout.write('\n共 ' + passed + ' 组断言全部通过 ✓\n');
