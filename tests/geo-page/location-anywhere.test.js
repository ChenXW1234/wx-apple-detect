// tests/geo-page/location-anywhere.test.js — 第七轮「真实定位 + 任意果园位置 + 附近收购点」运行时测试
// 运行：node tests/geo-page/location-anywhere.test.js
// mock wx/Page：统一位置同步、无默认产区、无假 POI、GPS 地址命名兜底、位置页联动、设为地块位置、附近布局静态断言。
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const MP = path.resolve(__dirname, '..', '..', 'miniprogram');
const storage = require(path.join(MP, 'utils/storage.js'));
const seed = require(path.join(MP, 'data/seed.js'));
const plots = require(path.join(MP, 'services/plots.js'));
const geo = require(path.join(MP, 'services/geo.js'));
const locationSvc = require(path.join(MP, 'services/location.js'));
const config = require(path.join(MP, 'config/index'));

/* ---------------- mock wx ---------------- */
const store = Object.create(null);
const log = {
  toast: [],
  modal: [],
  nav: [],
  switchTab: [],
  openLocation: [],
  phone: [],
  openSetting: 0,
  stopPullDown: 0,
  getLocation: 0,
  chooseLocation: 0,
};
let modalConfirm = true;
let modalAnswers = [];
const SH_CITY = { name: '上海市', adm1: '上海市', adm2: '上海市', district: '黄浦区', lat: 31.2304, lon: 121.4737 };
const AMAP_POIS = [
  { id: 'amap_1', name: '栖霞果品批发市场', address: '山东省烟台市栖霞市庄园路 8 号', distanceM: 1500, tag: '批发市场', lat: 37.311, lon: 120.851, tel: '0535-1234567', quote: null },
  { id: 'amap_2', name: '桃村苹果收购点', address: '山东省烟台市栖霞市桃村镇', distanceM: 2600, tag: '苹果收购', lat: 37.32, lon: 120.86, tel: '', quote: null },
  { id: 'amap_3', name: '唐家泊果品市场', address: '山东省烟台市栖霞市唐家泊镇', distanceM: 4200, tag: '批发市场', lat: 37.33, lon: 120.87, tel: '', quote: null },
  { id: 'amap_4', name: '庄园苹果交易市场', address: '山东省烟台市栖霞市庄园街道', distanceM: 5600, tag: '果品交易', lat: 37.34, lon: 120.88, tel: '', quote: null },
];
const behavior = {
  getLocation: 'success', // success | deny | fail
  failFirst: 0,
  lat: 31.2304,
  lon: 121.4737,
  openSettingAuth: false,
  chooseLocation: 'success', // success | cancel | fail
  chooseResult: { latitude: 37.3088, longitude: 120.8511, address: '山东省烟台市栖霞市桃村镇西坡村', name: '西坡果园' },
  poi: 'amap', // amap | keyError | empty | network
};

function resetBehavior() {
  behavior.getLocation = 'success';
  behavior.failFirst = 0;
  behavior.lat = 31.2304;
  behavior.lon = 121.4737;
  behavior.openSettingAuth = false;
  behavior.chooseLocation = 'success';
  behavior.chooseResult = { latitude: 37.3088, longitude: 120.8511, address: '山东省烟台市栖霞市桃村镇西坡村', name: '西坡果园' };
  behavior.poi = 'amap';
  modalConfirm = true;
  modalAnswers = [];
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
    const answer = modalAnswers.length ? modalAnswers.shift() : modalConfirm;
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
  switchTab: (o) => log.switchTab.push(o.url),
  stopPullDownRefresh: () => {
    log.stopPullDown += 1;
  },
  openLocation: (o) => log.openLocation.push(o),
  makePhoneCall: (o) => log.phone.push(o && o.phoneNumber),
  openSetting: (o) => {
    log.openSetting += 1;
    if (o && o.success) o.success({ authSetting: { 'scope.userLocation': !!behavior.openSettingAuth } });
  },
  getLocation: (o) => {
    log.getLocation += 1;
    if (behavior.failFirst > 0) {
      behavior.failFirst -= 1;
      setTimeout(() => o.fail && o.fail({ errMsg: 'getLocation:fail auth deny' }), 0);
      return;
    }
    if (behavior.getLocation === 'success') {
      setTimeout(() => o.success({ latitude: behavior.lat, longitude: behavior.lon }), 0);
    } else if (behavior.getLocation === 'deny') {
      setTimeout(() => o.fail && o.fail({ errMsg: 'getLocation:fail auth deny' }), 0);
    } else {
      setTimeout(() => o.fail && o.fail({ errMsg: 'getLocation:fail system error' }), 0);
    }
  },
  chooseLocation: (o) => {
    log.chooseLocation += 1;
    if (behavior.chooseLocation === 'success') {
      setTimeout(() => o.success(Object.assign({}, behavior.chooseResult)), 0);
    } else if (behavior.chooseLocation === 'cancel') {
      setTimeout(() => o.fail && o.fail({ errMsg: 'chooseLocation:fail cancel' }), 0);
    } else {
      setTimeout(() => o.fail && o.fail({ errMsg: 'chooseLocation:fail system error' }), 0);
    }
  },
  request: (o) => {
    setTimeout(() => {
      const url = String(o.url || '');
      if (url.indexOf('/api/poi') >= 0) {
        if (behavior.poi === 'amap') {
          o.success({
            statusCode: 200,
            data: { ok: true, source: 'amap', sourceLabel: '高德地图', center: { lat: behavior.lat, lon: behavior.lon }, pois: AMAP_POIS },
          });
          return;
        }
        if (behavior.poi === 'empty') {
          o.success({ statusCode: 200, data: { ok: true, source: 'amap', sourceLabel: '高德地图', center: { lat: behavior.lat, lon: behavior.lon }, pois: [] } });
          return;
        }
        if (behavior.poi === 'keyError') {
          o.success({ statusCode: 200, data: { ok: false, source: 'unavailable', reason: 'Amap 10009: USERKEY_PLAT_NOMATCH - create a Web服务 (Web Service) key' } });
          return;
        }
        o.fail && o.fail({ errMsg: 'request:fail connect ECONNREFUSED' });
        return;
      }
      o.fail && o.fail({ errMsg: 'request:fail connect ECONNREFUSED' });
    }, 0);
  },
};

