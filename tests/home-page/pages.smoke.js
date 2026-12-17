// tests/home-page/pages.smoke.js — 页面级冒烟测试：Node 里 stub 掉 Page + mock 统一地点，跑 onLoad/onShow/交互
// 用法：node tests/home-page/pages.smoke.js
// 契约（第七轮统一位置）：统一位置 source = none/region/gps/manual/plot；
//   首页首次 onShow 调 ensurePrompt；顶部位置点击进 /pages/location/index；地区 picker 为预设快捷（useRegion）；
//   天气有坐标用坐标，无坐标/预设/未选择按 settings.regionKey 参考产区并标「按参考产区」；行情首项「我的位置（就近参考）」按 location，浏览 18 产区不改 location。
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const MP = path.join(__dirname, '..', '..', 'miniprogram');
const config = require(path.join(MP, 'config/index'));
const seed = require(path.join(MP, 'data/seed'));
const loader = require(path.join(MP, 'pages/home/loader'));
const {
  createLocationMock,
  noneLocation,
  regionLocation,
  gpsLocation,
  manualLocation,
} = require('./location-mock');

seed.ensure();

const configs = [];
global.Page = function (cfg) {
  configs.push(cfg);
};
const toasts = [];
const navs = [];
global.wx = {
  showToast(o) {
    toasts.push((o && o.title) || '');
  },
  navigateTo(o) {
    navs.push(o && o.url);
  },
};

function makePage(cfg) {
  const page = Object.assign({}, cfg);
  page.data = JSON.parse(JSON.stringify(cfg.data));
  page.setData = function (patch) {
    Object.keys(patch || {}).forEach((k) => {
      page.data[k] = patch[k];
    });
  };
  page.getTabBar = function () {
    return null;
  };
  return page;
}

function tick(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms || 40));
}

const pageDefs = {};

function routeOf(file) {
  if (pageDefs[file]) return makePage(pageDefs[file]);
  require(path.join(MP, file));
  assert.ok(configs.length, '页面未注册：' + file);
  pageDefs[file] = configs[configs.length - 1];
  return makePage(pageDefs[file]);
}

