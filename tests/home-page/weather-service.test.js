// tests/home-page/weather-service.test.js — 天气服务单测（Node，无需 wx / 微信开发者工具）
// 用法：node tests/home-page/weather-service.test.js
// 覆盖：后端成功映射、后端失败降级 fixtures、缓存命中、无坐标用地区中心、旧签名兼容、缺字段兜底。
const assert = require('assert');
const path = require('path');

const MP = path.join(__dirname, '..', '..', 'miniprogram');
const config = require(path.join(MP, 'config/index'));
const api = require(path.join(MP, 'services/api'));
const weatherSvc = require(path.join(MP, 'services/weather'));

// 契约示例（docs/WEATHER_GEO.md §2.1 成功响应）
const BACKEND_OK = {
  ok: true,
  source: 'qweather',
  sourceLabel: '和风天气',
  updatedAt: '12-14 16:30',
  location: { name: '栖霞市', lat: 37.3052, lon: 120.8421, city: '烟台市', adcode: '370686' },
  now: {
    temp: 6,
    feelsLike: 4,
    text: '晴',
    icon: 'sunny',
    humidity: 56,
    precip: 0.0,
    pressure: 1021,
    vis: 16,
    windDir: '西北风',
    windLevel: 3,
    windSpeed: 12,
    obsTime: '12-14 16:20',
  },
  daily: [
    {
      date: '2026-12-14',
      weekday: '周一',
      dateLabel: '今天',
      text: '晴',
      icon: 'sunny',
      tempMin: 1,
      tempMax: 6,
      rainProb: 0,
      rainMm: 0.0,
      windDir: '西北风',
      windLevel: 3,
      sunrise: '07:05',
      sunset: '16:48',
      uvIndex: 2,
      frostRisk: false,
    },
    {
      date: '2026-12-15',
      weekday: '周二',
      dateLabel: '明天',
      text: '多云',
      icon: 'cloudy',
      tempMin: 0,
      tempMax: 7,
      rainProb: 10,
      rainMm: 0,
      windDir: '北风',
      windLevel: 2,
      sunrise: '07:06',
      sunset: '16:48',
      uvIndex: 3,
      frostRisk: true,
    },
  ],
  hourly: [
    { time: '16:00', dateLabel: '今天', temp: 6, text: '晴', icon: 'sunny', rainProb: 0, precip: 0, windDir: '西北风', windLevel: 3 },
    { time: '17:00', dateLabel: '今天', temp: 5, text: '晴', icon: 'sunny', rainProb: 0, precip: 0, windDir: '西北风', windLevel: 3 },
  ],
  minutely: { summary: '未来两小时无降水', updateTime: '12-14 16:20', precip: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  astronomy: { sunrise: '07:05', sunset: '16:48', moonPhase: '残月' },
  alerts: [
    {
      type: 'frost',
      level: '预警',
      title: '霜冻橙色预警',
      date: '12-15',
      window: '未来 24 小时',
      detail: '栖霞市气象台发布霜冻橙色预警：最低气温将降至 -3℃。',
      color: 'frost',
      source: '和风天气',
      pubTime: '12-14 15:40',
    },
  ],
};

let passed = 0;
const originalRequest = api.request;
let calls = [];

function mockRequest(handler) {
  calls = [];
  api.request = function (options) {
    calls.push(options);
    return handler(options);
  };
}

function reset() {
  weatherSvc.clearCache();
}

function assertNoBadNumbers(obj, label) {
  const dump = JSON.stringify(obj);
  assert.ok(dump.indexOf('NaN') === -1, label + ' 出现 NaN');
  assert.ok(dump.indexOf('undefined') === -1, label + ' 出现 undefined');
}

async function ok(name, fn) {
  await fn();
  passed += 1;
  process.stdout.write('[ok] ' + name + '\n');
}

(async function main() {
  await ok('后端成功：Weather v2 映射（source/sourceLabel/integration/新字段）', async () => {
    reset();
    mockRequest(() => Promise.resolve(BACKEND_OK));
    const w = await weatherSvc.getForecast({ regionKey: 'yantai', lat: 37.3052, lon: 120.8421, city: '烟台市' });
    assert.strictEqual(calls.length, 1);
    assert.ok(calls[0].path.indexOf(config.WEATHER.backendPath + '?') === 0, '应请求 /api/weather');
    assert.ok(calls[0].path.indexOf('lon=120.8421') > 0, '缺 lon 参数');
    assert.ok(calls[0].path.indexOf('lat=37.3052') > 0, '缺 lat 参数');
    assert.ok(calls[0].path.indexOf('days=7') > 0, '缺 days 参数');
    assert.ok(calls[0].path.indexOf('city=') > 0, '缺 city 参数');
    assert.strictEqual(w.source, 'qweather');
    assert.strictEqual(w.sourceLabel, '和风天气');
    assert.deepStrictEqual(
      { backend: w.integration.backend, weather: w.integration.weather, cached: w.integration.cached },
      { backend: true, weather: 'ok', cached: false }
    );
    assert.strictEqual(w.location.name, '栖霞市');
    assert.strictEqual(w.now.temp, 6);
    assert.strictEqual(w.now.precip, 0);
    assert.strictEqual(w.now.pressure, 1021);
    assert.strictEqual(w.now.windSpeed, 12);
    assert.strictEqual(w.now.vis, 16);
    assert.strictEqual(w.daily.length, 7, '缺失的逐日应由示例数据补齐');
    assert.strictEqual(w.hourly.length, 24, '缺失的逐小时应由示例数据补齐');
    assert.strictEqual(w.minutely.precip.length, 12);
    assert.ok(w.astronomy.sunrise && w.astronomy.sunset && w.astronomy.moonPhase);
    assert.strictEqual(w.alerts.length, 1);
    assert.strictEqual(w.alerts[0].source, '和风天气');
    assert.strictEqual(w.alerts[0].pubTime, '12-14 15:40');
    assert.ok(weatherSvc.sourceLine(w).indexOf('和风天气') === 0);
    assertNoBadNumbers(w, 'qweather weather');
  });

  await ok('后端失败（网络拒绝）：自动降级 fixtures，集成原因可见', async () => {
    reset();
    mockRequest(() => Promise.reject({ code: 'NETWORK', message: '无法连接服务' }));
    const w = await weatherSvc.getForecast({ regionKey: 'yantai', lat: 37.3052, lon: 120.8421 });
    assert.strictEqual(w.source, 'fixture');
    assert.strictEqual(w.sourceLabel, '示例数据');
    assert.strictEqual(w.integration.backend, true);
    assert.strictEqual(w.integration.weather, 'unavailable');
    assert.ok(w.integration.reason.indexOf('无法连接') >= 0, '失败原因应保留：' + w.integration.reason);
    assert.strictEqual(w.daily.length, 7);
    assert.strictEqual(w.hourly.length, 24);
    assert.strictEqual(w.minutely.precip.length, 12);
    assert.ok(w.astronomy.sunrise && w.astronomy.sunset);
    w.alerts.forEach((a) => {
      assert.ok(a.title && a.detail && a.level && a.date && a.source && a.pubTime, '示例预警字段不完整');
    });
    assert.ok(weatherSvc.sourceLine(w).indexOf('示例数据') === 0);
    assertNoBadNumbers(w, 'fallback weather');
  });

  await ok('后端 ok:false：保留上游原因并降级', async () => {
    reset();
    mockRequest(() => Promise.resolve({ ok: false, source: 'unavailable', reason: 'QWeather 403: invalid key' }));
    const w = await weatherSvc.getForecast({ regionKey: 'luochuan', lat: 35.76, lon: 109.43 });
    assert.strictEqual(w.source, 'fixture');
    assert.ok(w.integration.reason.indexOf('403') >= 0);
    assert.strictEqual(w.daily.length, 7);
  });

  await ok('后端数据不完整：缺 hourly/minutely/astronomy/alerts 时用示例补齐', async () => {
    reset();
    mockRequest(() =>
      Promise.resolve({ ok: true, source: 'qweather', updatedAt: '12-14 16:30', now: { temp: 5, text: '多云' }, daily: [BACKEND_OK.daily[0]] })
    );
    const w = await weatherSvc.getForecast({ regionKey: 'yantai', lat: 37.3052, lon: 120.8421 });
    assert.strictEqual(w.source, 'qweather', '后端成功即标记真实来源');
    assert.strictEqual(w.daily.length, 7);
    assert.strictEqual(w.hourly.length, 24);
    assert.strictEqual(w.minutely.precip.length, 12);
    assert.ok(w.astronomy.moonPhase);
    assert.ok(Array.isArray(w.alerts) && w.alerts.length > 0);
    assert.strictEqual(w.now.text, '多云');
    assertNoBadNumbers(w, 'partial backend weather');
  });

  await ok('缓存：同坐标 10 分钟内不重复请求，force / clearCache 强制刷新', async () => {
    reset();
    mockRequest(() => Promise.resolve(BACKEND_OK));
    const first = await weatherSvc.getForecast({ regionKey: 'yantai', lat: 37.3052, lon: 120.8421 });
    const second = await weatherSvc.getForecast({ regionKey: 'yantai', lat: 37.3052, lon: 120.8421 });
    assert.strictEqual(calls.length, 1, '第二次应命中缓存');
    assert.strictEqual(first.integration.cached, false);
    assert.strictEqual(second.integration.cached, true);
    assert.strictEqual(second.source, 'qweather');
    const forced = await weatherSvc.getForecast({ regionKey: 'yantai', lat: 37.3052, lon: 120.8421, force: true });
    assert.strictEqual(calls.length, 2, 'force 应跳过缓存');
    assert.strictEqual(forced.integration.cached, false);
    weatherSvc.clearCache();
    await weatherSvc.getForecast({ regionKey: 'yantai', lat: 37.3052, lon: 120.8421 });
    assert.strictEqual(calls.length, 3, 'clearCache 后应重新请求');
  });

  await ok('无坐标：自动使用地区中心经纬度查询', async () => {
    reset();
    mockRequest(() => Promise.resolve(BACKEND_OK));
    const region = config.getRegion('luochuan');
    await weatherSvc.getForecast({ regionKey: 'luochuan' });
    assert.ok(calls[0].path.indexOf('lon=' + region.lon) > 0, '应使用地区中心经度：' + calls[0].path);
    assert.ok(calls[0].path.indexOf('lat=' + region.lat) > 0, '应使用地区中心纬度：' + calls[0].path);

    reset();
    mockRequest(() => Promise.reject({ code: 'NETWORK', message: '无法连接服务' }));
    const w = await weatherSvc.getForecast({ regionKey: 'luochuan' });
    assert.strictEqual(w.source, 'fixture');
    assert.strictEqual(w.location.lat, region.lat);
    assert.strictEqual(w.location.lon, region.lon);
  });

  await ok('旧签名兼容：getForecast(regionKey) 与 getForecast(regionKey, baseDate)', async () => {
    reset();
    mockRequest(() => Promise.reject({ code: 'NETWORK', message: '无法连接服务' }));
    const legacy = await weatherSvc.getForecast('yantai');
    assert.ok(legacy && legacy.daily && legacy.daily.length === 7, '旧签名应返回完整天气');
    assert.strictEqual(legacy.source, 'fixture');
    assert.strictEqual(legacy.regionKey, 'yantai');

    reset();
    mockRequest(() => {
      throw new Error('显式 baseDate 不应请求后端');
    });
    const a = await weatherSvc.getForecast('yantai', new Date(2026, 11, 14));
    const b = await weatherSvc.getForecast('yantai', new Date(2026, 11, 14));
    assert.strictEqual(calls.length, 0, '显式 baseDate 走本地确定性示例，不请求后端');
    assert.deepStrictEqual(a.daily, b.daily, '同地区同基准日应确定性一致');
    assert.strictEqual(a.hourly.length, 24);
  });

  await ok('辅助函数：预警摘要 / 当前天气短句 / 风险窗口 / 温度范围', async () => {
    reset();
    mockRequest(() => Promise.resolve(BACKEND_OK));
    const w = await weatherSvc.getForecast({ regionKey: 'yantai', lat: 37.3052, lon: 120.8421 });
    assert.ok(weatherSvc.getAlertSummary(w).indexOf('霜冻橙色预警') >= 0);
    assert.ok(weatherSvc.getNowLine(w).indexOf('晴') >= 0);
    const risk = weatherSvc.getRiskWindow(w, 3);
    assert.ok(risk.frost, '应识别霜冻窗口');
    const range = weatherSvc.getTempRange(w);
    assert.ok(range.max > range.min);
    assert.ok(weatherSvc.updatedText(w).indexOf('更新于') === 0);
    const empty = await weatherSvc.getForecast({ regionKey: 'yantai', baseDate: new Date(2026, 11, 14) });
    assert.strictEqual(empty.daily.length, 7);
    assert.strictEqual(weatherSvc.getAlertSummary(null), '未来 7 天无极端天气预警');
  });

  await ok('页面瘦身 + 统一位置约束：行情页不依赖天气，首页不请求/展示行情，位置入口与标注齐全', async () => {
    const fs = require('fs');
    const strip = (s) =>
      s
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
    const read = (f) => strip(fs.readFileSync(path.join(MP, f), 'utf8'));
    const marketJs = read('pages/market/index.js');
    const marketWxml = read('pages/market/index.wxml');
    const homeJs = read('pages/home/index.js');
    const homeWxml = read('pages/home/index.wxml');
    const homeVm = read('pages/home/viewmodel.js');

    // 行情页：只保留价格行情，不再依赖天气；浏览产区不改统一位置
    assert.ok(marketJs.indexOf('loadWeather') === -1, '行情页 JS 不应调用 loadWeather');
    assert.ok(marketJs.indexOf('天气') === -1, '行情页 JS 不应再有天气逻辑');
    assert.ok(marketJs.indexOf('loadMarket') >= 0, '行情页应只取行情数据');
    assert.ok(marketJs.indexOf('loadCurrentLocation') >= 0, '行情页应读取统一位置（我的位置）');
    assert.ok(marketJs.indexOf('useRegion') === -1, '行情页浏览产区不应改统一位置');
    assert.ok(marketWxml.indexOf('天气') === -1, '行情页 WXML 不应渲染天气');
    assert.ok(marketWxml.indexOf('weather') === -1, '行情页 WXML 不应引用 weather');
    assert.ok(marketWxml.indexOf('onTabChange') === -1, '行情页不应再有天气/价格切换');
    assert.ok(marketWxml.indexOf('referenceBadge') >= 0 && marketWxml.indexOf('referenceHint') >= 0, '行情页应展示就近参考价标注');
    assert.ok(marketJs.indexOf('烟台') === -1 && marketWxml.indexOf('烟台') === -1, '行情页不应硬编码固定地区');

    // 首页：不再请求/展示行情；位置入口、预设快捷、参考产区标注齐全
    assert.ok(homeJs.indexOf('loadMarket') === -1, '首页 JS 不应请求行情');
    assert.ok(homeJs.indexOf('onGoMarket') === -1, '首页不应再保留行情详情入口');
    assert.ok(homeWxml.indexOf('行情') === -1, '首页 WXML 不应展示行情');
    assert.ok(homeWxml.indexOf('价格') === -1, '首页 WXML 不应展示价格');
    assert.ok(homeWxml.indexOf('销售时机') === -1, '首页决策卡不应有销售时机');
    assert.ok(homeJs.indexOf('ensureLocationPrompt') >= 0, '首页首次进入应调用 location.ensurePrompt');
    assert.ok(homeJs.indexOf('loadCurrentLocation') >= 0, '首页天气/位置应统一读 location.getCurrent');
    assert.ok(homeJs.indexOf('loadWeatherForLocation') >= 0, '首页天气应按统一位置查询（有坐标用坐标）');
    assert.ok(homeJs.indexOf('onOpenLocation') >= 0 && homeJs.indexOf('/pages/location/index') >= 0, '首页应能跳转位置设置页');
    assert.ok(homeJs.indexOf('onRelocate') >= 0 && homeJs.indexOf('useRegion') >= 0, '首页应保留使用当前定位与预设产区入口');
    assert.ok(homeJs.indexOf('烟台') === -1 && homeWxml.indexOf('烟台') === -1, '首页不应硬编码固定地区');
    assert.ok(homeWxml.indexOf('locationView.title') >= 0 && homeWxml.indexOf('locationView.badge') >= 0, '首页位置行应展示统一位置与来源标识');
    assert.ok(homeWxml.indexOf('onOpenLocation') >= 0, '首页位置行应可点击进位置设置页');
    assert.ok(homeWxml.indexOf('preset-picker') >= 0 && homeWxml.indexOf('onRegionChange') >= 0, '首页应保留预设产区快捷 picker');
    assert.ok(homeWxml.indexOf('onRelocate') >= 0, '首页应保留使用当前定位入口');
    assert.ok(homeWxml.indexOf('未绑定地块') >= 0, '首页应保留未绑定地块提示');
    // 位置文案：未选择→选择位置；预设→参考位置：产区名；订单/地块→真实地址或当前地块位置；天气→按参考产区
    assert.ok(homeVm.indexOf('选择位置') >= 0, '未选择位置应显示「选择位置」');
    assert.ok(homeVm.indexOf('参考位置：') >= 0, '预设参考产区应显示「参考位置：产区名」');
    assert.ok(homeVm.indexOf('按参考产区') >= 0, '参考产区天气应标「按参考产区」');
    assert.ok(homeVm.indexOf('我的位置（就近参考）') >= 0, '行情首项应统一「我的位置（就近参考）」');
    assert.ok(homeVm.indexOf('烟台') === -1, 'viewModel 不应硬编码固定地区');
    assert.ok(homeVm.indexOf('market: null') >= 0, '首页决策应显式传 market:null');

    // 位置设置页就绪（由 mp-geo 提供）：文件与 app.json 注册
    assert.ok(fs.existsSync(path.join(MP, 'pages/location/index.js')), '缺少位置设置页 pages/location/index.js');
    const appJson = JSON.parse(fs.readFileSync(path.join(MP, 'app.json'), 'utf8'));
    assert.ok((appJson.pages || []).indexOf('pages/location/index') >= 0, 'app.json 应注册位置设置页');

    // dailyTip 不传 market
    const tipStart = homeVm.indexOf('buildDailyTip({');
    assert.ok(tipStart >= 0, '首页应调用 buildDailyTip');
    const tipCall = homeVm.slice(tipStart, tipStart + 260);
    assert.ok(tipCall.indexOf('market') === -1, 'dailyTip 调用不应再传 market');

    // 组件注册：首页移除 line-chart，行情页保留
    const homeJson = JSON.parse(fs.readFileSync(path.join(MP, 'pages/home/index.json'), 'utf8'));
    const marketJson = JSON.parse(fs.readFileSync(path.join(MP, 'pages/market/index.json'), 'utf8'));
    assert.ok(!(homeJson.usingComponents || {})['line-chart'], '首页应移除 line-chart 注册');
    assert.ok((marketJson.usingComponents || {})['line-chart'], '行情页应保留 line-chart');
  });

  api.request = originalRequest;

  process.stdout.write('\n共 ' + passed + ' 组天气服务断言全部通过 ✓\n');
})().catch((e) => {
  api.request = originalRequest;
  process.stderr.write(String(e && e.stack ? e.stack : e) + '\n');
  process.exit(1);
});