/* ---------------- Page 实例化 ---------------- */
function setByPath(obj, keyPath, value) {
  const parts = String(keyPath).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (cur[parts[i]] === undefined || cur[parts[i]] === null) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

function createPage(relPath) {
  let def = null;
  const prev = global.Page;
  global.Page = (opts) => {
    def = opts;
  };
  const abs = path.join(MP, 'pages', relPath);
  delete require.cache[require.resolve(abs)];
  require(abs);
  global.Page = prev;
  assert.ok(def, '页面未调用 Page(): ' + relPath);
  const page = { data: JSON.parse(JSON.stringify(def.data || {})) };
  Object.keys(def).forEach((k) => {
    if (k !== 'data') page[k] = def[k];
  });
  page.setData = function (patch, cb) {
    Object.keys(patch || {}).forEach((k) => setByPath(page.data, k, patch[k]));
    if (typeof cb === 'function') cb.call(page);
  };
  page.getTabBar = function () {
    return { data: { selected: -1 }, setData() {} };
  };
  return page;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resetLog() {
  log.toast.length = 0;
  log.modal.length = 0;
  log.nav.length = 0;
  log.switchTab.length = 0;
  log.openLocation.length = 0;
  log.phone.length = 0;
  log.openSetting = 0;
  log.stopPullDown = 0;
  log.getLocation = 0;
  log.chooseLocation = 0;
}

function resetStorage() {
  try {
    storage.clearAll();
  } catch (e) {
    /* ignore */
  }
}

function fresh() {
  resetStorage();
  seed.ensure();
}

function stub(moduleObj, key, impl) {
  const original = moduleObj[key];
  moduleObj[key] = impl;
  return () => {
    moduleObj[key] = original;
  };
}

function stubReverse(city) {
  return stub(geo, 'reverseGeocode', () => Promise.resolve({ city: city, source: 'qweather', reason: '' }));
}

function inputName(page, value) {
  page.onInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: value } });
}

function inputLoc(page, field, value) {
  page.onLocFieldInput({ currentTarget: { dataset: { field: field } }, detail: { value: value } });
}

function regionOptionIndex(key) {
  return config.REGIONS.findIndex((r) => r.key === key) + 1;
}

function setUnifiedGps(lat, lon, address, city) {
  return locationSvc.setCurrent({ lat: lat, lon: lon, address: address || '', city: city || '' }, { source: 'gps', applyToActivePlot: false });
}

