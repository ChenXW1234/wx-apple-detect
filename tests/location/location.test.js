// tests/location/location.test.js — 统一地点服务（gs:location）单测（第七轮真实定位语义）
// 运行：node tests/location/location.test.js
// Part A：无 wx（内存存储）—— 无位置不再伪造产区、活动地块回退、setCurrent/useRegion/setFromPlot、
//         applyToActivePlot 默认关闭、GPS 地址待确认命名、容错、订阅、helpers。
// Part B：mock wx —— ensurePrompt 每会话一次、允许/拒绝/失败/openSetting 重试、
//         GPS 逆地理失败/无地址 → 弹窗地图确认（chooseLocation）/取消 →「我的位置（地址待确认）」、locate 直连。
const assert = require('assert');
const path = require('path');

const MP = path.resolve(__dirname, '..', '..', 'miniprogram');
const storage = require(path.join(MP, 'utils/storage.js'));
const seed = require(path.join(MP, 'data/seed.js'));
const config = require(path.join(MP, 'config/index.js'));
const geo = require(path.join(MP, 'services/geo.js'));
const plots = require(path.join(MP, 'services/plots.js'));
const location = require(path.join(MP, 'services/location.js'));

let passed = 0;
const failures = [];

async function test(name, fn) {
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

function fresh() {
  storage.__resetMemory();
  seed.ensure();
}

function resetSession() {
  if (typeof location.__resetSession === 'function') location.__resetSession();
}

function stub(moduleObj, key, impl) {
  const original = moduleObj[key];
  moduleObj[key] = impl;
  return () => {
    moduleObj[key] = original;
  };
}

const SH_CITY = { name: '上海市', adm1: '上海市', adm2: '上海市', district: '黄浦区', lat: 31.2304, lon: 121.4737 };
const PENDING = '我的位置（地址待确认）';

(async () => {
  console.log('\n[统一地点 location 单测] ' + new Date().toISOString());

  // ================= Part A：无 wx（内存存储） =================
  resetSession();

  await test('无 location 且无地块：getCurrent 返回 source=none（不伪造默认产区）', () => {
    storage.__resetMemory();
    const loc = location.getCurrent();
    assert.strictEqual(loc.source, 'none');
    assert.strictEqual(loc.lat, null);
    assert.strictEqual(loc.lon, null);
    assert.strictEqual(loc.regionKey, '');
    assert.strictEqual(loc.regionName, '尚未选择位置');
    assert.strictEqual(location.getLabel(loc), '尚未选择位置');
    assert.strictEqual(location.sourceLabel(loc.source), '未设置');
    assert.strictEqual(location.hasCoords(loc), false);
    assert.strictEqual(location.getLocation().source, 'none', 'getLocation 与 getCurrent 同义');
    assert.strictEqual(storage.get('location', null), null, '回退不写存储');
    assert.strictEqual(storage.get('settings', null), null, '也不写 settings');
  });

  await test('无 gs:location 但有活动地块坐标：回退活动地块（source=plot），不写存储', () => {
    fresh();
    const loc = location.getCurrent();
    assert.strictEqual(loc.source, 'plot');
    assert.strictEqual(loc.fromPlot, true);
    assert.strictEqual(loc.lat, 37.3052);
    assert.strictEqual(loc.lon, 120.8421);
    assert.strictEqual(loc.regionKey, 'yantai');
    assert.strictEqual(loc.regionName, '山东省烟台市栖霞市桃村镇东坡村');
    assert.strictEqual(location.getLabel(loc), '山东省烟台市栖霞市桃村镇东坡村');
    assert.strictEqual(location.sourceLabel('plot'), '当前地块');
    assert.strictEqual(storage.get('location', null), null, '回退不应写入 gs:location');
  });

  await test('有 gs:location 时优先使用（不再被活动地块坐标覆盖）', () => {
    fresh();
    location.setCurrent({ lat: 31.2304, lon: 121.4737, address: '上海市黄浦区', city: '上海市' }, { source: 'gps' });
    const loc = location.getCurrent();
    assert.strictEqual(loc.source, 'gps');
    assert.strictEqual(loc.lat, 31.2304);
    assert.strictEqual(loc.address, '上海市黄浦区');
    assert.strictEqual(loc.regionName, '上海市黄浦区');
    assert.strictEqual(plots.get('plot_1').lat, 37.3052, '统一地点不覆盖地块');
  });

  await test('setCurrent：写 gs:location + settings.regionKey 同步，保留 settings 其他字段', () => {
    fresh();
    storage.set('settings', { regionKey: 'yantai', nickname: '测试果农', activePlotId: 'plot_1', varietyKey: 'fuji' });
    const saved = location.setCurrent(
      { lat: 31.2304, lon: 121.4737, address: '上海市黄浦区人民大道', city: '上海市' },
      { source: 'gps' }
    );
    const stored = storage.get('location', {});
    assert.strictEqual(stored.source, 'gps');
    assert.strictEqual(stored.lat, 31.2304);
    assert.strictEqual(stored.address, '上海市黄浦区人民大道');
    assert.strictEqual(stored.city, '上海市');
    assert.strictEqual(stored.regionKey, geo.nearestRegionInfo(31.2304, 121.4737).regionKey, '任意坐标就近参考产区');
    assert.strictEqual(stored.regionName, '上海市黄浦区人民大道', 'regionName 用真实地址，不冒充参考产区');
    assert.ok(stored.updatedAt && stored.updatedAt.length >= 10);
    assert.strictEqual(saved.updatedAt, stored.updatedAt);
    const settings = storage.get('settings', {});
    assert.strictEqual(settings.regionKey, stored.regionKey, 'settings.regionKey 同步');
    assert.strictEqual(settings.nickname, '测试果农');
    assert.strictEqual(settings.activePlotId, 'plot_1');
    assert.strictEqual(settings.varietyKey, 'fuji');
    assert.strictEqual(location.getLabel(location.getCurrent()), '上海市黄浦区人民大道');
  });

  await test('setCurrent 默认不写回活动地块；applyToActivePlot:true 才写回（保留其他字段）', () => {
    fresh();
    const before = plots.get('plot_1');
    location.setCurrent({ lat: 31.2304, lon: 121.4737, address: '上海市黄浦区', city: '上海市' }, { source: 'gps' });
    let plot = plots.get('plot_1');
    assert.strictEqual(plot.lat, before.lat, '默认 applyToActivePlot=false 不改地块');
    assert.strictEqual(plot.locationSource, before.locationSource);

    location.setCurrent(
      { lat: 31.2304, lon: 121.4737, address: '上海市黄浦区', city: '上海市' },
      { source: 'gps', applyToActivePlot: true }
    );
    plot = plots.get('plot_1');
    const info = geo.nearestRegionInfo(31.2304, 121.4737);
    assert.strictEqual(plot.lat, 31.2304);
    assert.strictEqual(plot.lon, 121.4737);
    assert.strictEqual(plot.address, '上海市黄浦区');
    assert.strictEqual(plot.city, '上海市');
    assert.strictEqual(plot.regionKey, info.regionKey);
    assert.strictEqual(plot.regionSource, 'nearest');
    assert.strictEqual(plot.regionName, '上海市黄浦区');
    assert.strictEqual(plot.locationSource, '当前定位');
    assert.strictEqual(plot.name, before.name, '保留地块名称');
    assert.strictEqual(plot.treeCount, before.treeCount);
    assert.strictEqual(plots.list().length, 3, '不新增地块');
  });

  await test('setCurrent(applyToActivePlot)：manual → 地图选点 / region → 参考产区中心 / manual', () => {
    fresh();
    location.setCurrent({ lat: 35.76, lon: 109.43, address: '陕西延安市洛川县', city: '洛川县' }, { source: 'manual', applyToActivePlot: true });
    let plot = plots.get('plot_1');
    assert.strictEqual(plot.locationSource, '地图选点');
    assert.strictEqual(plot.regionSource, 'nearest');
    assert.strictEqual(plot.regionKey, 'luochuan');
    assert.strictEqual(plot.regionName, '陕西延安市洛川县');

    const luo = config.getRegion('luochuan');
    location.useRegion('luochuan', { applyToActivePlot: true });
    plot = plots.get('plot_1');
    assert.strictEqual(plot.lat, luo.lat);
    assert.strictEqual(plot.lon, luo.lon);
    assert.strictEqual(plot.regionKey, 'luochuan');
    assert.strictEqual(plot.regionSource, 'manual');
    assert.strictEqual(plot.regionName, luo.name);
    assert.strictEqual(plot.locationSource, '参考产区中心');
  });

  await test('GPS 无地址：regionName = 我的位置（地址待确认），不显示坐标/参考产区名', () => {
    fresh();
    const saved = location.setCurrent({ lat: 31.2304, lon: 121.4737, address: '', city: '' }, { source: 'gps' });
    assert.strictEqual(saved.source, 'gps');
    assert.strictEqual(saved.address, '');
    assert.strictEqual(saved.city, '');
    assert.strictEqual(saved.regionName, PENDING);
    assert.strictEqual(location.getLabel(saved), PENDING, '不把经纬度当主显示');
    assert.notStrictEqual(saved.regionName, config.getRegion(saved.regionKey).name, '不显示参考产区名');
    assert.ok(saved.regionKey, 'regionKey 仍作参考产区（仅参考）');
  });

  await test('setCurrent 清空为 none：source none / regionKey 为空 / 不写 settings.regionKey', () => {
    fresh();
    storage.set('settings', { regionKey: 'yantai', nickname: 'x' });
    const saved = location.setCurrent({}, { source: 'none' });
    assert.strictEqual(saved.source, 'none');
    assert.strictEqual(saved.lat, null);
    assert.strictEqual(saved.regionKey, '');
    assert.strictEqual(saved.regionName, '尚未选择位置');
    assert.strictEqual(storage.get('settings', {}).regionKey, 'yantai', 'regionKey 为空时不清掉参考产区设置');
    assert.strictEqual(storage.get('settings', {}).nickname, 'x');
  });

  await test('useRegion：source=region（预设产区，参考位置），带参考产区中心坐标；默认不改地块', () => {
    fresh();
    const before = plots.get('plot_1');
    const loc = location.useRegion('luochuan');
    const region = config.getRegion('luochuan');
    assert.strictEqual(loc.source, 'region');
    assert.strictEqual(loc.lat, region.lat, '带预设产区中心坐标');
    assert.strictEqual(loc.lon, region.lon);
    assert.strictEqual(loc.regionKey, 'luochuan');
    assert.strictEqual(loc.regionName, region.name);
    assert.strictEqual(loc.address, '');
    assert.strictEqual(storage.get('settings', {}).regionKey, 'luochuan');
    assert.strictEqual(location.sourceLabel('region'), '预设产区');
    assert.strictEqual(location.getLabel(loc), region.name);
    assert.strictEqual(plots.get('plot_1').lat, before.lat, '默认不改活动地块');
    assert.strictEqual(plots.get('plot_1').regionKey, before.regionKey);
    // 无效产区回退（不崩）
    const fallback = location.useRegion('not_a_region');
    assert.strictEqual(fallback.source, 'region');
    assert.ok(fallback.regionKey && config.REGIONS.some((r) => r.key === fallback.regionKey));
  });

  await test('setFromPlot：用一块地坐标作为统一地点（source=plot，不改地块）', () => {
    fresh();
    const p2 = plots.get('plot_2');
    const loc = location.setFromPlot(p2);
    assert.strictEqual(loc.source, 'plot');
    assert.strictEqual(loc.lat, p2.lat);
    assert.strictEqual(loc.lon, p2.lon);
    assert.strictEqual(loc.regionKey, 'yantai');
    assert.strictEqual(loc.regionName, '山东省烟台市栖霞市唐家泊镇南岭村');
    assert.strictEqual(loc.address, p2.address);
    assert.strictEqual(location.getLabel(loc), p2.address);
    assert.strictEqual(plots.get('plot_2').regionKey, 'yantai', '不应改地块');
    assert.strictEqual(location.getCurrent().lat, p2.lat);
  });

  await test('setFromPlot：自定义任意位置地块（就近参考产区）与无坐标地块（回退预设产区 region）', () => {
    fresh();
    const info = geo.nearestRegionInfo(31.2304, 121.4737);
    const custom = plots.save({
      name: '上海自定义园',
      varietyKey: 'fuji',
      lat: 31.2304,
      lon: 121.4737,
      address: '上海市黄浦区人民大道',
      city: '上海市',
      regionKey: info.regionKey,
      regionName: '上海市黄浦区人民大道',
      regionSource: 'nearest',
    });
    const loc = location.setFromPlot(custom);
    assert.strictEqual(loc.source, 'plot');
    assert.strictEqual(loc.lat, 31.2304);
    assert.strictEqual(loc.regionKey, info.regionKey);
    assert.strictEqual(loc.regionName, '上海市黄浦区人民大道');

    const noCoord = plots.save({
      name: '仅地址园',
      varietyKey: 'fuji',
      address: '云南省昭通市某村',
      regionKey: 'luochuan',
      regionName: '云南省昭通市某村',
      regionSource: '',
    });
    const loc2 = location.setFromPlot(noCoord);
    assert.strictEqual(loc2.source, 'region');
    assert.strictEqual(loc2.regionKey, 'luochuan');
    assert.strictEqual(loc2.lat, config.getRegion('luochuan').lat);
    assert.strictEqual(loc2.regionName, config.getRegion('luochuan').name);
  });

  await test('损坏/非法 gs:location 容错：回退活动地块 / none，不崩', () => {
    fresh();
    storage.set('location', { lat: 'bad', lon: null, regionKey: 'nope' });
    assert.strictEqual(location.getCurrent().source, 'plot', '非法坐标回退活动地块');
    storage.set('location', 'not-an-object');
    assert.strictEqual(location.getCurrent().source, 'plot');
    storage.set('location', { lat: 31.2304, lon: 121.4737, source: 'weird', regionKey: 'nope', regionName: '' });
    const cur = location.getCurrent();
    assert.strictEqual(cur.lat, 31.2304);
    assert.ok(['gps', 'manual', 'region', 'plot'].indexOf(cur.source) >= 0, 'source 应被归一化');
    assert.strictEqual(cur.regionKey, geo.nearestRegionInfo(31.2304, 121.4737).regionKey, '未知 regionKey 按坐标就近推导');
    assert.ok(cur.regionName && cur.regionName.length > 0, '恒有显示名');
    // 旧值 reference 兼容为 region
    storage.set('location', { lat: 35.76, lon: 109.43, source: 'reference', regionKey: 'luochuan', regionName: '陕西 · 延安洛川' });
    assert.strictEqual(location.getCurrent().source, 'region');
    // 旧版 useRegion 存下的 manual（产区中心坐标 + 无地址 + regionName=产区名）→ 迁移为 region
    const yt = config.getRegion('yantai');
    storage.set('location', { lat: yt.lat, lon: yt.lon, city: yt.city, address: '', regionKey: 'yantai', regionName: yt.name, source: 'manual', updatedAt: '2026-12-01 10:00' });
    const legacyRegion = location.getCurrent();
    assert.strictEqual(legacyRegion.source, 'region', '旧版 useRegion manual 应迁移为预设产区');
    assert.strictEqual(legacyRegion.regionKey, 'yantai');
    assert.strictEqual(legacyRegion.regionName, yt.name);
    // 真正的手动自定义位置（带地址）仍是 manual
    storage.set('location', { lat: 31.2304, lon: 121.4737, address: '上海市黄浦区人民大道', city: '上海市', source: 'manual', regionName: '人民广场' });
    assert.strictEqual(location.getCurrent().source, 'manual');
    // 全部无效 + 无地块：none
    storage.__resetMemory();
    storage.set('location', { lat: 999, lon: 'x', source: 'gps' });
    const none = location.getCurrent();
    assert.strictEqual(none.source, 'none');
    assert.strictEqual(none.regionName, '尚未选择位置');
  });

  await test('helpers：getLabel/sourceLabel/coordText/hasCoords/distance', () => {
    assert.strictEqual(location.hasCoords({ lat: 31.2, lon: 121.4 }), true);
    assert.strictEqual(location.hasCoords({ lat: null, lon: null }), false);
    assert.strictEqual(location.hasCoords({ lat: 31.2 }), false);
    assert.strictEqual(location.hasCoords(null), false);
    assert.strictEqual(location.coordText(31.2304, 121.4737), '31.2304, 121.4737');
    assert.strictEqual(location.coordText(null, 1), '');

    assert.strictEqual(location.getLabel({ source: 'none', regionName: '尚未选择位置' }), '尚未选择位置');
    assert.strictEqual(location.getLabel({ source: 'region', regionName: '山东 · 烟台栖霞' }), '山东 · 烟台栖霞');
    assert.strictEqual(location.getLabel({ source: 'gps', address: '上海市黄浦区', city: '上海市', regionName: 'x' }), '上海市黄浦区');
    assert.strictEqual(location.getLabel({ source: 'gps', address: '', city: '上海市', regionName: 'x' }), '上海市');
    assert.strictEqual(location.getLabel({ source: 'gps', address: '', city: '', regionName: PENDING }), PENDING);
    assert.strictEqual(location.getLabel({ source: 'manual', address: '', city: '', regionName: '人民广场' }), '人民广场');
    assert.strictEqual(location.getLabel({ source: 'plot', address: '', city: '', regionName: '当前地块位置' }), '当前地块位置');

    assert.strictEqual(location.sourceLabel('gps'), '我的位置');
    assert.strictEqual(location.sourceLabel('manual'), '自定义位置');
    assert.strictEqual(location.sourceLabel('region'), '预设产区');
    assert.strictEqual(location.sourceLabel('plot'), '当前地块');
    assert.strictEqual(location.sourceLabel('none'), '未设置');
    assert.strictEqual(location.sourceLabel('reference'), '预设产区', '旧值兼容');

    assert.strictEqual(
      location.distanceMeters({ lat: 37, lon: 120 }, { lat: 38, lon: 120 }),
      geo.distanceMeters({ lat: 37, lon: 120 }, { lat: 38, lon: 120 })
    );
    assert.ok(location.distanceMeters({ lat: 37, lon: 120 }, { lat: 38, lon: 120 }) > 100000);
    assert.strictEqual(location.distanceText(1500), '1.5 km');
    assert.strictEqual(location.distanceText(800), '800 m');
    assert.strictEqual(location.distanceText('bad'), '');
  });

  await test('subscribe：setCurrent/useRegion 通知订阅者，取消订阅后不再通知', () => {
    fresh();
    const seen = [];
    const off = location.subscribe((rec) => seen.push(rec));
    location.setCurrent({ lat: 31.2304, lon: 121.4737, address: '上海市黄浦区', city: '上海市' }, { source: 'gps' });
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(seen[0].lat, 31.2304);
    location.useRegion('luochuan');
    assert.strictEqual(seen.length, 2);
    assert.strictEqual(seen[1].source, 'region');
    off();
    location.setCurrent({ lat: 35, lon: 110 }, { source: 'manual' });
    assert.strictEqual(seen.length, 2, '取消订阅后不再收到通知');
    const off2 = location.subscribe(null);
    assert.strictEqual(typeof off2, 'function');
    off2();
  });

  // ================= Part B：mock wx（定位 / 权限 / 地址命名兜底） =================
  const store = Object.create(null);
  const log = { modal: [], toast: [], openSetting: 0, getLocation: 0, chooseLocation: 0 };
  const behavior = {
    modalConfirm: true,
    modalAnswers: [], // 按顺序消费；为空时用 modalConfirm
    locationMode: 'success', // success | deny | fail
    failFirst: 0, // 先失败 N 次（模拟首次被拒、重试成功）
    lat: 31.2304,
    lon: 121.4737,
    openSettingAuth: false,
    chooseLocationMode: 'success', // success | cancel | fail
    chooseResult: { latitude: 31.2304, longitude: 121.4737, address: '上海市黄浦区人民大道', name: '人民广场' },
  };

  function wxData(k) {
    return k in store ? store[k] : '';
  }

  function resetWx() {
    Object.keys(store).forEach((k) => delete store[k]);
    log.modal.length = 0;
    log.toast.length = 0;
    log.openSetting = 0;
    log.getLocation = 0;
    log.chooseLocation = 0;
    behavior.modalConfirm = true;
    behavior.modalAnswers = [];
    behavior.locationMode = 'success';
    behavior.failFirst = 0;
    behavior.lat = 31.2304;
    behavior.lon = 121.4737;
    behavior.openSettingAuth = false;
    behavior.chooseLocationMode = 'success';
    behavior.chooseResult = { latitude: 31.2304, longitude: 121.4737, address: '上海市黄浦区人民大道', name: '人民广场' };
    resetSession();
    storage.clearAll();
    seed.ensure();
  }

  global.wx = {
    getStorageSync: wxData,
    setStorageSync: (k, v) => {
      store[k] = v;
    },
    removeStorageSync: (k) => {
      delete store[k];
    },
    getStorageInfoSync: () => ({ keys: Object.keys(store) }),
    showModal: (o) => {
      log.modal.push({ title: o && o.title, content: o && o.content, confirmText: o && o.confirmText });
      const answer = behavior.modalAnswers.length ? behavior.modalAnswers.shift() : behavior.modalConfirm;
      setTimeout(() => {
        if (o && o.success) o.success({ confirm: !!answer, cancel: !answer });
      }, 0);
    },
    showToast: (o) => log.toast.push((o && o.title) || ''),
    showLoading: () => {},
    hideLoading: () => {},
    getLocation: (o) => {
      log.getLocation += 1;
      if (behavior.failFirst > 0) {
        behavior.failFirst -= 1;
        setTimeout(() => o.fail && o.fail({ errMsg: 'getLocation:fail auth deny' }), 0);
        return;
      }
      if (behavior.locationMode === 'success') {
        setTimeout(() => o.success({ latitude: behavior.lat, longitude: behavior.lon }), 0);
      } else if (behavior.locationMode === 'deny') {
        setTimeout(() => o.fail && o.fail({ errMsg: 'getLocation:fail auth deny' }), 0);
      } else {
        setTimeout(() => o.fail && o.fail({ errMsg: 'getLocation:fail system error' }), 0);
      }
    },
    openSetting: (o) => {
      log.openSetting += 1;
      if (o && o.success) o.success({ authSetting: { 'scope.userLocation': behavior.openSettingAuth } });
    },
    chooseLocation: (o) => {
      log.chooseLocation += 1;
      if (behavior.chooseLocationMode === 'success') {
        setTimeout(() => o.success(Object.assign({}, behavior.chooseResult)), 0);
      } else if (behavior.chooseLocationMode === 'cancel') {
        setTimeout(() => o.fail && o.fail({ errMsg: 'chooseLocation:fail cancel' }), 0);
      } else {
        setTimeout(() => o.fail && o.fail({ errMsg: 'chooseLocation:fail system error' }), 0);
      }
    },
  };

  await test('ensurePrompt 允许 + 逆地理成功：gps + 真实地址，不覆盖活动地块（applyToActivePlot 默认 false）', async () => {
    resetWx();
    let reverseArgs = null;
    const restore = stub(geo, 'reverseGeocode', (p) => {
      reverseArgs = p;
      return Promise.resolve({ city: SH_CITY, source: 'qweather', reason: '' });
    });
    try {
      const res = await location.ensurePrompt();
      assert.strictEqual(res.allowed, true);
      assert.strictEqual(res.reason, '');
      assert.strictEqual(res.addressPending, false);
      assert.strictEqual(res.location.source, 'gps');
      assert.strictEqual(res.location.lat, 31.2304);
      assert.strictEqual(res.location.lon, 121.4737);
      assert.strictEqual(res.location.address, '上海市黄浦区', '逆地理地址');
      assert.strictEqual(res.location.city, '上海市');
      assert.strictEqual(res.location.regionName, '上海市黄浦区');
      assert.strictEqual(res.location.regionKey, geo.nearestRegionInfo(31.2304, 121.4737).regionKey);
      // 说明弹窗
      assert.strictEqual(log.modal.length, 1);
      assert.ok(log.modal[0].content.indexOf('首页天气') >= 0, '说明应写明用途：' + log.modal[0].content);
      assert.ok(log.modal[0].content.indexOf('附近收购') >= 0, '说明应写明附近收购用途');
      assert.ok(log.modal[0].content.indexOf('位置设置') >= 0, '说明应写明确位置用途');
      // 只发坐标给逆地理（隐私）
      assert.deepStrictEqual(Object.keys(reverseArgs).sort(), ['lat', 'lon']);
      // 落库 + 活动地块不被覆盖
      const stored = storage.get('location', {});
      assert.strictEqual(stored.source, 'gps');
      assert.strictEqual(stored.address, '上海市黄浦区');
      assert.ok(storage.get('locationPromptedAt', ''), '记录提示时间（诊断用）');
      const p1 = plots.get('plot_1');
      assert.strictEqual(p1.lat, 37.3052, 'GPS 不应覆盖活动地块坐标');
      assert.strictEqual(p1.address, '山东省烟台市栖霞市桃村镇东坡村');
      assert.notStrictEqual(p1.locationSource, '当前定位');
      assert.strictEqual(plots.list().length, 3, '不新增地块');
      assert.strictEqual(storage.get('settings', {}).regionKey, stored.regionKey);
    } finally {
      restore();
    }
  });

  await test('ensurePrompt 每会话仅一次：再次调用不再弹窗；force 可再次提示；新会话重新提示', async () => {
    resetWx();
    const restore = stub(geo, 'reverseGeocode', () => Promise.resolve({ city: SH_CITY, source: 'qweather', reason: '' }));
    try {
      const first = await location.ensurePrompt();
      assert.strictEqual(first.allowed, true);
      const modalsAfterFirst = log.modal.length;
      const second = await location.ensurePrompt();
      assert.strictEqual(second.allowed, false);
      assert.strictEqual(second.reason, 'already_prompted');
      assert.strictEqual(log.modal.length, modalsAfterFirst, '同一会话不再弹窗');
      assert.strictEqual(log.getLocation, 1, '不再重复定位');
      behavior.lat = 31.5;
      behavior.lon = 121.5;
      const third = await location.ensurePrompt({ force: true });
      assert.strictEqual(third.allowed, true);
      assert.ok(log.modal.length > modalsAfterFirst, 'force 应再次弹出说明');
      assert.strictEqual(third.location.lat, 31.5);
      location.__resetSession();
      const fourth = await location.ensurePrompt();
      assert.strictEqual(fourth.allowed, true);
      assert.ok(log.modal.length >= modalsAfterFirst + 2, '新会话应再次提示');
    } finally {
      restore();
    }
  });

  await test('ensurePrompt 拒绝（点「暂不」）：不定位、不写 location、保持 none', async () => {
    resetWx();
    behavior.modalConfirm = false;
    const res = await location.ensurePrompt();
    assert.strictEqual(res.allowed, false);
    assert.strictEqual(res.reason, 'denied');
    assert.strictEqual(log.getLocation, 0, '拒绝后不应调用 getLocation');
    assert.strictEqual(log.modal.length, 1);
    assert.strictEqual(storage.get('location', null), null, '拒绝不写 location');
    assert.strictEqual(location.getCurrent().source, 'plot', '仍回退活动地块（无 gs:location）');
  });

  await test('ensurePrompt 定位被拒 → 引导 openSetting；未授权 → permission_denied + toast', async () => {
    resetWx();
    behavior.locationMode = 'deny';
    behavior.openSettingAuth = false;
    const res = await location.ensurePrompt();
    assert.strictEqual(res.allowed, false);
    assert.strictEqual(res.reason, 'permission_denied');
    assert.ok(log.modal.length >= 2, '应有说明弹窗 + 权限引导弹窗');
    const guide = log.modal[log.modal.length - 1];
    assert.ok(guide.content.indexOf('设置') >= 0 && guide.content.indexOf('选点') >= 0, '引导应含去设置/手动选点：' + guide.content);
    assert.strictEqual(log.openSetting, 1, '应调用 wx.openSetting');
    assert.ok(log.toast.some((t) => t.indexOf('未开启定位权限') >= 0));
    assert.strictEqual(storage.get('location', null), null, '未授权不写 location');
  });

  await test('ensurePrompt 定位失败 → openSetting 已开启 → 重试一次成功（默认仍不覆盖地块）', async () => {
    resetWx();
    behavior.locationMode = 'success';
    behavior.failFirst = 1; // 首次失败（auth deny）；openSetting 授权后重试成功
    behavior.openSettingAuth = true;
    const restore = stub(geo, 'reverseGeocode', () => Promise.resolve({ city: SH_CITY, source: 'qweather', reason: '' }));
    try {
      const res = await location.ensurePrompt();
      assert.strictEqual(res.allowed, true);
      assert.strictEqual(res.location.source, 'gps');
      assert.strictEqual(log.openSetting, 1);
      assert.strictEqual(log.getLocation, 2, '首次失败 + 重试一次');
      assert.strictEqual(storage.get('location', {}).lat, 31.2304);
      assert.strictEqual(plots.get('plot_1').lat, 37.3052, '不覆盖地块');
    } finally {
      restore();
    }
  });

  await test('ensurePrompt 定位系统失败（非授权）：仍弹引导，不崩、不写 location', async () => {
    resetWx();
    behavior.locationMode = 'fail';
    behavior.modalAnswers = [true, false]; // 允许说明 → 引导弹窗取消
    const res = await location.ensurePrompt();
    assert.strictEqual(res.allowed, false);
    assert.ok(log.modal.length >= 2, '失败也应给出引导');
    assert.strictEqual(storage.get('location', null), null);
  });

  await test('逆地理失败：弹窗引导地图确认；确认 chooseLocation → source=manual + 所选地点名/地址', async () => {
    resetWx();
    const restore = stub(geo, 'reverseGeocode', () => Promise.resolve({ city: null, source: 'none', reason: '地址解析服务暂不可用' }));
    behavior.chooseResult = { latitude: 31.2401, longitude: 121.4802, address: '上海市黄浦区人民大道 100 号', name: '人民广场' };
    try {
      const res = await location.ensurePrompt();
      assert.strictEqual(res.allowed, true);
      assert.strictEqual(res.addressPending, false);
      assert.strictEqual(res.location.source, 'manual');
      assert.strictEqual(res.location.lat, 31.2401, '使用地图确认后的坐标');
      assert.strictEqual(res.location.lon, 121.4802);
      assert.strictEqual(res.location.regionName, '人民广场', 'regionName 用所选地点名');
      assert.strictEqual(res.location.address, '上海市黄浦区人民大道 100 号');
      assert.strictEqual(res.location.regionKey, geo.nearestRegionInfo(31.2401, 121.4802).regionKey);
      // 弹窗：用途说明 + 地址解析不可用
      assert.ok(log.modal.some((m) => m.title === '地址解析不可用'), '应弹地址解析不可用确认');
      assert.ok(log.modal.some((m) => m.content && m.content.indexOf('地图') >= 0));
      assert.strictEqual(log.chooseLocation, 1);
      assert.strictEqual(plots.get('plot_1').lat, 37.3052, '不覆盖地块');
    } finally {
      restore();
    }
  });

  await test('逆地理失败 + 用户取消地图确认：仍保存坐标，regionName=我的位置（地址待确认），不显示坐标/产区名', async () => {
    resetWx();
    const restore = stub(geo, 'reverseGeocode', () => Promise.resolve({ city: null, source: 'none', reason: 'x' }));
    behavior.modalAnswers = [true, false]; // 允许定位 → 地址确认选「先这样用」
    try {
      const res = await location.ensurePrompt();
      assert.strictEqual(res.allowed, true);
      assert.strictEqual(res.addressPending, true);
      assert.strictEqual(res.location.source, 'gps');
      assert.strictEqual(res.location.lat, 31.2304);
      assert.strictEqual(res.location.lon, 121.4737);
      assert.strictEqual(res.location.regionName, PENDING);
      assert.strictEqual(res.location.address, '');
      assert.strictEqual(res.location.city, '');
      assert.strictEqual(log.chooseLocation, 0, '取消则不再打开地图');
      assert.strictEqual(location.getLabel(res.location), PENDING, '主显示不是经纬度');
      assert.notStrictEqual(res.location.regionName, config.getRegion(res.location.regionKey).name, '不显示参考产区名');
      assert.strictEqual(plots.get('plot_1').lat, 37.3052, '不覆盖地块坐标');
      assert.strictEqual(plots.get('plot_1').address, '山东省烟台市栖霞市桃村镇东坡村', '不覆盖地块地址');
    } finally {
      restore();
    }
  });

  await test('逆地理失败 + 地图确认失败/取消：回退「我的位置（地址待确认）」', async () => {
    resetWx();
    const restore = stub(geo, 'reverseGeocode', () => Promise.reject(new Error('network down')));
    behavior.chooseLocationMode = 'fail';
    try {
      const res = await location.ensurePrompt();
      assert.strictEqual(res.allowed, true);
      assert.strictEqual(res.addressPending, true);
      assert.strictEqual(res.location.regionName, PENDING);
      assert.strictEqual(res.location.address, '');
      assert.strictEqual(log.chooseLocation, 1);
    } finally {
      restore();
    }
  });

  await test('ensurePrompt：环境缺少定位/弹窗 API 时返回 unsupported，不崩', async () => {
    resetWx();
    const savedModal = wx.showModal;
    delete wx.showModal;
    try {
      const res = await location.ensurePrompt({ force: true });
      assert.strictEqual(res.allowed, false);
      assert.strictEqual(res.reason, 'unsupported');
    } finally {
      wx.showModal = savedModal;
    }
  });

  await test('locate 直连：成功时不弹「允许访问位置」说明，直接定位（默认不覆盖地块）', async () => {
    resetWx();
    const restore = stub(geo, 'reverseGeocode', () => Promise.resolve({ city: SH_CITY, source: 'qweather', reason: '' }));
    try {
      const res = await location.locate();
      assert.strictEqual(res.allowed, true);
      assert.strictEqual(res.location.source, 'gps');
      assert.strictEqual(log.modal.length, 0, '直连定位不应先弹用途说明');
      assert.strictEqual(log.getLocation, 1);
      assert.strictEqual(storage.get('location', {}).lat, 31.2304);
      assert.strictEqual(plots.get('plot_1').lat, 37.3052, '默认不覆盖活动地块');
    } finally {
      restore();
    }
  });

  await test('locate 直连：拒绝/失败时弹权限引导（含去设置/手动选点），取消不改位置', async () => {
    resetWx();
    behavior.locationMode = 'deny';
    behavior.modalConfirm = false;
    const res = await location.locate({ applyToActivePlot: true });
    assert.strictEqual(res.allowed, false);
    assert.strictEqual(res.reason, 'denied');
    assert.strictEqual(log.modal.length, 1);
    assert.ok(log.modal[0].content.indexOf('设置') >= 0);
    assert.ok(log.modal[0].content.indexOf('选点') >= 0);
    assert.strictEqual(log.openSetting, 0);
    assert.strictEqual(storage.get('location', null), null);
    assert.strictEqual(plots.get('plot_1').lat, 37.3052, '失败不应改活动地块');
  });

  await test('locate：显式 applyToActivePlot:true 才写回活动地块（设为地块位置场景）', async () => {
    resetWx();
    const restore = stub(geo, 'reverseGeocode', () => Promise.resolve({ city: SH_CITY, source: 'qweather', reason: '' }));
    try {
      const res = await location.locate({ applyToActivePlot: true });
      assert.strictEqual(res.allowed, true);
      const p1 = plots.get('plot_1');
      assert.strictEqual(p1.lat, 31.2304);
      assert.strictEqual(p1.lon, 121.4737);
      assert.strictEqual(p1.locationSource, '当前定位');
      assert.strictEqual(p1.regionSource, 'nearest');
      assert.strictEqual(p1.regionName, '上海市黄浦区');
    } finally {
      restore();
    }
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
