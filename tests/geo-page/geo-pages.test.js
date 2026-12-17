// tests/geo-page/geo-pages.test.js — 附近收购点 / 地块位置页面运行时测试
// 运行：node tests/geo-page/geo-pages.test.js
// 用 mock wx + Page 跑 pages/nearby、pages/plot-edit、pages/plot-detail、pages/orchard 的关键流程：
// onLoad/onShow、半径切换、选择地块、空态引导、导航参数组装、地图选点/定位拒绝/城市搜索兜底。
const assert = require('assert');
const path = require('path');

const MP = path.resolve(__dirname, '..', '..', 'miniprogram');
const storage = require(path.join(MP, 'utils/storage.js'));
const seed = require(path.join(MP, 'data/seed.js'));
const plots = require(path.join(MP, 'services/plots.js'));
const geo = require(path.join(MP, 'services/geo.js'));
const config = require(path.join(MP, 'config/index'));

function configRegionName(key) {
  return config.getRegion(key).name;
}

/* ---------------- mock wx ---------------- */
const store = Object.create(null);
const log = {
  toast: [],
  modal: [],
  nav: [],
  redirect: [],
  switchTab: [],
  openLocation: [],
  phone: [],
  stopPullDown: 0,
};
let modalConfirm = true;
const behavior = {
  chooseLocation: 'success', // success｜cancel｜fail
  getLocation: 'success', // success｜deny
};

function fakeChooseLocationResult() {
  return {
    latitude: 37.3088,
    longitude: 120.8511,
    address: '山东省烟台市栖霞市桃村镇西坡村',
    name: '西坡果园',
  };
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
    setTimeout(() => {
      if (o && o.success) o.success({ confirm: modalConfirm, cancel: !modalConfirm });
    }, 0);
  },
  showLoading: () => {},
  hideLoading: () => {},
  vibrateShort: () => {},
  setNavigationBarTitle: () => {},
  navigateTo: (o) => log.nav.push(o.url),
  navigateBack: () => log.nav.push('back'),
  redirectTo: (o) => log.redirect.push(o.url),
  switchTab: (o) => log.switchTab.push(o.url),
  stopPullDownRefresh: () => {
    log.stopPullDown += 1;
  },
  openLocation: (o) => log.openLocation.push(o),
  makePhoneCall: (o) => log.phone.push(o && o.phoneNumber),
  openSetting: (o) => {
    if (o && o.success) o.success({ authSetting: {} });
  },
  request: (o) => {
    // 默认模拟后端不可达：覆盖 geo 的「后端优先 → 示例兜底」路径
    setTimeout(() => o.fail && o.fail({ errMsg: 'request:fail connect ECONNREFUSED' }), 0);
  },
  chooseLocation: (o) => {
    if (behavior.chooseLocation === 'success') {
      setTimeout(() => o.success(fakeChooseLocationResult()), 0);
    } else if (behavior.chooseLocation === 'cancel') {
      setTimeout(() => o.fail && o.fail({ errMsg: 'chooseLocation:fail cancel' }), 0);
    } else {
      setTimeout(() => o.fail && o.fail({ errMsg: 'chooseLocation:fail system error' }), 0);
    }
  },
  getLocation: (o) => {
    if (behavior.getLocation === 'success') {
      setTimeout(() => o.success({ latitude: 37.3052, longitude: 120.8421 }), 0);
    } else {
      setTimeout(() => o.fail && o.fail({ errMsg: 'getLocation:fail auth deny' }), 0);
    }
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
  log.redirect.length = 0;
  log.switchTab.length = 0;
  log.openLocation.length = 0;
  log.phone.length = 0;
  log.stopPullDown = 0;
  modalConfirm = true;
  behavior.chooseLocation = 'success';
  behavior.getLocation = 'success';
}