let passed = 0;
const failures = [];
async function test(name, fn) {
  resetLog();
  resetBehavior();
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
  console.log('\n[真实定位 / 任意果园位置 / 附近收购点 运行时测试] ' + new Date().toISOString());

  // ================= 0. 静态断言 =================
  await test('app.json：定位权限声明 + 注册位置页/附近页；nearby 无参考市场文案、布局分行可换行、错误态按钮齐全', () => {
    const app = JSON.parse(fs.readFileSync(path.join(MP, 'app.json'), 'utf8'));
    assert.ok(app.permission && app.permission['scope.userLocation']);
    const desc = String(app.permission['scope.userLocation'].desc || '');
    assert.ok(desc.indexOf('位置') >= 0 && (desc.indexOf('收购') >= 0 || desc.indexOf('市场') >= 0));
    assert.ok(app.requiredPrivateInfos.indexOf('getLocation') >= 0);
    assert.ok(app.requiredPrivateInfos.indexOf('chooseLocation') >= 0);
    assert.ok(app.pages.indexOf('pages/nearby/index') >= 0);
    assert.ok(app.pages.indexOf('pages/location/index') >= 0, '应注册位置设置页');

    const wxml = fs.readFileSync(path.join(MP, 'pages/nearby/index.wxml'), 'utf8');
    const js = fs.readFileSync(path.join(MP, 'pages/nearby/index.js'), 'utf8');
    const wxss = fs.readFileSync(path.join(MP, 'pages/nearby/index.wxss'), 'utf8');
    assert.ok(wxml.indexOf('当前查询位置') >= 0, '位置卡标题');
    assert.ok(wxml.indexOf('bindtap="onUseMyLocation"') >= 0, '重新定位按钮');
    assert.ok(wxml.indexOf('bindtap="onChangeLocation"') >= 0, '更换位置按钮');
    assert.ok(wxml.indexOf('bindtap="onSetPlotLocation"') >= 0, '设为地块位置按钮');
    assert.ok(wxml.indexOf('bindtap="onRetry"') >= 0, '重试按钮');
    assert.ok(wxml.indexOf('bindtap="onGoSettings"') >= 0, '去设置按钮');
    assert.ok(wxml.indexOf('数据来源：{{sourceLabel}}') >= 0);
    assert.ok(wxml.indexOf('不会显示模拟数据') >= 0, '页脚应说明不显示模拟数据');
    assert.ok(wxml.indexOf('参考市场') < 0 && wxml.indexOf('产区参考点') < 0 && wxml.indexOf('示例数据') < 0, '不得出现参考市场/示例数据文案');
    assert.ok(js.indexOf('参考市场') < 0 && js.indexOf('示例数据') < 0 && js.indexOf('fixture') < 0, 'nearby JS 不得含参考市场兜底');
    assert.ok(js.indexOf("url: '/pages/location/index'") >= 0, '更换位置应跳位置页');
    assert.ok(wxss.indexOf('.center__actions') >= 0 && wxss.indexOf('flex-wrap: wrap') >= 0, '按钮行应可换行');
    assert.ok(wxss.indexOf('.center__hint--warn') >= 0);
    // 错误态三按钮
    const errBlock = wxml.slice(wxml.indexOf('wx:elif="{{error}}"'), wxml.indexOf('wx:elif="{{pois.length}}"'));
    assert.ok(errBlock.indexOf('onRetry') >= 0 && errBlock.indexOf('onChangeLocation') >= 0 && errBlock.indexOf('onGoSettings') >= 0, '错误态应含重试/更换位置/去设置');
    // 页面四件套齐全
    ['index.js', 'index.json', 'index.wxml', 'index.wxss'].forEach((f) => {
      assert.ok(fs.existsSync(path.join(MP, 'pages/location', f)), '缺少 pages/location/' + f);
    });
  });

  // ================= 1. plot-edit：任意位置 + 同步统一位置 =================
  await test('plot-edit：不选产区、地图选点任意坐标（上海）可保存；统一位置同步为自定义位置（不改活动地块）', async () => {
    fresh();
    behavior.chooseResult = { latitude: 31.2304, longitude: 121.4737, address: '上海市黄浦区人民大道', name: '人民广场' };
    const restore = stubReverse(SH_CITY);
    try {
      const page = createPage('plot-edit/index.js');
      page.onLoad({});
      assert.strictEqual(page.data.regionIndex, 0, '默认不指定参考产区');
      inputName(page, '上海自定义果园');
      assert.strictEqual(page.validate(), false, '无位置无地址不可保存');
      page.onChooseLocation();
      await wait(50);
      assert.strictEqual(page.data.hasLocation, true);
      assert.strictEqual(page.data.coordText, '31.2304, 121.4737');
      assert.ok(page.data.location.address.indexOf('人民大道') >= 0);
      assert.strictEqual(page.data.location.city, '上海市', '逆地理回填城市');
      const info = geo.nearestRegionInfo(31.2304, 121.4737);
      assert.strictEqual(page.data.regionSource, 'nearest');
      assert.strictEqual(page.data.regionKey, info.regionKey, '自动推导就近参考产区');
      assert.strictEqual(page.data.regionIndex, 0, 'picker 仍为「不指定」');
      assert.ok(page.data.saveRegionName.indexOf('人民大道') >= 0, 'regionName 用真实地址');
      assert.notStrictEqual(page.data.saveRegionName, config.getRegion(info.regionKey).name);
      // 统一位置同步（applyToActivePlot:false → 活动地块 plot_1 不变）
      const unified = storage.get('location', null);
      assert.ok(unified, '选点后应同步统一位置');
      assert.strictEqual(unified.source, 'manual');
      assert.strictEqual(unified.lat, 31.2304);
      assert.ok(unified.address.indexOf('人民大道') >= 0);
      assert.strictEqual(unified.regionKey, info.regionKey);
      assert.strictEqual(plots.get('plot_1').lat, 37.3052, '不应改活动地块');
      assert.strictEqual(page.validate(), true);
      page.onSubmit();
      const saved = plots.list().filter((p) => p.name === '上海自定义果园')[0];
      assert.ok(saved, '任意坐标地块应保存成功');
      assert.strictEqual(saved.lat, 31.2304);
      assert.strictEqual(saved.regionSource, 'nearest');
      assert.strictEqual(saved.regionKey, info.regionKey);
      assert.strictEqual(saved.locationSource, '地图选点');
    } finally {
      restore();
    }
  });

  await test('plot-edit：使用当前定位（任意坐标）+ 逆地理 → 保存真实城市/地址；统一位置 source=gps，不改活动地块', async () => {
    fresh();
    behavior.lat = 31.2304;
    behavior.lon = 121.4737;
    const restore = stubReverse(SH_CITY);
    try {
      const page = createPage('plot-edit/index.js');
      page.onLoad({});
      inputName(page, '定位自定义园');
      page.onUseCurrentLocation();
      await wait(70);
      assert.strictEqual(page.data.hasLocation, true);
      assert.strictEqual(page.data.coordText, '31.2304, 121.4737');
      assert.strictEqual(page.data.locationVia, '当前定位');
      assert.strictEqual(page.data.location.city, '上海市');
      assert.strictEqual(page.data.location.address, '上海市黄浦区', '逆地理地址回填');
      const unified = storage.get('location', {});
      assert.strictEqual(unified.source, 'gps');
      assert.strictEqual(unified.address, '上海市黄浦区');
      assert.strictEqual(unified.city, '上海市');
      assert.strictEqual(plots.get('plot_1').lat, 37.3052, '不应改活动地块');
      page.onSubmit();
      const saved = plots.list().filter((p) => p.name === '定位自定义园')[0];
      assert.ok(saved);
      assert.strictEqual(saved.lat, 31.2304);
      assert.strictEqual(saved.regionName, '上海市黄浦区');
      assert.strictEqual(saved.locationSource, '当前定位');
    } finally {
      restore();
    }
  });

  await test('plot-edit：仅手填地址（无坐标）可保存，且不更新统一位置', async () => {
    fresh();
    const page = createPage('plot-edit/index.js');
    page.onLoad({});
    inputName(page, '仅地址园');
    assert.strictEqual(page.validate(), false);
    assert.ok(page.data.errors.address);
    inputLoc(page, 'address', '云南省昭通市昭阳区某村');
    assert.strictEqual(page.data.errors.address, '');
    assert.strictEqual(page.data.hasLocation, false);
    assert.strictEqual(page.validate(), true, '有地址即可保存');
    assert.strictEqual(storage.get('location', null), null, '仅手填地址不更新统一位置');
    assert.strictEqual(page.data.regionSource, '');
    page.onSubmit();
    const saved = plots.list().filter((p) => p.name === '仅地址园')[0];
    assert.ok(saved);
    assert.strictEqual(saved.lat, undefined);
    assert.strictEqual(saved.address, '云南省昭通市昭阳区某村');
    assert.strictEqual(saved.regionKey, '');
    assert.strictEqual(saved.regionName, '云南省昭通市昭阳区某村');
  });

  await test('plot-edit：无位置无地址不可保存（不写坏数据）', async () => {
    fresh();
    const before = plots.list().length;
    const page = createPage('plot-edit/index.js');
    page.onLoad({});
    inputName(page, '只有名字的园');
    assert.strictEqual(page.validate(), false);
    assert.ok(page.data.errors.address);
    page.onSubmit();
    assert.strictEqual(plots.list().length, before, '校验失败不应保存');
    assert.ok(log.toast.some((t) => t.indexOf('请绑定果园位置') >= 0));
    inputLoc(page, 'city', '昭通市');
    assert.strictEqual(page.validate(), true, '只填城市也可作为地址');
  });

  await test('plot-edit：手动选产区 + 地图坐标 → regionSource=manual；统一位置仍为自定义位置（不冒充预设产区）', async () => {
    fresh();
    behavior.chooseResult = { latitude: 31.2304, longitude: 121.4737, address: '上海市黄浦区人民大道', name: '人民广场' };
    const restore = stubReverse(SH_CITY);
    try {
      const page = createPage('plot-edit/index.js');
      page.onLoad({});
      inputName(page, '手动产区园');
      page.onRegionChange({ detail: { value: regionOptionIndex('luochuan') } });
      assert.strictEqual(page.data.regionSource, 'manual');
      page.onChooseLocation();
      await wait(50);
      assert.strictEqual(page.data.regionSource, 'manual', '手动参考产区不被自动推导覆盖');
      assert.strictEqual(page.data.regionKey, 'luochuan');
      const unified = storage.get('location', {});
      assert.strictEqual(unified.source, 'manual', '地图选点统一位置为自定义位置');
      assert.strictEqual(unified.lat, 31.2304);
      page.onSubmit();
      const saved = plots.list().filter((p) => p.name === '手动产区园')[0];
      assert.ok(saved);
      assert.strictEqual(saved.regionSource, 'manual');
      assert.strictEqual(saved.regionKey, 'luochuan');
      assert.strictEqual(saved.regionName, config.getRegion('luochuan').name);
      assert.strictEqual(saved.lat, 31.2304);
    } finally {
      restore();
    }
  });

  await test('plot-edit：地区中心 → 统一位置 source=region（预设产区），保存 regionSource=manual', async () => {
    fresh();
    const page = createPage('plot-edit/index.js');
    page.onLoad({});
    inputName(page, '地区中心园');
    page.onRegionChange({ detail: { value: regionOptionIndex('luochuan') } });
    page.onUseRegionCenter();
    const luo = config.getRegion('luochuan');
    assert.strictEqual(page.data.hasLocation, true);
    assert.strictEqual(page.data.coordText, luo.lat.toFixed(4) + ', ' + luo.lon.toFixed(4));
    const unified = storage.get('location', {});
    assert.strictEqual(unified.source, 'region', '地区中心同步为预设产区（不冒充定位）');
    assert.strictEqual(unified.regionKey, 'luochuan');
    assert.strictEqual(unified.regionName, luo.name);
    page.onSubmit();
    const saved = plots.list().filter((p) => p.name === '地区中心园')[0];
    assert.ok(saved);
    assert.strictEqual(saved.regionSource, 'manual');
    assert.strictEqual(saved.regionKey, 'luochuan');
    assert.strictEqual(saved.regionName, luo.name);
  });

  await test('plot-edit：旧地块（regionKey 有值、无坐标）兼容回显与保存', async () => {
    resetStorage();
    storage.set('plots', [
      { id: 'plot_old', name: '旧数据园', varietyKey: 'fuji', varietyName: '红富士', treeAge: 6, areaMu: 3, treeCount: 100, regionKey: 'yantai', regionName: config.getRegion('yantai').name, createdAt: '2025-01-01 09:00', updatedAt: '2025-01-01 09:00' },
    ]);
    storage.set('settings', { activePlotId: 'plot_old' });
    const page = createPage('plot-edit/index.js');
    page.onLoad({ id: 'plot_old' });
    assert.strictEqual(page.data.hasLocation, false);
    assert.strictEqual(page.data.regionIndex, regionOptionIndex('yantai'));
    assert.strictEqual(page.data.regionSource, 'manual');
    assert.strictEqual(page.validate(), false, '旧地块无位置无地址需补地址');
    inputLoc(page, 'address', '山东省烟台市栖霞市旧村');
    assert.strictEqual(page.validate(), true);
    page.onSubmit();
    const saved = plots.get('plot_old');
    assert.strictEqual(saved.lat, undefined);
    assert.strictEqual(saved.address, '山东省烟台市栖霞市旧村');
    assert.strictEqual(saved.regionKey, 'yantai');
    assert.strictEqual(saved.regionSource, 'manual');
    assert.strictEqual(storage.get('location', null), null, '仅手填地址/未选点不应更新统一位置');
  });

  await test('plot-edit：编辑旧地块未改位置 → 不覆盖统一位置（预置 GPS 上海保持不变）', async () => {
    fresh();
    setUnifiedGps(31.2304, 121.4737, '上海市黄浦区', '上海市');
    const page = createPage('plot-edit/index.js');
    page.onLoad({ id: 'plot_2' });
    assert.strictEqual(page.data.hasLocation, true);
    page.onInput({ currentTarget: { dataset: { field: 'treeCount' } }, detail: { value: '300' } });
    page.onSubmit();
    const saved = plots.get('plot_2');
    assert.strictEqual(saved.treeCount, 300);
    assert.strictEqual(saved.lat, 37.2901, '未重新选点保留原坐标');
    assert.strictEqual(saved.lon, 120.8612);
    const unified = storage.get('location', {});
    assert.strictEqual(unified.source, 'gps', '编辑未改位置不应覆盖统一位置');
    assert.strictEqual(unified.lat, 31.2304);
    assert.strictEqual(unified.address, '上海市黄浦区');
  });

  await test('plot-edit：定位被拒绝 → 引导手动选点/城市搜索；不支持定位环境有提示，不崩溃', async () => {
    fresh();
    behavior.getLocation = 'deny';
    modalConfirm = false;
    const page = createPage('plot-edit/index.js');
    page.onLoad({});
    inputName(page, '被拒定位园');
    page.onUseCurrentLocation();
    await wait(40);
    assert.strictEqual(page.data.hasLocation, false, '拒绝授权不应写入坐标');
    assert.ok(log.modal.length >= 1);
    const m = log.modal[0];
    assert.ok(m.content.indexOf('手动选点') >= 0, '引导文案应包含手动选点：' + m.content);
    assert.ok(m.content.indexOf('设置') >= 0, '引导文案应提示可在设置开启：' + m.content);
    assert.strictEqual(storage.get('location', null), null);
    const saved = wx.getLocation;
    delete wx.getLocation;
    page.onUseCurrentLocation();
    assert.ok(log.toast.some((t) => t.indexOf('不支持定位') >= 0));
    wx.getLocation = saved;
  });

  // ================= 2. nearby：统一位置 / 无假 POI / 错误态 =================
  await test('nearby：默认中心=统一位置（我的位置）；高德可用时展示真实 POI/来源/导航', async () => {
    fresh();
    setUnifiedGps(31.2304, 121.4737, '上海市黄浦区', '上海市');
    behavior.poi = 'amap';
    const page = createPage('nearby/index.js');
    page.onLoad({});
    assert.strictEqual(page.data.centerSource, 'mine');
    assert.strictEqual(page.data.centerKind, 'gps');
    assert.strictEqual(page.data.centerLabel, '我的位置');
    assert.strictEqual(page.data.centerCoordText, '31.2304, 121.4737');
    assert.strictEqual(page.data.centerAddress, '上海市黄浦区');
    assert.strictEqual(page.data.centerCanSetPlot, true);
    await wait(80);
    assert.strictEqual(page.data.source, 'amap');
    assert.strictEqual(page.data.sourceLabel, '高德地图');
    assert.strictEqual(page.data.pois.length, 4);
    assert.strictEqual(page.data.error, '');
    assert.strictEqual(page.data.pois[0].distanceText, '1.5 km');
    page.onNavigate({ currentTarget: { dataset: { index: 0 } } });
    assert.strictEqual(log.openLocation.length, 1);
    assert.strictEqual(log.openLocation[0].latitude, 37.311);
    page.onCall({ currentTarget: { dataset: { index: 0 } } });
    assert.strictEqual(log.phone[0], '0535-1234567');
    // 半径切换重新查询
    page.onTapRadius({ currentTarget: { dataset: { index: 0 } } });
    assert.strictEqual(page.data.radiusLabel, '5 km');
    await wait(40);
    assert.strictEqual(page.data.radiusMeters, 5000);
  });

  await test('nearby：无统一位置且活动地块有坐标 → getCurrent 回退当前地块（当前地块徽标）', async () => {
    fresh();
    behavior.poi = 'amap';
    const page = createPage('nearby/index.js');
    page.onLoad({});
    assert.strictEqual(page.data.centerSource, 'plot');
    assert.strictEqual(page.data.centerKind, 'plot');
    assert.strictEqual(page.data.centerLabel, '当前地块');
    assert.strictEqual(page.data.centerCoordText, '37.3052, 120.8421');
    await wait(60);
    assert.strictEqual(page.data.source, 'amap');
    assert.strictEqual(page.data.pois.length, 4);
  });

  await test('nearby：未选择位置（none）→ 提示先选择位置、不查 POI、不强行用活动地块', async () => {
    resetStorage();
    const p = plots.save({ name: '没定位的园', varietyKey: 'fuji', treeCount: 100, treeAge: 6 });
    plots.setActiveId(p.id);
    let calls = 0;
    const restore = stub(geo, 'getNearbyPoi', () => {
      calls += 1;
      return Promise.resolve({ source: 'amap', sourceLabel: '高德地图', center: null, pois: [], reason: '' });
    });
    try {
      const page = createPage('nearby/index.js');
      page.onLoad({});
      await wait(30);
      assert.strictEqual(page.data.centerSource, 'none');
      assert.strictEqual(page.data.centerLabel, '未设置');
      assert.strictEqual(page.data.emptyType, 'no-location');
      assert.strictEqual(page.data.emptyTitle, '尚未选择位置');
      assert.ok(page.data.emptyDesc.indexOf('更换位置') >= 0);
      assert.strictEqual(calls, 0, '未选择位置不应调用 POI 查询');
      page.onEmptyAction();
      assert.ok(log.nav.some((u) => u.indexOf('/pages/location/index') >= 0), '空态动作应跳位置设置页');
    } finally {
      restore();
    }
  });

  await test('nearby：无地块且无统一位置 → 尚未选择位置空态；位置页选点返回后自动查询', async () => {
    resetStorage();
    behavior.poi = 'amap';
    const page = createPage('nearby/index.js');
    page.onLoad({});
    assert.strictEqual(page.data.hasPlot, false);
    assert.strictEqual(page.data.centerSource, 'none');
    assert.strictEqual(page.data.emptyType, 'no-plot');
    assert.strictEqual(page.data.emptyTitle, '尚未选择位置');
    // 模拟用户去位置页选择预设产区后返回
    locationSvc.useRegion('yantai');
    page.onShow();
    await wait(60);
    assert.strictEqual(page.data.centerSource, 'region');
    assert.strictEqual(page.data.centerKind, 'region');
    assert.strictEqual(page.data.centerLabel, '预设产区');
    assert.strictEqual(page.data.centerIsReference, true);
    assert.strictEqual(page.data.centerCanSetPlot, false);
    assert.ok(page.data.centerHint.indexOf('参考位置') >= 0);
    assert.ok(page.data.pois.length > 0, '返回后应按新位置重新查询');
    assert.strictEqual(page.data.emptyType, '');
  });

  await test('nearby：高德不可用（无后端）→ 错误态 + 原因 + 重试/更换位置/去设置，绝不显示模拟数据', async () => {
    fresh();
    behavior.poi = 'network';
    const page = createPage('nearby/index.js');
    page.onLoad({});
    await wait(60);
    assert.strictEqual(page.data.source, 'none');
    assert.strictEqual(page.data.pois.length, 0, '无数据不得伪造');
    assert.ok(page.data.error && page.data.error.length > 0, '应显示错误原因');
    assert.ok(page.data.error.indexOf('后端') >= 0 || page.data.error.indexOf('网络') >= 0 || page.data.error.indexOf('无法') >= 0, page.data.error);
    assert.strictEqual(page.data.emptyType, '');
    page.onChangeLocation();
    assert.ok(log.nav.some((u) => u.indexOf('/pages/location/index') >= 0), '更换位置应跳位置页');
    page.onGoSettings();
    assert.ok(log.switchTab.some((u) => u.indexOf('/pages/mine/index') >= 0), '去设置应跳我的页');
    // 重试仍失败但流程正常
    page.onRetry();
    await wait(40);
    assert.strictEqual(page.data.source, 'none');
    assert.ok(page.data.error.length > 0);
  });

  await test('nearby：高德 Key 10009 → 错误态显示可读 Key 提示（不生成参考市场）', async () => {
    fresh();
    behavior.poi = 'keyError';
    const page = createPage('nearby/index.js');
    page.onLoad({});
    await wait(60);
    assert.strictEqual(page.data.source, 'none');
    assert.strictEqual(page.data.sourceLabel, '查询失败');
    assert.deepStrictEqual(page.data.pois, []);
    assert.ok(page.data.error.indexOf('Web 服务') >= 0 || page.data.error.indexOf('Web服务') >= 0, '应提示 Web 服务 Key：' + page.data.error);
    assert.ok(page.data.error.indexOf('server/.env') >= 0 && page.data.error.indexOf('重启后端') >= 0, page.data.error);
  });

  await test('nearby：高德返回 0 条 → 空态提示，扩大半径后展示真实结果', async () => {
    fresh();
    behavior.poi = 'empty';
    const page = createPage('nearby/index.js');
    page.onLoad({});
    await wait(60);
    assert.strictEqual(page.data.source, 'amap');
    assert.strictEqual(page.data.emptyType, 'no-result');
    assert.strictEqual(page.data.emptyTitle, '附近没有找到收购点');
    assert.ok(page.data.emptyAction.indexOf('20 km') >= 0);
    behavior.poi = 'amap';
    page.onEmptyAction();
    await wait(60);
    assert.strictEqual(page.data.radiusMeters, 20000);
    assert.strictEqual(page.data.emptyType, '');
    assert.strictEqual(page.data.pois.length, 4);
  });

  // ================= 3. nearby：当前位置 / 指定地块 / 设为地块位置 =================
  await test('nearby：指定 plotId → 地块坐标优先（当前地块）；重新定位 → 我的位置且不改地块；设为地块位置才写地块', async () => {
    fresh();
    setUnifiedGps(31.2304, 121.4737, '上海市黄浦区', '上海市');
    behavior.poi = 'amap';
    const page = createPage('nearby/index.js');
    page.onLoad({ plotId: 'plot_1' });
    await wait(60);
    assert.strictEqual(page.data.centerSource, 'plot', '带 plotId 以地块坐标为准');
    assert.strictEqual(page.data.centerLabel, '当前地块');
    assert.strictEqual(page.data.centerCoordText, '37.3052, 120.8421');
    let unified = storage.get('location', {});
    assert.strictEqual(unified.lat, 31.2304, '?plotId= 不应改统一位置');
    assert.strictEqual(unified.source, 'gps');
    // 重新定位：更新统一位置 + 查询中心，但绝不改地块
    behavior.lat = 31.9;
    behavior.lon = 121.1;
    const restore = stubReverse(SH_CITY);
    try {
      page.onUseMyLocation();
      await wait(90);
    } finally {
      restore();
    }
    assert.strictEqual(page.data.centerSource, 'mine');
    assert.strictEqual(page.data.centerLabel, '我的位置');
    assert.strictEqual(page.data.centerCoordText, '31.9000, 121.1000');
    assert.strictEqual(plots.get('plot_1').lat, 37.3052, 'GPS 不覆盖果园地块');
    assert.strictEqual(plots.get('plot_1').locationSource || '', '', '地块位置来源不应被 GPS 改写');
    unified = storage.get('location', {});
    assert.strictEqual(unified.source, 'gps');
    assert.strictEqual(unified.lat, 31.9);
    assert.strictEqual(page.data.centerCanSetPlot, true);

    // 设为地块位置：二次确认 → 写回该地块 + 统一位置
    modalConfirm = true;
    page.onSetPlotLocation();
    await wait(40);
    const hit = log.modal.filter((m) => m.title === '设为地块位置')[0];
    assert.ok(hit, '应弹出二次确认');
    assert.ok(hit.content.indexOf('东坡 3 号园') >= 0);
    const saved = plots.get('plot_1');
    assert.strictEqual(saved.name, '东坡 3 号园', '只更新位置，不动名称');
    assert.strictEqual(saved.lat, 31.9);
    assert.strictEqual(saved.lon, 121.1);
    assert.strictEqual(saved.locationSource, '当前定位');
    assert.strictEqual(saved.regionSource, 'nearest');
    assert.ok(log.toast.some((t) => t.indexOf('已设为地块位置') >= 0));
    assert.strictEqual(page.data.plot.lat, 31.9, '页面地块数据同步刷新');
    assert.strictEqual(page.data.centerSource, 'plot');
    assert.strictEqual(page.data.centerLabel, '当前地块');
  });

  await test('nearby：设为地块位置取消不改地块；无地块时提示先创建', async () => {
    fresh();
    setUnifiedGps(31.2304, 121.4737, '上海市黄浦区', '上海市');
    behavior.poi = 'amap';
    const page = createPage('nearby/index.js');
    page.onLoad({});
    await wait(60);
    assert.strictEqual(page.data.centerSource, 'mine');
    modalConfirm = false;
    page.onSetPlotLocation();
    await wait(40);
    const before = plots.get('plot_1');
    assert.strictEqual(before.lat, 37.3052, '取消后不改地块');
    assert.strictEqual(before.lon, 120.8421);

    // 无地块：提示创建
    resetStorage();
    setUnifiedGps(31.2304, 121.4737, '上海市黄浦区', '上海市');
    const page2 = createPage('nearby/index.js');
    page2.onLoad({});
    await wait(60);
    assert.strictEqual(page2.data.hasPlot, false);
    modalConfirm = true;
    page2.onSetPlotLocation();
    await wait(40);
    assert.ok(log.modal.some((m) => m.title === '还没有地块'));
    assert.ok(log.nav.some((u) => u.indexOf('/pages/plot-edit/index') >= 0));
    assert.strictEqual(plots.list().length, 0);
  });

  await test('nearby：定位拒绝 → 弹窗引导；未开启权限提示；开启后重试成功（不改地块）', async () => {
    fresh();
    setUnifiedGps(31.2304, 121.4737, '上海市黄浦区', '上海市');
    behavior.poi = 'amap';
    const page = createPage('nearby/index.js');
    page.onLoad({});
    await wait(60);
    assert.strictEqual(page.data.centerSource, 'mine');

    // 1) 拒绝 + 不点「去设置」：保持原位置
    behavior.getLocation = 'deny';
    modalConfirm = false;
    page.onUseMyLocation();
    await wait(50);
    assert.strictEqual(page.data.myLocating, false);
    assert.ok(log.modal.length >= 1, '拒绝应弹窗引导');
    const guide = log.modal[log.modal.length - 1];
    assert.ok(guide.content.indexOf('设置') >= 0 && guide.content.indexOf('选点') >= 0, guide.content);
    assert.strictEqual(log.openSetting, 0);
    assert.strictEqual(page.data.centerCoordText, '31.2304, 121.4737');

    // 2) 拒绝 + 去设置但未开启：toast 提示
    modalConfirm = true;
    behavior.openSettingAuth = false;
    page.onUseMyLocation();
    await wait(50);
    assert.strictEqual(log.openSetting, 1);
    assert.ok(log.toast.some((t) => t.indexOf('未开启定位权限') >= 0));

    // 3) 拒绝 → 去设置开启 → 重试一次成功
    behavior.getLocation = 'success';
    behavior.failFirst = 1;
    behavior.openSettingAuth = true;
    behavior.lat = 31.5;
    behavior.lon = 121.5;
    const restore = stubReverse(SH_CITY);
    try {
      page.onUseMyLocation();
      await wait(160);
    } finally {
      restore();
    }
    assert.strictEqual(page.data.centerCoordText, '31.5000, 121.5000');
    assert.strictEqual(page.data.centerLabel, '我的位置');
    assert.strictEqual(plots.get('plot_1').lat, 37.3052, 'GPS 不覆盖地块');
    const unified = storage.get('location', {});
    assert.strictEqual(unified.source, 'gps');
    assert.strictEqual(unified.lat, 31.5);
  });

  await test('nearby：GPS 逆地理失败 + 取消地图确认 → 我的位置（地址待确认），不显示坐标/参考产区名', async () => {
    fresh();
    setUnifiedGps(31.2304, 121.4737, '上海市黄浦区', '上海市');
    behavior.poi = 'amap';
    behavior.lat = 31.9;
    behavior.lon = 121.1;
    modalAnswers = [false]; // 地址解析不可用 → 先这样用
    const restore = stub(geo, 'reverseGeocode', () => Promise.resolve({ city: null, source: 'none', reason: 'x' }));
    try {
      const page = createPage('nearby/index.js');
      page.onLoad({});
      await wait(40);
      page.onUseMyLocation();
      await wait(160);
      const unified = storage.get('location', {});
      assert.strictEqual(unified.source, 'gps');
      assert.strictEqual(unified.regionName, '我的位置（地址待确认）');
      assert.strictEqual(unified.address, '');
      assert.strictEqual(page.data.centerSource, 'mine');
      assert.strictEqual(page.data.centerLabel, '我的位置');
      assert.strictEqual(page.data.centerAddress, '', '不把坐标/预设产区名当地址');
      assert.strictEqual(page.data.centerCoordText, '31.9000, 121.1000');
      assert.ok(log.modal.some((m) => m.title === '地址解析不可用'));
      assert.ok(log.toast.some((t) => t.indexOf('地址待确认') >= 0), JSON.stringify(log.toast));
      assert.strictEqual(plots.get('plot_1').lat, 37.3052, '不改地块');
    } finally {
      restore();
    }
  });

  await test('nearby：预设产区中心 → 徽标预设产区/参考位置提示；不可设为地块位置（不写假位置）', async () => {
    fresh();
    locationSvc.useRegion('luochuan');
    const luo = config.getRegion('luochuan');
    behavior.poi = 'amap';
    let captured = null;
    const restore = stub(geo, 'getNearbyPoi', (opts) => {
      captured = opts;
      return Promise.resolve({ source: 'amap', sourceLabel: '高德地图', center: { lat: opts.lat, lon: opts.lon }, pois: AMAP_POIS, reason: '' });
    });
    try {
      const page = createPage('nearby/index.js');
      page.onLoad({});
      await wait(40);
      assert.strictEqual(page.data.centerSource, 'region');
      assert.strictEqual(page.data.centerKind, 'region');
      assert.strictEqual(page.data.centerLabel, '预设产区');
      assert.strictEqual(page.data.centerIsReference, true);
      assert.strictEqual(page.data.centerCanSetPlot, false);
      assert.ok(page.data.centerHint.indexOf('参考位置') >= 0);
      assert.strictEqual(captured.lat, luo.lat, '以预设产区中心为圆心查询');
      page.onSetPlotLocation();
      await wait(20);
      assert.ok(log.toast.some((t) => t.indexOf('预设产区只是参考位置') >= 0));
      assert.strictEqual(plots.get('plot_1').lat, 37.3052, '不把预设产区中心写成地块位置');
    } finally {
      restore();
    }
  });

  await test('nearby：更换位置跳位置页；位置页选点返回 onShow 后以新位置刷新', async () => {
    fresh();
    setUnifiedGps(31.2304, 121.4737, '上海市黄浦区', '上海市');
    behavior.poi = 'amap';
    const page = createPage('nearby/index.js');
    page.onLoad({});
    await wait(60);
    page.onChangeLocation();
    assert.ok(log.nav.some((u) => u.indexOf('/pages/location/index') >= 0));
    // 模拟在位置页选择预设产区后返回
    locationSvc.useRegion('luochuan');
    const calls = [];
    const restore = stub(geo, 'getNearbyPoi', (opts) => {
      calls.push(opts);
      return Promise.resolve({ source: 'amap', sourceLabel: '高德地图', center: { lat: opts.lat, lon: opts.lon }, pois: AMAP_POIS, reason: '' });
    });
    try {
      page.onShow();
      await wait(40);
      assert.strictEqual(page.data.centerSource, 'region');
      assert.strictEqual(page.data.centerLabel, '预设产区');
      assert.ok(page.data.centerAddress.indexOf('参考位置') >= 0);
      assert.strictEqual(calls[calls.length - 1].lat, config.getRegion('luochuan').lat);
    } finally {
      restore();
    }
  });

  // ================= 4. plot-detail：自定义位置 / 高德 POI / 无假点 =================
  await test('plot-detail：自定义任意位置显示地址/坐标/参考产区/来源；高德 POI 最多 3 条', async () => {
    fresh();
    const info = geo.nearestRegionInfo(31.2304, 121.4737);
    const custom = plots.save({
      name: '上海自定义园',
      varietyKey: 'fuji',
      treeAge: 6,
      treeCount: 120,
      lat: 31.2304,
      lon: 121.4737,
      address: '上海市黄浦区人民大道',
      city: '上海市',
      regionKey: info.regionKey,
      regionName: '上海市黄浦区人民大道',
      regionSource: 'nearest',
      locationSource: '地图选点',
    });
    behavior.poi = 'amap';
    const page = createPage('plot-detail/index.js');
    page.onLoad({ id: custom.id });
    page.onShow();
    assert.strictEqual(page.data.hasLocation, true);
    assert.strictEqual(page.data.locationText, '上海市黄浦区人民大道');
    assert.strictEqual(page.data.coordText, '31.2304, 121.4737');
    assert.strictEqual(page.data.regionSource, 'nearest');
    assert.ok(page.data.regionLabel.indexOf('就近参考') >= 0);
    assert.strictEqual(page.data.metaRegionText, '上海市黄浦区人民大道');
    assert.strictEqual(page.data.locationSourceText, '地图选点');
    const labels = page.data.infoRows.map((r) => r.label);
    assert.ok(labels.indexOf('参考产区') >= 0);
    assert.ok(labels.indexOf('位置来源') >= 0);
    await wait(80);
    assert.strictEqual(page.data.poiSource, 'amap');
    assert.strictEqual(page.data.poiList.length, 3, '最多 3 条');
    assert.strictEqual(page.data.poiCount, 4);
    page.onOpenMap();
    assert.strictEqual(log.openLocation[0].latitude, 31.2304);
    page.onOpenNearby();
    assert.ok(log.nav.some((u) => u.indexOf('/pages/nearby/index?plotId=' + custom.id) >= 0));
  });

  await test('plot-detail：高德不可用显示错误态 + 重试，不显示参考市场', async () => {
    fresh();
    behavior.poi = 'network';
    const page = createPage('plot-detail/index.js');
    page.onLoad({ id: 'plot_1' });
    page.onShow();
    await wait(70);
    assert.strictEqual(page.data.poiSource, 'none');
    assert.deepStrictEqual(page.data.poiList, [], '失败时不展示模拟 POI');
    assert.ok(page.data.poiError && page.data.poiError.indexOf('后端') >= 0 || page.data.poiError.indexOf('网络') >= 0, page.data.poiError);
    behavior.poi = 'amap';
    page.onRetryPoi();
    await wait(60);
    assert.strictEqual(page.data.poiError, '');
    assert.strictEqual(page.data.poiSource, 'amap');
    assert.strictEqual(page.data.poiList.length, 3);
  });

  await test('plot-detail：仅手填地址（无坐标）展示地址并提示绑定；手动产区正常显示', async () => {
    fresh();
    const addrOnly = plots.save({
      name: '仅地址园',
      varietyKey: 'fuji',
      address: '云南省昭通市昭阳区某村',
      city: '昭通市',
      regionKey: '',
      regionName: '云南省昭通市昭阳区某村',
      regionSource: '',
    });
    behavior.poi = 'amap';
    const page = createPage('plot-detail/index.js');
    page.onLoad({ id: addrOnly.id });
    page.onShow();
    assert.strictEqual(page.data.hasLocation, false);
    assert.strictEqual(page.data.locationText, '云南省昭通市昭阳区某村');
    assert.deepStrictEqual(page.data.poiList, []);
    page.onBindLocation();
    assert.ok(log.nav.some((u) => u.indexOf('/pages/plot-edit/index?id=' + addrOnly.id) >= 0));

    const manual = plots.save({
      name: '手动产区园',
      varietyKey: 'fuji',
      lat: 31.2304,
      lon: 121.4737,
      address: '上海市黄浦区人民大道',
      regionKey: 'luochuan',
      regionName: config.getRegion('luochuan').name,
      regionSource: 'manual',
    });
    const page2 = createPage('plot-detail/index.js');
    page2.onLoad({ id: manual.id });
    page2.onShow();
    assert.strictEqual(page2.data.regionSource, 'manual');
    assert.strictEqual(page2.data.regionLabel, config.getRegion('luochuan').name);
    await wait(60);
    assert.ok(page2.data.poiList.length > 0);
  });

  // ================= 汇总 =================
  console.log('\n结果：通过 ' + passed + ' / ' + (passed + failures.length) + '，失败 ' + failures.length);
  if (failures.length) {
    failures.forEach((f) => {
      console.log('\n[' + f.name + ']');
      console.log(f.error && f.error.stack);
    });
    process.exit(1);
  }
})();
