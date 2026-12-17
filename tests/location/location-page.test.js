// tests/location/location-page.test.js — 位置设置页 pages/location/index 运行时测试
// 运行：node tests/location/location-page.test.js
// mock wx/Page：当前统一位置展示、GPS（允许/拒绝/地址待确认）、地图选点、18 预设产区、toast+返回、不写活动地块。
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const MP = path.resolve(__dirname, '..', '..', 'miniprogram');
const storage = require(path.join(MP, 'utils/storage.js'));
const seed = require(path.join(MP, 'data/seed.js'));
const config = require(path.join(MP, 'config/index.js'));
const geo = require(path.join(MP, 'services/geo.js'));
const plots = require(path.join(MP, 'services/plots.js'));
const location = require(path.join(MP, 'services/location.js'));

const store = Object.create(null);
const log = { toast: [], nav: [], reLaunch: [], modal: [], openSetting: 0, getLocation: 0, chooseLocation: 0 };
const behavior = {
  modalConfirm: true,
  modalAnswers: [],
  locationMode: 'success',
  lat: 31.2304,
  lon: 121.4737,
  openSettingAuth: false,
  chooseMode: 'success',
  chooseResult: { latitude: 31.2304, longitude: 121.4737, address: '上海市黄浦区人民大道', name: '人民广场' },
};
const SH_CITY = { name: '上海市', adm1: '上海市', adm2: '上海市', district: '黄浦区', lat: 31.2304, lon: 121.4737 };

function resetLog() {
  log.toast.length = 0;
  log.nav.length = 0;
  log.reLaunch.length = 0;
  log.modal.length = 0;
  log.openSetting = 0;
  log.getLocation = 0;
  log.chooseLocation = 0;
}

function resetBehavior() {
  behavior.modalConfirm = true;
  behavior.modalAnswers = [];
  behavior.locationMode = 'success';
  behavior.lat = 31.2304;
  behavior.lon = 121.4737;
  behavior.openSettingAuth = false;
  behavior.chooseMode = 'success';
  behavior.chooseResult = { latitude: 31.2304, longitude: 121.4737, address: '上海市黄浦区人民大道', name: '人民广场' };
}

global.wx = {
  getStorageSync: (k) => (k in store ? store[k] : ''),
  setStorageSync: (k, v) => {
    store[k] = v;
  },
  removeStorageSync: (k) => {
    delete store[k];
  },
  getStorageInfoSync: () => ({ keys: Object.keys(store) }),
  showToast: (o) => log.toast.push((o && o.title) || ''),
  showModal: (o) => {
    log.modal.push({ title: o && o.title, content: o && o.content });
    const answer = behavior.modalAnswers.length ? behavior.modalAnswers.shift() : behavior.modalConfirm;
    setTimeout(() => {
      if (o && o.success) o.success({ confirm: !!answer, cancel: !answer });
    }, 0);
  },
  showLoading: () => {},
  hideLoading: () => {},
  vibrateShort: () => {},
  setNavigationBarTitle: () => {},
  navigateTo: (o) => log.nav.push(o.url),
  navigateBack: () => log.nav.push('back'),
  redirectTo: (o) => log.nav.push(o.url),
  reLaunch: (o) => log.reLaunch.push(o.url),
  switchTab: () => {},
  stopPullDownRefresh: () => {},
  openLocation: () => {},
  openSetting: (o) => {
    log.openSetting += 1;
    if (o && o.success) o.success({ authSetting: { 'scope.userLocation': !!behavior.openSettingAuth } });
  },
  getLocation: (o) => {
    log.getLocation += 1;
    if (behavior.locationMode === 'success') {
      setTimeout(() => o.success({ latitude: behavior.lat, longitude: behavior.lon }), 0);
    } else if (behavior.locationMode === 'deny') {
      setTimeout(() => o.fail && o.fail({ errMsg: 'getLocation:fail auth deny' }), 0);
    } else {
      setTimeout(() => o.fail && o.fail({ errMsg: 'getLocation:fail system error' }), 0);
    }
  },
  chooseLocation: (o) => {
    log.chooseLocation += 1;
    if (behavior.chooseMode === 'success') {
      setTimeout(() => o.success(Object.assign({}, behavior.chooseResult)), 0);
    } else if (behavior.chooseMode === 'cancel') {
      setTimeout(() => o.fail && o.fail({ errMsg: 'chooseLocation:fail cancel' }), 0);
    } else {
      setTimeout(() => o.fail && o.fail({ errMsg: 'chooseLocation:fail system error' }), 0);
    }
  },
};