function resetStorage() {
  // mock 环境走 wx 存储，必须用 clearAll() 清理 gs: 前缀键（__resetMemory 只清 Node 内存态）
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

let passed = 0;
const failures = [];
async function test(name, fn) {
  resetLog();
  try {
    await fn();
    passed += 1;
    console.log('  ok   ' + name);
  } catch (e) {
    failures.push({ name: name, error: e });
    console.log('  FAIL ' + name);
    console.log('       ' + (e && e.message));
  }
}

/** 临时替换 geo 方法，返回 restore */
function stub(moduleObj, key, impl) {
  const original = moduleObj[key];
  moduleObj[key] = impl;
  return () => {
    moduleObj[key] = original;
  };
}

(async () => {
  console.log('\n[附近收购点 / 地块位置页面运行测试] ' + new Date().toISOString());

  // ================= pages/nearby =================
  await test('pages/nearby：无统一位置时回退活动地块（当前地块）；后端不可用显示真实错误态，绝不显示参考市场', async () => {
    fresh();
    const page = createPage('nearby/index.js');
    page.onLoad({});
    assert.strictEqual(page.data.hasPlot, true);
    assert.strictEqual(page.data.plotName, '东坡 3 号园');
    assert.strictEqual(page.data.hasLocation, true);
    assert.strictEqual(page.data.coordText, '37.3052, 120.8421');
    assert.ok(page.data.plotAddress.indexOf('栖霞') >= 0);
    assert.strictEqual(page.data.radiusLabel, '10 km', '默认半径应取 10km');
    assert.strictEqual(page.data.centerSource, 'plot');
    assert.strictEqual(page.data.centerLabel, '当前地块');
    assert.strictEqual(page.data.centerCoordText, '37.3052, 120.8421');
    await wait(60);
    assert.strictEqual(page.data.loading, false);
    assert.strictEqual(page.data.source, 'none', '后端不可用时不伪造来源');
    assert.strictEqual(page.data.pois.length, 0, '绝不返回参考市场/模拟点');
    assert.ok(page.data.error && page.data.error.length > 0, '应显示可读错误原因');
    assert.ok(
      page.data.error.indexOf('后端') >= 0 || page.data.error.indexOf('网络') >= 0 || page.data.error.indexOf('无法') >= 0,
      page.data.error
    );
    assert.strictEqual(page.data.emptyType, '');
  });

  await test('pages/nearby：半径 5/10/20km 切换会重新按半径查询', async () => {
    fresh();
    const page = createPage('nearby/index.js');
    page.onLoad({});
    await wait(60);
    const seen = [];
    const restore = stub(geo, 'getNearbyPoi', (opts) => {
      seen.push(opts.radiusMeters);
      return Promise.resolve({ source: 'fixture', sourceLabel: '示例数据', pois: [], reason: '示例' });
    });
    try {
      page.onTapRadius({ currentTarget: { dataset: { index: 0 } } });
      assert.strictEqual(page.data.radiusLabel, '5 km');
      assert.strictEqual(page.data.radiusMeters, 5000);
      await wait(20);
      page.onTapRadius({ currentTarget: { dataset: { index: 2 } } });
      assert.strictEqual(page.data.radiusLabel, '20 km');
      assert.strictEqual(page.data.radiusMeters, 20000);
      await wait(20);
      assert.deepStrictEqual(seen, [5000, 20000], '切换半径应按新半径请求');
    } finally {
      restore();
    }
  });

  await test('pages/nearby：?plotId= 指定地块；切换地块写入当前地块（activePlotId）', async () => {
    fresh();
    plots.setActiveId('plot_1');
    const page = createPage('nearby/index.js');
    page.onLoad({ plotId: 'plot_2' });
    assert.strictEqual(page.data.plotName, '南岭 1 号园');
    assert.strictEqual(page.data.plotId, 'plot_2');
    await wait(60);
    const target = plots.list().filter((p) => p.id === 'plot_3')[0];
    const index = page.data.plotOptions.findIndex((o) => o.id === target.id);
    page.onPlotChange({ detail: { value: index } });
    assert.strictEqual(page.data.plotId, 'plot_3');
    assert.strictEqual(plots.getActiveId(), 'plot_3', '切换地块应同步当前地块');
    await wait(60);
    assert.strictEqual(page.data.hasLocation, true);
  });

  await test('pages/nearby：高德 POI 导航参数组装 + 数据来源为高德地图', async () => {
    fresh();
    const restore = stub(geo, 'getNearbyPoi', () =>
      Promise.resolve({
        source: 'amap',
        sourceLabel: '高德地图',
        center: { lat: 37.3052, lon: 120.8421 },
        pois: [
          {
            id: 'amap_1',
            name: '栖霞果品批发市场',
            address: '山东省烟台市栖霞市庄园路 8 号',
            tag: '批发市场',
            lat: 37.311,
            lon: 120.851,
            distanceM: 1500,
            tel: '0535-1234567',
            quote: null,
          },
        ],
        reason: '',
      })
    );
    try {
      const page = createPage('nearby/index.js');
      page.onLoad({});
      await wait(40);
      assert.strictEqual(page.data.source, 'amap');
      assert.strictEqual(page.data.sourceLabel, '高德地图');
      assert.strictEqual(page.data.pois.length, 1);
      assert.strictEqual(page.data.error, '');
      page.onNavigate({ currentTarget: { dataset: { index: 0 } } });
      assert.strictEqual(log.openLocation.length, 1);
      const call = log.openLocation[0];
      const poi = page.data.pois[0];
      assert.strictEqual(call.name, poi.name);
      assert.strictEqual(call.address, poi.address);
      assert.strictEqual(call.latitude, Number(poi.lat));
      assert.strictEqual(call.longitude, Number(poi.lon));
      assert.ok(call.scale >= 10);
    } finally {
      restore();
    }
  });

  await test('pages/nearby：无坐标地块且无统一位置 → 尚未选择位置空态，跳位置设置页', async () => {
    resetStorage();
    const p = plots.save({ name: '没定位的园', varietyKey: 'fuji', treeCount: 100, treeAge: 6 });
    plots.setActiveId(p.id);
    const page = createPage('nearby/index.js');
    page.onLoad({});
    assert.strictEqual(page.data.hasPlot, true);
    assert.strictEqual(page.data.hasLocation, false);
    assert.strictEqual(page.data.centerSource, 'none');
    assert.strictEqual(page.data.emptyType, 'no-location');
    assert.strictEqual(page.data.emptyTitle, '尚未选择位置');
    assert.ok(page.data.emptyDesc.indexOf('更换位置') >= 0);
    page.onEmptyAction();
    assert.ok(log.nav.some((u) => u.indexOf('/pages/location/index') >= 0), '应跳位置设置页');
  });

  await test('pages/nearby：无地块且无统一位置 → 空态，跳位置设置页', async () => {
    resetStorage();
    const page = createPage('nearby/index.js');
    page.onLoad({});
    assert.strictEqual(page.data.hasPlot, false);
    assert.strictEqual(page.data.centerSource, 'none');
    assert.strictEqual(page.data.emptyType, 'no-plot');
    assert.strictEqual(page.data.emptyTitle, '尚未选择位置');
    page.onEmptyAction();
    assert.ok(log.nav.some((u) => u.indexOf('/pages/location/index') >= 0));
  });

  await test('pages/nearby：无结果空态可一键扩大到 20km 重新搜索', async () => {
    fresh();
    let call = 0;
    const restore = stub(geo, 'getNearbyPoi', () => {
      call += 1;
      return Promise.resolve(
        call === 1
          ? { source: 'amap', sourceLabel: '高德地图', center: { lat: 37.3052, lon: 120.8421 }, pois: [], reason: '' }
          : {
              source: 'amap',
              sourceLabel: '高德地图',
              center: { lat: 37.3052, lon: 120.8421 },
              pois: [{ id: 'x', name: '苹果收购点', address: '栖霞市某路', tag: '苹果收购', lat: 37.31, lon: 120.85, distanceM: 2000, tel: '', quote: null }],
              reason: '',
            }
      );
    });
    try {
      const page = createPage('nearby/index.js');
      page.onLoad({});
      await wait(30);
      assert.strictEqual(page.data.emptyType, 'no-result');
      assert.ok(page.data.emptyAction.indexOf('20 km') >= 0);
      page.onEmptyAction();
      await wait(30);
      assert.strictEqual(page.data.radiusMeters, 20000);
      assert.strictEqual(page.data.emptyType, '');
      assert.strictEqual(page.data.pois.length, 1);
    } finally {
      restore();
    }
  });

  await test('pages/nearby：地块位置变化（onShow）后自动刷新查询', async () => {
    fresh();
    const calls = [];
    const restore = stub(geo, 'getNearbyPoi', (opts) => {
      calls.push(opts);
      return Promise.resolve({
        source: 'amap',
        sourceLabel: '高德地图',
        center: { lat: opts.lat, lon: opts.lon },
        pois: [{ id: 'a1', name: '苹果收购点', address: '栖霞市某路', tag: '苹果收购', lat: opts.lat, lon: opts.lon, distanceM: 1000, tel: '', quote: null }],
        reason: '',
      });
    });
    try {
      const page = createPage('nearby/index.js');
      page.onLoad({});
      await wait(40);
      assert.strictEqual(calls[0].lat, 37.3052);
      plots.save({ id: 'plot_1', name: '东坡 3 号园', lat: 37.31, lon: 120.85 });
      page.onShow();
      await wait(40);
      assert.notStrictEqual(page.data.coordText, '37.3052, 120.8421');
      assert.ok(page.data.coordText.indexOf('37.3100') >= 0);
      assert.strictEqual(calls[calls.length - 1].lat, 37.31, '应按新地块坐标重新查询');
      assert.ok(page.data.pois.length > 0);
    } finally {
      restore();
    }
  });

  await test('pages/nearby：下拉刷新调用 wx.stopPullDownRefresh，电话按钮走 wx.makePhoneCall', async () => {
    fresh();
    const restore = stub(geo, 'getNearbyPoi', () =>
      Promise.resolve({
        source: 'amap',
        sourceLabel: '高德地图',
        pois: [{ id: 'p1', name: '栖霞果品批发市场', address: '栖霞市庄园路', tag: '批发市场', lat: 37.31, lon: 120.85, distanceM: 1500, tel: '0535-1234567', quote: null }],
        reason: '',
      })
    );
    try {
      const page = createPage('nearby/index.js');
      page.onLoad({});
      await wait(30);
      page.onPullDownRefresh();
      await wait(30);
      assert.ok(log.stopPullDown >= 1, '下拉刷新结束应 stopPullDownRefresh');
      page.onCall({ currentTarget: { dataset: { index: 0 } } });
      assert.strictEqual(log.phone[0], '0535-1234567');
    } finally {
      restore();
    }
  });

  // ================= pages/plot-detail =================
  await test('pages/plot-detail：显示地址/经纬度 + 高德收购点最多 3 条 + 查看全部', async () => {
    fresh();
    const restore = stub(geo, 'getNearbyPoi', () =>
      Promise.resolve({
        source: 'amap',
        sourceLabel: '高德地图',
        center: { lat: 37.3052, lon: 120.8421 },
        pois: [
          { id: 'a1', name: '栖霞果品批发市场', address: '栖霞市庄园路', tag: '批发市场', lat: 37.31, lon: 120.85, distanceM: 1500, tel: '', quote: null },
          { id: 'a2', name: '桃村苹果收购点', address: '栖霞市桃村镇', tag: '苹果收购', lat: 37.32, lon: 120.86, distanceM: 2600, tel: '', quote: null },
          { id: 'a3', name: '唐家泊果品市场', address: '栖霞市唐家泊镇', tag: '批发市场', lat: 37.33, lon: 120.87, distanceM: 4200, tel: '', quote: null },
          { id: 'a4', name: '庄园苹果交易市场', address: '栖霞市庄园街道', tag: '果品交易', lat: 37.34, lon: 120.88, distanceM: 5600, tel: '', quote: null },
        ],
        reason: '',
      })
    );
    try {
      const page = createPage('plot-detail/index.js');
      page.onLoad({ id: 'plot_1' });
      page.onShow();
      assert.strictEqual(page.data.hasLocation, true);
      assert.strictEqual(page.data.locationText, '山东省烟台市栖霞市桃村镇东坡村');
      assert.strictEqual(page.data.coordText, '37.3052, 120.8421');
      await wait(60);
      assert.strictEqual(page.data.poiLoading, false);
      assert.strictEqual(page.data.poiSource, 'amap');
      assert.strictEqual(page.data.poiSourceLabel, '高德地图');
      assert.strictEqual(page.data.poiError, '');
      assert.strictEqual(page.data.poiList.length, 3, '详情页最多展示 3 条');
      assert.strictEqual(page.data.poiCount, 4);
      page.onNavigatePoi({ currentTarget: { dataset: { index: 0 } } });
      assert.strictEqual(log.openLocation.length, 1);
      assert.strictEqual(log.openLocation[0].name, page.data.poiList[0].name);
      page.onOpenNearby();
      assert.ok(log.nav.some((u) => u.indexOf('/pages/nearby/index?plotId=plot_1') >= 0));
      page.onOpenMap();
      assert.strictEqual(log.openLocation[1].latitude, 37.3052);
    } finally {
      restore();
    }
  });

  await test('pages/plot-detail：高德不可用时显示错误态 + 重试，不显示参考市场；重试成功后展示真实 POI', async () => {
    fresh();
    let call = 0;
    const restore = stub(geo, 'getNearbyPoi', () => {
      call += 1;
      if (call === 1) {
        return Promise.resolve({ source: 'none', sourceLabel: '查询失败', center: { lat: 37.3052, lon: 120.8421 }, pois: [], reason: '高德 Web 服务 Key 不可用，请配置后重启后端', reasonCode: 'UPSTREAM' });
      }
      return Promise.resolve({
        source: 'amap',
        sourceLabel: '高德地图',
        center: { lat: 37.3052, lon: 120.8421 },
        pois: [{ id: 'a1', name: '栖霞果品批发市场', address: '栖霞市庄园路', tag: '批发市场', lat: 37.31, lon: 120.85, distanceM: 1500, tel: '', quote: null }],
        reason: '',
      });
    });
    try {
      const page = createPage('plot-detail/index.js');
      page.onLoad({ id: 'plot_1' });
      page.onShow();
      await wait(40);
      assert.strictEqual(page.data.poiSource, 'none');
      assert.deepStrictEqual(page.data.poiList, [], '失败时不得展示模拟 POI');
      assert.ok(page.data.poiError.indexOf('高德') >= 0, '应显示可读原因：' + page.data.poiError);
      page.onRetryPoi();
      await wait(40);
      assert.strictEqual(page.data.poiError, '');
      assert.strictEqual(page.data.poiSource, 'amap');
      assert.strictEqual(page.data.poiList.length, 1);
    } finally {
      restore();
    }
  });

  await test('pages/plot-detail：无坐标地块提示绑定并可跳编辑页', async () => {
    resetStorage();
    const p = plots.save({ name: '无坐标园', varietyKey: 'gala', treeCount: 60, treeAge: 5 });
    const page = createPage('plot-detail/index.js');
    page.onLoad({ id: p.id });
    page.onShow();
    assert.strictEqual(page.data.hasLocation, false);
    assert.deepStrictEqual(page.data.poiList, []);
    page.onBindLocation();
    assert.ok(log.nav.some((u) => u.indexOf('/pages/plot-edit/index?id=' + p.id) >= 0));
  });

  // ================= pages/plot-edit =================
  await test('pages/plot-edit：地图选点写入地址/经纬度并随保存写入地块', async () => {
    fresh();
    const page = createPage('plot-edit/index.js');
    page.onLoad({});
    assert.strictEqual(page.data.hasLocation, false);
    page.onInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '西坡新园' } });
    page.onChooseLocation();
    await wait(30);
    assert.strictEqual(page.data.hasLocation, true);
    assert.strictEqual(page.data.coordText, '37.3088, 120.8511');
    assert.ok(page.data.locText.indexOf('西坡村') >= 0);
    page.onSubmit();
    const saved = plots.list().filter((p) => p.name === '西坡新园')[0];
    assert.ok(saved, '地块应保存成功');
    assert.strictEqual(saved.lat, 37.3088);
    assert.strictEqual(saved.lon, 120.8511);
    assert.ok(saved.address.indexOf('西坡村') >= 0);
  });

  await test('pages/plot-edit：编辑回显旧坐标；清除后无位置无地址不可保存，手填地址后可存', async () => {
    fresh();
    const page = createPage('plot-edit/index.js');
    page.onLoad({ id: 'plot_1' });
    assert.strictEqual(page.data.hasLocation, true);
    assert.strictEqual(page.data.coordText, '37.3052, 120.8421');
    assert.ok(page.data.locText.indexOf('东坡村') >= 0);
    assert.strictEqual(page.data.regionSource, 'manual', '旧数据有 regionKey 视为手动参考产区');
    page.onClearLocation();
    await wait(20);
    assert.strictEqual(page.data.hasLocation, false);
    assert.strictEqual(page.data.hasAddressText, false);
    // 无位置且无地址：校验不通过，不写坏原地块
    assert.strictEqual(page.validate(), false);
    assert.ok(page.data.errors.address, '缺少位置/地址应提示');
    page.onSubmit();
    assert.strictEqual(plots.get('plot_1').lat, 37.3052, '校验失败不应清掉原坐标');
    // 手填详细地址：无坐标也可保存（清除坐标）
    page.onLocFieldInput({
      currentTarget: { dataset: { field: 'address' } },
      detail: { value: '山东省烟台市栖霞市桃村镇东坡村（手填）' },
    });
    assert.strictEqual(page.validate(), true);
    page.onSubmit();
    const saved = plots.get('plot_1');
    assert.strictEqual(saved.lat, undefined, '清除后保存应移除坐标');
    assert.strictEqual(saved.lon, undefined);
    assert.strictEqual(saved.address, '山东省烟台市栖霞市桃村镇东坡村（手填）');
    assert.strictEqual(saved.regionKey, 'yantai', '手动参考产区保留');
    assert.strictEqual(saved.regionSource, 'manual');
    assert.strictEqual(saved.regionName, configRegionName('yantai'));
  });

  await test('pages/plot-edit：使用当前定位成功写入坐标；拒绝授权时弹出手动兜底引导', async () => {
    fresh();
    const page = createPage('plot-edit/index.js');
    page.onLoad({});
    page.onInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '定位园' } });
    page.onUseCurrentLocation();
    await wait(30);
    assert.strictEqual(page.data.hasLocation, true);
    assert.strictEqual(page.data.locationVia, '当前定位');
    assert.strictEqual(page.data.coordText, '37.3052, 120.8421');

    // 拒绝授权 → 弹窗引导手动选点，不崩溃（取消弹窗时不应写入坐标）
    behavior.getLocation = 'deny';
    modalConfirm = false;
    const page2 = createPage('plot-edit/index.js');
    page2.onLoad({});
    page2.onUseCurrentLocation();
    await wait(30);
    assert.strictEqual(page2.data.hasLocation, false);
    assert.ok(
      log.modal.some((m) => m && m.content && m.content.indexOf('手动选点') >= 0),
      '定位被拒应引导手动选点/城市搜索'
    );
    modalConfirm = true;
  });

  await test('pages/plot-edit：城市搜索选择任意城市中心作为坐标，自动推导就近参考产区', async () => {
    fresh();
    const restore = stub(geo, 'searchCity', () =>
      Promise.resolve({
        source: 'fixture',
        reason: '',
        cities: [
          {
            id: 'region:luochuan',
            name: '洛川县',
            adm1: '陕西',
            adm2: '延安市',
            district: '洛川县',
            lat: 35.76,
            lon: 109.43,
            regionKey: 'luochuan',
            regionName: '陕西 · 延安洛川',
          },
        ],
      })
    );
    try {
      const page = createPage('plot-edit/index.js');
      page.onLoad({});
      page.onInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '洛川园' } });
      page.onCityInput({ detail: { value: '洛川' } });
      page.onSearchCity();
      await wait(30);
      assert.strictEqual(page.data.cityResults.length, 1);
      page.onPickCity({ currentTarget: { dataset: { index: 0 } } });
      assert.strictEqual(page.data.hasLocation, true);
      assert.strictEqual(page.data.coordText, '35.7600, 109.4300');
      assert.strictEqual(page.data.location.city, '洛川县');
      assert.strictEqual(page.data.location.address, '陕西延安市洛川县');
      // 未手动选参考产区：regionIndex=0（不指定），自动就近推导
      assert.strictEqual(page.data.regionIndex, 0);
      assert.strictEqual(page.data.regionName, '不指定（用地图/定位）');
      assert.strictEqual(page.data.regionSource, 'nearest');
      assert.strictEqual(page.data.regionKey, 'luochuan');
      assert.strictEqual(page.data.saveRegionName, '陕西延安市洛川县');
      assert.ok(page.data.refRegionText.indexOf('就近参考产区') >= 0);
      page.onSubmit();
      const saved = plots.list().filter((p) => p.name === '洛川园')[0];
      assert.ok(saved && saved.lat === 35.76 && saved.lon === 109.43);
      assert.strictEqual(saved.city, '洛川县');
      assert.strictEqual(saved.regionKey, 'luochuan', '就近参考产区');
      assert.strictEqual(saved.regionSource, 'nearest');
      assert.strictEqual(saved.regionName, '陕西延安市洛川县', 'regionName 用真实城市/地址，不用参考产区名');
      assert.notStrictEqual(saved.regionName, configRegionName('luochuan'));
    } finally {
      restore();
    }
  });

  await test('pages/plot-edit：后端城市结果（无 regionKey）自动推导就近参考产区', async () => {
    fresh();
    const restore = stub(geo, 'searchCity', () =>
      Promise.resolve({
        source: 'qweather',
        reason: '',
        cities: [{ id: '101120503', name: '栖霞', adm1: '山东', adm2: '烟台', district: '栖霞市', lat: 37.3, lon: 120.83 }],
      })
    );
    try {
      const page = createPage('plot-edit/index.js');
      page.onLoad({});
      page.onCityInput({ detail: { value: '栖霞' } });
      page.onSearchCity();
      await wait(30);
      page.onPickCity({ currentTarget: { dataset: { index: 0 } } });
      assert.strictEqual(page.data.hasLocation, true);
      assert.strictEqual(page.data.coordText, '37.3000, 120.8300');
      assert.strictEqual(page.data.location.city, '栖霞');
      assert.strictEqual(page.data.regionSource, 'nearest');
      assert.strictEqual(page.data.regionKey, 'yantai', '37.30,120.83 就近参考产区为烟台栖霞');
      assert.strictEqual(page.data.regionName, '不指定（用地图/定位）', '未手动选区时 picker 保持「不指定」');
      assert.strictEqual(page.data.saveRegionName, '山东烟台栖霞市');
      assert.ok(page.data.refRegionText.indexOf('烟台栖霞') >= 0, '展示就近参考产区提示');
    } finally {
      restore();
    }
  });

  await test('pages/plot-edit：城市搜索无结果时给出提示，不产生死按钮', async () => {
    fresh();
    const restore = stub(geo, 'searchCity', () => Promise.resolve({ source: 'fixture', cities: [], reason: '没有找到匹配的城市' }));
    try {
      const page = createPage('plot-edit/index.js');
      page.onLoad({});
      page.onCityInput({ detail: { value: '火星' } });
      page.onSearchCity();
      await wait(30);
      assert.deepStrictEqual(page.data.cityResults, []);
      assert.ok(page.data.cityTip.indexOf('没有找到') >= 0);
      page.onClearLocation(); // 未绑定位置时不应弹确认
      assert.strictEqual(log.modal.length, 0);
    } finally {
      restore();
    }
  });

  await test('pages/plot-edit：地区选择兜底——不授权定位时可用所选产区中心坐标', async () => {
    fresh();
    const page = createPage('plot-edit/index.js');
    page.onLoad({});
    assert.strictEqual(page.data.hasLocation, false);
    // 未选择参考产区时，「用地区中心」给出提示而非乱选默认产区
    page.onUseRegionCenter();
    assert.ok(log.toast.some((t) => t.indexOf('请先') >= 0), '未选参考产区应提示先选择');
    assert.strictEqual(page.data.hasLocation, false);
    const luochuanIndex = config.REGIONS.findIndex((r) => r.key === 'luochuan');
    // picker 首项为「不指定」，所以选项下标 = 产区下标 + 1
    page.onRegionChange({ detail: { value: luochuanIndex + 1 } });
    assert.strictEqual(page.data.regionSource, 'manual');
    assert.strictEqual(page.data.saveRegionName, configRegionName('luochuan'));
    assert.ok(page.data.regionName.indexOf('洛川') >= 0, 'picker 显示所选参考产区');
    page.onUseRegionCenter();
    assert.strictEqual(page.data.hasLocation, true);
    const region = config.REGIONS[luochuanIndex];
    assert.strictEqual(page.data.coordText, region.lat.toFixed(4) + ', ' + region.lon.toFixed(4));
    assert.strictEqual(page.data.locationVia, '地区中心');
    assert.strictEqual(page.data.location.city, region.district);
    page.onInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '地区中心园' } });
    page.onSubmit();
    const saved = plots.list().filter((p) => p.name === '地区中心园')[0];
    assert.ok(saved && Math.abs(saved.lat - region.lat) < 1e-6 && Math.abs(saved.lon - region.lon) < 1e-6);
    assert.strictEqual(saved.regionSource, 'manual');
    assert.strictEqual(saved.regionKey, 'luochuan');
    assert.strictEqual(saved.regionName, configRegionName('luochuan'));
    assert.ok(saved.address.indexOf('洛川') >= 0);
  });

  await test('pages/plot-edit：地图选点取消/不可用时有兜底提示不崩溃', async () => {
    fresh();
    behavior.chooseLocation = 'cancel';
    const page = createPage('plot-edit/index.js');
    page.onLoad({});
    page.onChooseLocation();
    await wait(30);
    assert.strictEqual(page.data.hasLocation, false);
    assert.strictEqual(log.toast.length, 0, '用户主动取消不打扰');

    behavior.chooseLocation = 'fail';
    page.onChooseLocation();
    await wait(30);
    assert.ok(log.toast.some((t) => t.indexOf('地图选点失败') >= 0));

    const saved = wx.chooseLocation;
    delete wx.chooseLocation;
    page.onChooseLocation();
    assert.ok(log.toast.some((t) => t.indexOf('不支持地图选点') >= 0));
    wx.chooseLocation = saved;
  });

  // ================= pages/orchard =================
  await test('pages/orchard：有坐标的地块卡显示地址摘要，无坐标地块不显示', async () => {
    fresh();
    plots.save({ name: '没定位园', varietyKey: 'fuji', treeCount: 80, treeAge: 6 });
    const page = createPage('orchard/index.js');
    page.onLoad({});
    page.onShow();
    const withLocation = page.data.plots.filter((p) => p.id === 'plot_1')[0];
    assert.ok(withLocation.addressText.indexOf('栖霞') >= 0, '有坐标地块应显示地址摘要');
    const without = page.data.plots.filter((p) => p.name === '没定位园')[0];
    assert.strictEqual(without.hasLocation, false);
    assert.strictEqual(without.addressText, '');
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