// 读取页面源码并去掉注释（静态约束断言用，避免注释里的说明文字干扰）
function source(file) {
  const raw = fs.readFileSync(path.join(MP, file), 'utf8');
  return raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

const yantaiIndex = config.REGIONS.findIndex((r) => r.key === 'yantai');
const luochuanIndex = config.REGIONS.findIndex((r) => r.key === 'luochuan');
const linyiIndex = config.REGIONS.findIndex((r) => r.key === 'linyi');

const GPS_YANTAI = gpsLocation({
  lat: 37.4,
  lon: 120.95,
  city: '烟台市',
  address: '山东省烟台市福山区永达街 1 号',
  regionName: '山东省烟台市福山区',
  regionKey: 'yantai',
});

(async function main() {
  // ---------- A. 未选择位置（none）+ 拒绝定位：顶部「选择位置」，天气按参考产区且明确标注 ----------
  const mockNone = createLocationMock(noneLocation());
  mockNone.__setPromptResult('deny');
  loader.__setLocationService(mockNone);
  const homeA = routeOf('pages/home/index');
  homeA.onLoad();
  homeA.onShow();
  await tick(130);
  assert.strictEqual(mockNone.__spy.ensurePrompt.length, 1, '首次 onShow 应调用 location.ensurePrompt 一次');
  assert.deepStrictEqual(mockNone.__spy.ensurePrompt[0], {}, '首次提示不应带 force');
  assert.strictEqual(homeA.data.loading, false, '首页 loading 未结束');
  assert.strictEqual(homeA.data.ready, true, '首页 ready 未置位');
  assert.ok(homeA.data.locationView, '缺少统一位置视图');
  assert.strictEqual(homeA.data.locationView.source, 'none');
  assert.strictEqual(homeA.data.locationView.title, '选择位置', '未选择位置应显示「选择位置」');
  assert.strictEqual(homeA.data.locationView.badge, '');
  assert.strictEqual(homeA.data.locationView.hasCoord, false);
  assert.strictEqual(homeA.data.locationView.isNone, true);
  assert.strictEqual(homeA.data.region.key, 'yantai', 'none 时按 settings.regionKey 参考产区');
  assert.ok(homeA.data.weather, '空位置也应有天气（参考产区）');
  assert.strictEqual(homeA.data.weather.days.length, 7);
  assert.strictEqual(homeA.data.weather.location.positionLabel, '按参考产区');
  assert.strictEqual(homeA.data.weather.location.line, '山东 · 烟台栖霞');
  assert.strictEqual(homeA.data.weather.location.fromCoord, false);
  assert.ok(homeA.data.activePlot, '当前地块标签保留');
  assert.strictEqual(homeA.data.price, undefined, '首页不应有行情');
  process.stdout.write('[ok] 首页未选择位置(none)+拒绝定位：显示「选择位置」，天气按参考产区并标注\n');

  // 行情：none → 默认「我的位置（就近参考）」用参考产区说明
  const marketA = routeOf('pages/market/index');
  marketA.onLoad();
  marketA.onShow();
  await tick(100);
  assert.strictEqual(marketA.data.regionMode, 'location');
  assert.strictEqual(marketA.data.regionIndex, 0);
  assert.strictEqual(marketA.data.regionNames.length, config.REGIONS.length + 1);
  assert.strictEqual(marketA.data.regionNames[0], '我的位置（就近参考）');
  assert.strictEqual(marketA.data.regionOptions[0].kind, 'location');
  assert.strictEqual(marketA.data.regionOptions[0].sub, '山东 · 烟台栖霞');
  assert.strictEqual(marketA.data.region.key, 'yantai', 'none 时行情用 settings.regionKey 参考产区');
  assert.strictEqual(marketA.data.price.regionName, '山东 · 烟台栖霞');
  assert.strictEqual(marketA.data.referenceBadge, '就近参考价');
  assert.strictEqual(marketA.data.referenceHint, '当前按参考产区 山东 · 烟台栖霞 的行情展示，价格仅供参考');
  assert.strictEqual('weather' in marketA.data, false);
  process.stdout.write('[ok] 行情未选择位置(none)：我的位置（就近参考）按参考产区并说明\n');

  // ---------- B. 首次定位允许（GPS）：天气/地点使用定位坐标与真实地址，旧地块坐标不覆盖 ----------
  const mockHome = createLocationMock(noneLocation());
  mockHome.__setGps(GPS_YANTAI);
  loader.__setLocationService(mockHome);
  const home = routeOf('pages/home/index');
  home.onLoad();
  home.onShow();
  await tick(140);
  assert.strictEqual(mockHome.__spy.ensurePrompt.length, 1, '首次 onShow 应调用 location.ensurePrompt 一次');
  assert.deepStrictEqual(mockHome.__spy.ensurePrompt[0], {}, '首次提示不应带 force');
  assert.strictEqual(home.data.locationView.badge, '当前定位');
  assert.strictEqual(home.data.locationView.badgeClass, 'gps');
  assert.strictEqual(home.data.locationView.title, '山东省烟台市福山区永达街 1 号');
  assert.strictEqual(home.data.locationView.hasCoord, true);
  assert.strictEqual(home.data.locationView.source, 'gps');
  assert.strictEqual(home.data.locationView.locateLabel, '重新定位');
  assert.strictEqual(home.data.region.key, 'yantai');
  assert.strictEqual(home.data.regionIndex, yantaiIndex);
  assert.ok(home.data.weather, '首页天气为空');
  assert.strictEqual(home.data.weather.days.length, 7, '首页应有 7 天预报');
  assert.strictEqual(home.data.weather.location.positionLabel, '当前定位');
  assert.strictEqual(home.data.weather.location.line, '山东省烟台市福山区永达街 1 号');
  assert.strictEqual(home.data.weather.location.coordText, '37.4000, 120.9500', '天气应使用定位坐标而非旧地块坐标');
  assert.strictEqual(home.data.weather.location.fromCoord, true);
  assert.ok(home.data.weather.location.line.indexOf('东坡 3 号园') === -1, '不应再用旧地块地址当定位');
  assert.ok(['和风天气', '示例数据'].indexOf(home.data.weather.sourceLabel) >= 0, '天气来源标签缺失');
  assert.strictEqual(home.data.weather.details.length, 6);
  assert.strictEqual(home.data.weather.minutely.bars.length, 12);
  assert.ok(home.data.activePlot, '当前地块标签保留');
  assert.strictEqual(home.data.activePlot.id, 'plot_1');
  assert.ok(home.data.activePlot.addressText.length > 0);
  assert.ok(home.data.decision && home.data.decision.hasRecord, '首页决策卡缺少记录');
  assert.strictEqual(home.data.decision.chips.length, 2, '决策 chips 应只剩适熟 + 天气');
  assert.deepStrictEqual(home.data.decision.chips.map((c) => c.label), ['适熟', '天气']);
  assert.strictEqual(home.data.decision.sellTiming, undefined, '决策卡不应再有销售时机');
  assert.strictEqual(home.data.price, undefined, '首页不应有价格卡数据');
  assert.strictEqual(home.data.footer.priceSource, undefined, '首页 footer 不应有行情来源');
  assert.ok(home.data.footer.weatherSource.length > 0);
  assert.ok(home.data.dailyTip, '首页缺少今日个性化提示');
  home.data.dailyTip.items.forEach((it) => {
    assert.ok(it.text.indexOf('行情') === -1, '今日提示不应含行情：' + it.text);
  });
  assert.strictEqual(home.data.plots.list.length, 3, '首页地块卡数量异常');
  assert.strictEqual(home.data.quickLinks.length, 6, '快捷入口应为 6 宫格');
  assert.strictEqual(home.data.quickLinks.filter((q) => q.key === 'agent')[0].label, 'Appily 农事助手');
  // 再次 onShow 不应重复自动提示（也不应改变定位）
  home.onShow();
  await tick(90);
  assert.strictEqual(mockHome.__spy.ensurePrompt.length, 1, '同一页面会话只应自动提示一次定位');
  process.stdout.write('[ok] 首页首次 ensurePrompt；允许后天气/地点使用定位（真实地址+真实坐标）\n');

  // ---------- C. 地区 picker（预设快捷）→ location.useRegion 全站同步 ----------
  home.onRegionChange({ detail: { value: luochuanIndex } });
  await tick(120);
  assert.strictEqual(mockHome.__spy.useRegion.length, 1, '选择预设参考产区应调用 location.useRegion');
  assert.strictEqual(mockHome.__spy.useRegion[0], 'luochuan');
  assert.strictEqual(home.data.region.key, 'luochuan');
  assert.strictEqual(home.data.regionIndex, luochuanIndex);
  assert.strictEqual(home.data.locationView.source, 'region');
  assert.strictEqual(home.data.locationView.badge, '参考产区');
  assert.strictEqual(home.data.locationView.title, '参考位置：陕西 · 延安洛川', '预设参考产区应显示「参考位置：产区名」');
  assert.strictEqual(home.data.weather.location.positionLabel, '按参考产区');
  assert.strictEqual(home.data.weather.location.line, '陕西 · 延安洛川');
  assert.strictEqual(home.data.weather.location.fromCoord, false);
  assert.strictEqual(home.data.decision.hasRecord, false, '切换预设产区后该地区无记录');
  assert.strictEqual(home.data.decision.emptyKind, 'no-record');
  assert.strictEqual(home.data.activePlot.id, 'plot_1', '当前地块标签仍保留');
  // 重复选择当前预设产区不重复写 location
  home.onRegionChange({ detail: { value: luochuanIndex } });
  await tick(80);
  assert.strictEqual(mockHome.__spy.useRegion.length, 1, '已在该预设产区时不应重复 useRegion');
  process.stdout.write('[ok] 首页地区 picker（预设快捷）→ location.useRegion，显示参考位置并标「按参考产区」\n');

  // ---------- D. 顶部位置点击 → 位置设置页；返回（onShow）后刷新 ----------
  navs.length = 0;
  home.onOpenLocation();
  assert.ok(navs.indexOf('/pages/location/index') >= 0, '点击位置应跳转 /pages/location/index：' + navs.join('|'));
  // 模拟位置页选了「自定义位置」（manual：真实坐标 + 地点名）后返回首页
  mockHome.__setCurrent(manualLocation());
  home.onShow();
  await tick(120);
  assert.strictEqual(home.data.locationView.badge, '自定义位置');
  assert.strictEqual(home.data.locationView.source, 'manual');
  assert.strictEqual(home.data.locationView.hasCoord, true);
  assert.strictEqual(home.data.locationView.title, '山东省济南市长清区张夏街道');
  assert.strictEqual(home.data.weather.location.positionLabel, '自定义位置');
  assert.strictEqual(home.data.weather.location.line, '山东省济南市长清区张夏街道');
  assert.strictEqual(home.data.weather.location.coordText, '36.5500, 117.1200');
  assert.strictEqual(home.data.region.key, 'linyi');
  assert.strictEqual(home.data.decision.emptyKind, 'no-record', '该参考产区无 seed 记录 → 空态');
  assert.strictEqual(mockHome.__spy.ensurePrompt.length, 1, '返回页面不应重复自动提示定位');
  process.stdout.write('[ok] 首页位置入口跳转 /pages/location/index；返回后 onShow 刷新为自定义位置\n');

  // ---------- E. 重新定位 / 使用当前定位 ----------
  mockHome.__setGps(
    gpsLocation({
      lat: 36.55,
      lon: 117.12,
      address: '山东省济南市长清区张夏街道',
      city: '济南市',
      regionKey: 'linyi',
      regionName: '山东省济南市长清区',
    })
  );
  toasts.length = 0;
  home.onRelocate();
  await tick(120);
  assert.strictEqual(mockHome.__spy.ensurePrompt.length, 2, '点击重新定位应再次调用 ensurePrompt');
  assert.strictEqual(mockHome.__spy.ensurePrompt[1].force, true, '重新定位应带 force:true');
  assert.strictEqual(home.data.region.key, 'linyi');
  assert.strictEqual(home.data.regionIndex, linyiIndex);
  assert.strictEqual(home.data.locationView.badge, '当前定位');
  assert.strictEqual(home.data.locationView.title, '山东省济南市长清区张夏街道');
  assert.strictEqual(home.data.weather.location.positionLabel, '当前定位');
  assert.strictEqual(home.data.weather.location.coordText, '36.5500, 117.1200');
  assert.ok(toasts.some((t) => t.indexOf('已更新为当前定位') >= 0), '重新定位成功应有提示：' + toasts.join('|'));
  assert.strictEqual(home.data.activePlot.id, 'plot_1');
  process.stdout.write('[ok] 首页重新定位：force 提示 → 天气/地点切到新定位（旧地块标签不覆盖）\n');

  // 拒绝定位：保持当前并给非阻塞提示
  mockHome.__setPromptResult('deny');
  const beforeRegion = home.data.region.key;
  const beforeCoord = home.data.weather.location.coordText;
  toasts.length = 0;
  home.onRelocate();
  await tick(120);
  assert.strictEqual(home.data.region.key, beforeRegion, '拒绝定位应保持当前地点');
  assert.strictEqual(home.data.weather.location.coordText, beforeCoord);
  assert.ok(toasts.some((t) => t.indexOf('未授权') >= 0 || t.indexOf('未获取') >= 0), '拒绝定位应有非阻塞提示：' + toasts.join('|'));
  mockHome.__setPromptResult('allow');
  process.stdout.write('[ok] 首页拒绝定位：保持当前地点 + 非阻塞提示\n');

  // 兼容旧版 location 存储（旧 useRegion: manual=参考产区中心，city=产区城市）→ 按预设参考产区展示
  const yRegion = config.getRegion('yantai');
  mockHome.__setCurrent({
    lat: yRegion.lat,
    lon: yRegion.lon,
    city: yRegion.city || '烟台市',
    address: '',
    regionKey: 'yantai',
    regionName: yRegion.name,
    source: 'manual',
    updatedAt: '12-15 09:00',
  });
  home.onShow();
  await tick(120);
  assert.strictEqual(home.data.locationView.source, 'region', '旧 manual 参考产区应归一为 region');
  assert.strictEqual(home.data.locationView.badge, '参考产区');
  assert.strictEqual(home.data.locationView.title, '参考位置：山东 · 烟台栖霞');
  assert.strictEqual(home.data.weather.location.positionLabel, '按参考产区');
  assert.strictEqual(home.data.weather.location.line, '山东 · 烟台栖霞');
  assert.strictEqual(home.data.weather.location.fromCoord, false);
  process.stdout.write('[ok] 旧版 manual 参考产区存储兼容：按参考位置/按参考产区展示，不当自定义位置\n');

  // ---------- F. 行情页：首项「我的位置（就近参考）」按 location 取价；浏览 18 产区不改 location ----------
  const mockMarket = createLocationMock(gpsLocation());
  loader.__setLocationService(mockMarket);
  const market = routeOf('pages/market/index');
  market.onLoad();
  market.onShow();
  await tick(120);
  assert.strictEqual(market.data.regionMode, 'location');
  assert.strictEqual(market.data.regionIndex, 0);
  assert.strictEqual(market.data.regionNames[0], '我的位置（就近参考）');
  assert.strictEqual(market.data.regionTitle, '我的位置（就近参考）');
  assert.strictEqual(market.data.regionOptions[0].kind, 'location');
  assert.strictEqual(market.data.regionOptions[0].key, '__my_location__');
  assert.strictEqual(market.data.regionOptions[0].sub, '山东省济南市长清区张夏街道');
  assert.strictEqual(market.data.regionOptions[1].kind, 'region');
  assert.strictEqual(market.data.regionOptions[1].key, config.REGIONS[0].key);
  assert.strictEqual(market.data.region.key, 'linyi');
  assert.strictEqual(market.data.price.regionName, config.getRegion('linyi').name);
  assert.strictEqual(market.data.locationLabel, '山东省济南市长清区张夏街道');
  assert.strictEqual(market.data.referenceBadge, '就近参考价');
  assert.strictEqual(
    market.data.referenceHint,
    '我的位置（山东省济南市长清区张夏街道）按就近参考产区 山西 · 运城临猗 的行情估算，价格仅供参考'
  );
  assert.strictEqual(market.data.locationView.badge, '当前定位');
  assert.ok(market.data.price);
  assert.strictEqual(market.data.price.chart.history.length, 14, '缺少 14 天历史');
  assert.strictEqual(market.data.price.chart.forecast.length, 7, '缺少 7 天预测');
  assert.strictEqual(market.data.price.forecastRows.length, 7, '缺少未来 7 天预测列表');
  assert.strictEqual(market.data.price.markets.length, 3, '缺少周边市场对比');
  assert.ok(market.data.price.trendText.indexOf('7 日预测') >= 0);
  assert.ok(market.data.footer.priceSource.length > 0);
  assert.strictEqual('weather' in market.data, false, '行情页不应再有 weather 数据');
  assert.strictEqual('tab' in market.data, false, '行情页不应再有 tab 状态');
  assert.strictEqual(mockMarket.__spy.useRegion.length, 0, '行情页不应主动改 location');
  process.stdout.write('[ok] 行情页 onLoad/onShow：默认「我的位置（就近参考）」+ 就近参考价（无 tab/无 weather）\n');

  // 品种切换
  market.onVarietyChange({ detail: { value: 4 } });
  await tick(70);
  assert.strictEqual(market.data.varietyName, '维纳斯黄金');
  assert.strictEqual(market.data.price.varietyName, '维纳斯黄金');
  assert.strictEqual(market.data.regionMode, 'location');
  assert.strictEqual(market.data.price.regionName, config.getRegion('linyi').name);
  process.stdout.write('[ok] 行情页品种切换即时刷新\n');

  // 浏览 18 预设产区：仅浏览，不改 location
  market.onRegionChange({ detail: { value: 1 + yantaiIndex } });
  await tick(70);
  assert.strictEqual(market.data.regionMode, 'region');
  assert.strictEqual(market.data.region.key, 'yantai');
  assert.strictEqual(market.data.regionIndex, 1 + yantaiIndex);
  assert.ok(market.data.price.regionName.indexOf('烟台') > 0);
  assert.strictEqual(market.data.referenceBadge, '', '浏览其他产区不标就近参考价');
  assert.strictEqual(market.data.referenceHint, '');
  assert.strictEqual(market.data.regionNames[0], '我的位置（就近参考）', '切换后首项仍保留');
  assert.strictEqual(mockMarket.__spy.useRegion.length, 0, '浏览产区不应调用 location.useRegion');
  assert.strictEqual(loader.loadCurrentLocation().regionKey, 'linyi', '浏览产区不应改变统一地点');
  process.stdout.write('[ok] 行情页切换 18 产区仅浏览（不改 location、无就近参考标注）\n');

  // 切回「我的位置（就近参考）」：用 location
  market.onRegionChange({ detail: { value: 0 } });
  await tick(70);
  assert.strictEqual(market.data.regionMode, 'location');
  assert.strictEqual(market.data.regionIndex, 0);
  assert.strictEqual(market.data.region.key, 'linyi');
  assert.strictEqual(market.data.price.regionName, config.getRegion('linyi').name);
  assert.strictEqual(market.data.referenceBadge, '就近参考价');
  assert.strictEqual(market.data.varietyName, '维纳斯黄金', '品种选择在切地区后保持');
  assert.strictEqual(mockMarket.__spy.useRegion.length, 0, '切回我的位置不写 location');
  process.stdout.write('[ok] 行情页切回「我的位置（就近参考）」按 location 取价\n');

  // 位置页改了统一位置后回到行情：从浏览产区回到「我的位置」，全站生效
  market.onRegionChange({ detail: { value: 1 + luochuanIndex } });
  await tick(70);
  assert.strictEqual(market.data.regionMode, 'region');
  assert.strictEqual(market.data.region.key, 'luochuan');
  mockMarket.__setCurrent(
    gpsLocation({
      lat: 37.4,
      lon: 120.95,
      city: '烟台市',
      address: '山东省烟台市福山区永达街 1 号',
      regionKey: 'yantai',
      regionName: '山东省烟台市福山区',
    })
  );
  market.onShow();
  await tick(90);
  assert.strictEqual(market.data.regionMode, 'location', '位置变化后行情应回到「我的位置」');
  assert.strictEqual(market.data.regionIndex, 0);
  assert.strictEqual(market.data.region.key, 'yantai', '行情跟随新的统一位置参考产区');
  assert.strictEqual(market.data.locationLabel, '山东省烟台市福山区永达街 1 号');
  assert.strictEqual(market.data.referenceBadge, '就近参考价');
  process.stdout.write('[ok] 位置页改统一位置后，行情 onShow 回到「我的位置」并跟随新位置\n');

  // 重进行情页：默认回到「我的位置」
  const marketAgain = makePage(pageDefs['pages/market/index']);
  marketAgain.onLoad();
  marketAgain.onShow();
  await tick(90);
  assert.strictEqual(marketAgain.data.regionMode, 'location');
  assert.strictEqual(marketAgain.data.regionIndex, 0);
  assert.strictEqual(marketAgain.data.region.key, 'yantai', '重进跟随当前统一位置');
  process.stdout.write('[ok] 行情页重进默认跟随统一地点\n');

  // ---------- 首页源码静态约束 ----------
  const homeJs = source('pages/home/index.js');
  const homeWxml = source('pages/home/index.wxml');
  const homeWxss = source('pages/home/index.wxss');
  const homeJson = JSON.parse(fs.readFileSync(path.join(MP, 'pages/home/index.json'), 'utf8'));
  assert.ok(homeJs.indexOf('loadMarket') === -1, '首页不应再请求行情');
  assert.ok(homeJs.indexOf('onGoMarket') === -1, '首页不应再保留行情详情入口');
  assert.ok(homeJs.indexOf('onVarietyChange') === -1, '首页不应再有品种选择');
  assert.ok(homeJs.indexOf('ensureLocationPrompt') >= 0, '首页应调用 location.ensurePrompt');
  assert.ok(homeJs.indexOf('loadCurrentLocation') >= 0, '首页天气/地点应读取 location.getCurrent');
  assert.ok(homeJs.indexOf('loadWeatherForLocation') >= 0, '首页应按统一地点取天气');
  assert.ok(homeJs.indexOf('useRegion') >= 0, '预设产区应调用 location.useRegion');
  assert.ok(homeJs.indexOf('onRelocate') >= 0, '首页应提供重新定位入口');
  assert.ok(homeJs.indexOf('onOpenLocation') >= 0 && homeJs.indexOf('/pages/location/index') >= 0, '首页应能跳转位置设置页');
  assert.ok(homeJs.indexOf('onSpeakWeather') >= 0, '首页应保留播报天气');
  assert.ok(homeJs.indexOf('voicePlaying') >= 0, '首页应有真实播报中状态');
  assert.ok(homeJs.indexOf('烟台') === -1, '首页 JS 不应硬编码固定地区');
  assert.ok(homeWxml.indexOf('播报天气') >= 0, '首页应保留「播报天气」按钮');
  ['行情', '价格', '销售时机', '问智能体', 'price', 'onGoMarket', 'line-chart', '智能体'].forEach((word) => {
    assert.ok(homeWxml.indexOf(word) === -1, '首页 WXML 不应出现「' + word + '」');
  });
  assert.ok(homeWxml.indexOf('问 Appily') >= 0, '首页应显示「问 Appily」');
  assert.ok(homeWxml.indexOf('依据本次识别与天气组合生成') >= 0, '今日提示 footer 文案应更新');
  assert.ok(homeWxml.indexOf('locationView.title') >= 0, '首页位置标题应来自统一位置');
  assert.ok(homeWxml.indexOf('locationView.badge') >= 0, '首页应展示位置来源 badge');
  assert.ok(homeWxml.indexOf('onOpenLocation') >= 0, '首页位置行应可点击进入位置设置');
  assert.ok(homeWxml.indexOf('onRelocate') >= 0, '首页 WXML 应有使用当前定位入口');
  assert.ok(homeWxml.indexOf('onRegionChange') >= 0 && homeWxml.indexOf('preset-picker') >= 0, '首页应保留预设产区快捷 picker');
  assert.ok(homeWxml.indexOf('未绑定地块') >= 0, '首页应有未绑定地块提示');
  assert.ok(homeWxml.indexOf('去建地块') >= 0, '空用户决策卡应有去建地块引导');
  assert.ok(homeWxml.indexOf('烟台') === -1, '首页 WXML 不应硬编码固定地区');
  assert.ok(homeWxml.indexOf('activePlot.badge') === -1, '首页不再用旧地块 badge 代替位置标识');
  assert.ok(homeJson.usingComponents['line-chart'] === undefined, '首页不再使用 line-chart，应移除注册');
  assert.ok(homeWxss.indexOf('.price') === -1, '首页 WXSS 应清理价格卡样式');
  assert.ok(homeWxss.indexOf('.is-up') === -1, '首页 WXSS 应清理涨跌色样式');
  process.stdout.write('[ok] 首页源码约束：位置入口/预设 picker、无行情残留、Appily 文案、保留播报天气\n');

  // ---------- 行情页源码静态约束 ----------
  const marketJs = source('pages/market/index.js');
  const marketWxml = source('pages/market/index.wxml');
  assert.ok(marketJs.indexOf('loadWeather') === -1, '行情页不应请求天气');
  assert.ok(marketJs.indexOf('onTabChange') === -1, '行情页不应再有 onTabChange');
  assert.ok(marketJs.indexOf('onSpeakWeather') === -1, '行情页不应再有 onSpeakWeather');
  assert.ok(marketJs.indexOf('onSpeakPrice') >= 0, '行情页应保留播报行情');
  assert.ok(marketJs.indexOf('voicePlaying') >= 0, '行情页应有真实播报中状态');
  assert.ok(marketJs.indexOf('loadCurrentLocation') >= 0, '行情页应读取统一地点');
  assert.ok(marketJs.indexOf('useRegion') === -1, '行情页浏览产区不应修改统一地点');
  assert.ok(marketJs.indexOf('savePrefs({ regionKey') === -1, '行情页浏览产区不应写地区偏好');
  assert.ok(marketJs.indexOf('烟台') === -1, '行情页 JS 不应硬编码固定地区');
  assert.ok(marketWxml.indexOf('播报行情') >= 0, '行情页应保留「播报行情」按钮');
  ['天气', 'weather', 'segmented', 'onTabChange', 'onSpeakWeather', 'wx-context'].forEach((word) => {
    assert.ok(marketWxml.indexOf(word) === -1, '行情页 WXML 不应出现「' + word + '」');
  });
  assert.ok(marketWxml.indexOf('regionNames') >= 0 && marketWxml.indexOf('varietyNames') >= 0, '地区/品种 picker 应常显');
  assert.ok(marketWxml.indexOf('onRegionChange') >= 0 && marketWxml.indexOf('onVarietyChange') >= 0);
  assert.ok(marketWxml.indexOf('referenceBadge') >= 0 && marketWxml.indexOf('referenceHint') >= 0, '行情页应展示就近参考价标注');
  assert.ok(marketWxml.indexOf('regionTitle') >= 0, '行情页地区筛选应显示我的位置（就近参考）');
  assert.ok(marketWxml.indexOf('烟台') === -1, '行情页 WXML 不应硬编码固定地区');
  process.stdout.write('[ok] 行情页源码约束：无天气残留、我的位置、浏览不改 location、保留播报行情\n');

  // ---------- 下拉刷新：两个页面都能重新取数并停止刷新态 ----------
  let stopped = 0;
  global.wx.stopPullDownRefresh = function () {
    stopped += 1;
  };
  home.onPullDownRefresh();
  market.onPullDownRefresh();
  await tick(140);
  assert.strictEqual(stopped, 2, '下拉刷新未调用 stopPullDownRefresh');
  assert.ok(home.data.weather && home.data.weather.days.length === 7, '下拉刷新后首页天气异常');
  assert.strictEqual(home.data.price, undefined, '下拉刷新后首页仍不应有行情');
  assert.ok(market.data.price && market.data.price.chart.history.length === 14, '下拉刷新后行情异常');
  assert.strictEqual('weather' in market.data, false, '下拉刷新后行情页仍不应有天气');
  delete global.wx.stopPullDownRefresh;
  process.stdout.write('[ok] 下拉刷新两页均正常（首页无行情 / 行情页无天气）\n');

  // 页面方法完整性（WXML 里绑定的事件都必须在 Page 上；已删除的方法必须不存在）
  const homeHandlers = [
    'onRegionChange', 'onRelocate', 'onOpenLocation', 'onQuickTap', 'onGoDetect', 'onAskAgent', 'onOrchard',
    'onSources', 'onPlotTap', 'onPlotDetect', 'onRetry', 'onSpeakWeather', 'onSpeakDailyTip',
  ];
  const marketHandlers = ['onRegionChange', 'onVarietyChange', 'onRetry', 'onSources', 'onSpeakPrice'];
  homeHandlers.forEach((fn) => assert.strictEqual(typeof home[fn], 'function', '首页缺事件 ' + fn));
  marketHandlers.forEach((fn) => assert.strictEqual(typeof market[fn], 'function', '行情页缺事件 ' + fn));
  ['onVarietyChange', 'onGoMarket'].forEach((fn) => {
    assert.strictEqual(typeof home[fn], 'undefined', '首页应删除 ' + fn);
  });
  assert.strictEqual(typeof home.onAskAgent, 'function', '问 Appily 行为不变（onAskAgent 保留）');
  assert.ok(typeof home.onPullDownRefresh === 'function');
  assert.ok(typeof market.onPullDownRefresh === 'function');
  assert.ok(typeof home.onShareAppMessage === 'function');
  assert.ok(typeof market.onShareAppMessage === 'function');
  process.stdout.write('[ok] 事件处理函数齐全、废弃方法已删除\n');

  loader.__setLocationService(null);
  process.stdout.write('\n页面冒烟测试全部通过 ✓\n');
})().catch((e) => {
  process.stderr.write(String(e && e.stack ? e.stack : e) + '\n');
  process.exit(1);
});