function setByPath(obj, keyPath, value) {
  const parts = String(keyPath).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (cur[parts[i]] === undefined || cur[parts[i]] === null) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

function createPage() {
  let def = null;
  const prev = global.Page;
  global.Page = (opts) => {
    def = opts;
  };
  const abs = path.join(MP, 'pages/location/index.js');
  delete require.cache[require.resolve(abs)];
  require(abs);
  global.Page = prev;
  assert.ok(def, '页面未调用 Page()');
  const page = { data: JSON.parse(JSON.stringify(def.data || {})) };
  Object.keys(def).forEach((k) => {
    if (k !== 'data') page[k] = def[k];
  });
  page.setData = function (patch, cb) {
    Object.keys(patch || {}).forEach((k) => setByPath(page.data, k, patch[k]));
    if (typeof cb === 'function') cb.call(page);
  };
  return page;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stub(moduleObj, key, impl) {
  const original = moduleObj[key];
  moduleObj[key] = impl;
  return () => {
    moduleObj[key] = original;
  };
}

function fresh() {
  storage.clearAll();
  seed.ensure();
  if (typeof location.__resetSession === 'function') location.__resetSession();
  resetLog();
  resetBehavior();
}

let passed = 0;
const failures = [];
async function test(name, fn) {
  resetBehavior();
  resetLog();
  try {
    await fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (e) {
    failures.push({ name: name, error: e });
    console.log('  FAIL ' + name);
    console.log('       ' + (e && e.message));
  } finally {
    resetBehavior();
  }
}

(async () => {
  console.log('\n[位置设置页 pages/location 测试] ' + new Date().toISOString());

  await test('无位置时展示「尚未选择位置」+ 18 个预设产区 + 未设置徽标', async () => {
    storage.clearAll();
    if (location.__resetSession) location.__resetSession();
    resetLog();
    resetBehavior();
    const page = createPage();
    page.onLoad();
    assert.strictEqual(page.data.current.source, 'none');
    assert.strictEqual(page.data.current.sourceLabel, '未设置');
    assert.strictEqual(page.data.current.name, '尚未选择位置');
    assert.strictEqual(page.data.current.hasCoord, false);
    assert.strictEqual(page.data.current.coordText, '');
    assert.strictEqual(page.data.presets.length, 18, '应展示 18 个预设产区');
    assert.ok(page.data.presets.every((p) => !p.selected));
    assert.strictEqual(location.getCurrent().source, 'none', '页面不改统一位置');
  });

  await test('选择预设产区：source=region + 参考产区中心 → toast + 返回；不改活动地块', async () => {
    fresh();
    const before = plots.get('plot_1');
    const activeBefore = plots.getActiveId();
    const page = createPage();
    page.onLoad();
    page.onPickRegion({ currentTarget: { dataset: { key: 'luochuan' } } });
    await wait(450);
    const stored = storage.get('location', {});
    const region = config.getRegion('luochuan');
    assert.strictEqual(stored.source, 'region');
    assert.strictEqual(stored.regionKey, 'luochuan');
    assert.strictEqual(stored.regionName, region.name);
    assert.strictEqual(stored.lat, region.lat);
    assert.ok(log.toast.some((t) => t.indexOf('预设产区') >= 0), 'toast 应说明已选择预设产区：' + JSON.stringify(log.toast));
    assert.ok(log.nav.indexOf('back') >= 0, '选择后应返回上一页');
    const after = plots.get('plot_1');
    assert.strictEqual(after.lat, before.lat, '不写活动地块');
    assert.strictEqual(after.regionKey, before.regionKey);
    assert.strictEqual(plots.getActiveId(), activeBefore, '不切换当前地块');
    // 页面数据刷新
    assert.strictEqual(page.data.current.source, 'region');
    assert.strictEqual(page.data.current.name, region.name);
    assert.ok(page.data.current.address.indexOf('参考位置') >= 0, '预设产区标注为参考位置');
    const selected = page.data.presets.filter((p) => p.selected).map((p) => p.key);
    assert.deepStrictEqual(selected, ['luochuan']);
  });

  await test('使用当前位置（GPS）允许：source=gps + 真实地址；toast + 返回；不覆盖地块', async () => {
    fresh();
    const restore = stub(geo, 'reverseGeocode', () => Promise.resolve({ city: SH_CITY, source: 'qweather', reason: '' }));
    try {
      const before = plots.get('plot_1');
      const page = createPage();
      page.onLoad();
      page.onUseGps();
      await wait(450);
      const stored = storage.get('location', {});
      assert.strictEqual(stored.source, 'gps');
      assert.strictEqual(stored.lat, 31.2304);
      assert.strictEqual(stored.address, '上海市黄浦区');
      assert.strictEqual(stored.city, '上海市');
      assert.strictEqual(stored.regionName, '上海市黄浦区');
      assert.ok(log.modal.some((m) => m.content && m.content.indexOf('附近收购') >= 0), '应弹用途说明');
      assert.ok(log.toast.some((t) => t.indexOf('我的位置') >= 0), '成功 toast');
      assert.ok(log.nav.indexOf('back') >= 0, '成功后返回');
      assert.strictEqual(plots.get('plot_1').lat, before.lat, '不覆盖果园地块');
      assert.strictEqual(plots.get('plot_1').address, before.address);
      assert.strictEqual(page.data.busy, false);
    } finally {
      restore();
    }
  });

  await test('使用当前位置被拒绝：给出提示、不返回、不改位置', async () => {
    fresh();
    behavior.modalConfirm = false;
    const page = createPage();
    page.onLoad();
    page.onUseGps();
    await wait(80);
    assert.strictEqual(storage.get('location', null), null, '拒绝不写位置');
    assert.strictEqual(page.data.locating, false);
    assert.strictEqual(page.data.busy, false);
    assert.ok(page.data.tip.indexOf('未获得定位权限') >= 0 || page.data.tip.indexOf('地图') >= 0, '应给出友好提示：' + page.data.tip);
    assert.ok(log.toast.some((t) => t.indexOf('未授权定位') >= 0));
    assert.strictEqual(log.nav.indexOf('back'), -1, '拒绝不应返回');
    assert.strictEqual(location.getCurrent().source, 'plot', '仍回退活动地块');
  });

  await test('GPS 逆地理失败 + 取消地图确认：保存「我的位置（地址待确认）」并可返回', async () => {
    fresh();
    const restore = stub(geo, 'reverseGeocode', () => Promise.resolve({ city: null, source: 'none', reason: 'x' }));
    behavior.modalAnswers = [true, false]; // 允许说明 → 地址确认「先这样用」
    try {
      const page = createPage();
      page.onLoad();
      page.onUseGps();
      await wait(450);
      const stored = storage.get('location', {});
      assert.strictEqual(stored.source, 'gps');
      assert.strictEqual(stored.regionName, '我的位置（地址待确认）');
      assert.strictEqual(stored.address, '');
      assert.strictEqual(stored.city, '');
      assert.notStrictEqual(stored.regionName, config.getRegion(stored.regionKey).name, '不显示预设产区名');
      assert.ok(log.modal.some((m) => m.title === '地址解析不可用'), '应弹地址确认');
      assert.ok(log.toast.some((t) => t.indexOf('地址待确认') >= 0), 'toast 提示地址待确认：' + JSON.stringify(log.toast));
      assert.ok(log.nav.indexOf('back') >= 0);
      assert.strictEqual(plots.get('plot_1').lat, 37.3052, '不覆盖地块');
    } finally {
      restore();
    }
  });

  await test('在地图上选择位置：source=manual + 所选名称/地址；toast + 返回；不改地块', async () => {
    fresh();
    const restore = stub(geo, 'reverseGeocode', () => Promise.resolve({ city: SH_CITY, source: 'qweather', reason: '' }));
    try {
      const page = createPage();
      page.onLoad();
      page.onChooseMap();
      await wait(450);
      const stored = storage.get('location', {});
      assert.strictEqual(stored.source, 'manual');
      assert.strictEqual(stored.lat, 31.2304);
      assert.strictEqual(stored.lon, 121.4737);
      assert.strictEqual(stored.regionName, '人民广场');
      assert.strictEqual(stored.address, '上海市黄浦区人民大道');
      assert.strictEqual(stored.city, '上海市', '逆地理异步补城市');
      assert.strictEqual(log.chooseLocation, 1);
      assert.ok(log.toast.some((t) => t.indexOf('已选择位置') >= 0));
      assert.ok(log.nav.indexOf('back') >= 0);
      assert.strictEqual(plots.get('plot_1').lat, 37.3052, '不覆盖果园地块');
    } finally {
      restore();
    }
  });

  await test('地图选点取消不打扰；选点失败有提示；不支持时提示预设产区', async () => {
    fresh();
    behavior.chooseMode = 'cancel';
    let page = createPage();
    page.onLoad();
    page.onChooseMap();
    await wait(40);
    assert.strictEqual(storage.get('location', null), null);
    assert.strictEqual(page.data.busy, false);
    assert.strictEqual(log.toast.length, 0, '用户取消不打扰');
    assert.strictEqual(log.nav.indexOf('back'), -1);

    behavior.chooseMode = 'fail';
    page = createPage();
    page.onLoad();
    page.onChooseMap();
    await wait(40);
    assert.ok(log.toast.some((t) => t.indexOf('地图选点失败') >= 0));
    assert.strictEqual(storage.get('location', null), null);

    const saved = wx.chooseLocation;
    delete wx.chooseLocation;
    page.onChooseMap();
    assert.ok(log.toast.some((t) => t.indexOf('不支持地图选点') >= 0));
    wx.chooseLocation = saved;
  });

  await test('onShow 刷新：外部更新统一位置后页面显示同步', async () => {
    fresh();
    storage.set('location', { lat: 37.3052, lon: 120.8421, city: '烟台市', address: '山东省烟台市栖霞市桃村镇东坡村', regionKey: 'yantai', regionName: '山东省烟台市栖霞市桃村镇东坡村', source: 'gps', updatedAt: '2026-12-16 10:00' });
    const page = createPage();
    page.onLoad();
    assert.strictEqual(page.data.current.source, 'gps');
    assert.strictEqual(page.data.current.sourceLabel, '我的位置');
    assert.strictEqual(page.data.current.name, '山东省烟台市栖霞市桃村镇东坡村');
    assert.strictEqual(page.data.current.coordText, '37.3052, 120.8421');
    assert.strictEqual(page.data.current.hasCoord, true);
    assert.ok(page.data.current.regionLabel.indexOf('烟台栖霞') >= 0);
    // 外部切换为预设产区
    location.useRegion('luochuan');
    page.onShow();
    assert.strictEqual(page.data.current.source, 'region');
    assert.strictEqual(page.data.current.sourceLabel, '预设产区');
    assert.ok(page.data.current.name.indexOf('洛川') >= 0);
    assert.strictEqual(page.data.current.hasCoord, true, '预设产区中心坐标仍展示为参考坐标');
  });

  await test('静态：app.json 注册位置页、WXML 三种方式按钮齐全、CSS 字号 calc 化', async () => {
    const app = JSON.parse(fs.readFileSync(path.join(MP, 'app.json'), 'utf8'));
    assert.ok(app.pages.indexOf('pages/location/index') >= 0, 'app.json 应注册 pages/location/index');
    const wxml = fs.readFileSync(path.join(MP, 'pages/location/index.wxml'), 'utf8');
    assert.ok(wxml.indexOf('使用当前位置（GPS）') >= 0);
    assert.ok(wxml.indexOf('在地图上选择位置') >= 0);
    assert.ok(wxml.indexOf('选择预设产区') >= 0);
    assert.ok(wxml.indexOf('bindtap="onUseGps"') >= 0);
    assert.ok(wxml.indexOf('bindtap="onChooseMap"') >= 0);
    assert.ok(wxml.indexOf('bindtap="onPickRegion"') >= 0);
    assert.ok(wxml.indexOf('当前') >= 0 && wxml.indexOf('{{current.name}}') >= 0);
    assert.ok(wxml.indexOf('<page-meta page-style="{{pageMetaStyle}}"></page-meta>') >= 0);
    const js = fs.readFileSync(path.join(MP, 'pages/location/index.js'), 'utf8');
    assert.ok(js.indexOf("require('../../services/location')") >= 0);
    assert.ok(js.indexOf('applyToActivePlot: false') >= 0, '位置页不得写活动地块');
    const json = JSON.parse(fs.readFileSync(path.join(MP, 'pages/location/index.json'), 'utf8'));
    assert.ok(json.navigationBarTitleText, '应有导航标题');
    const wxss = fs.readFileSync(path.join(MP, 'pages/location/index.wxss'), 'utf8');
    const bare = [];
    const re = /font-size\s*:\s*([^;]+);/g;
    let mm;
    while ((mm = re.exec(wxss))) {
      const v = mm[1].trim();
      if (v.indexOf('calc(') !== 0 && v !== 'inherit') bare.push(v);
    }
    assert.deepStrictEqual(bare, [], 'WXSS 字号必须 calc 化：' + bare.join(','));
  });

  // ================= 汇总 =================
  delete global.wx;
  console.log('\n结果：通过 ' + passed + ' / ' + (passed + failures.length) + '，失败 ' + failures.length);
  if (failures.length) {
    failures.forEach((f) => {
      console.log('\n[' + f.name + ']');
      console.log(f.error && f.error.stack);
    });
    process.exit(1);
  }
})();
