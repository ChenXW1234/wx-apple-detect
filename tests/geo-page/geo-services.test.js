// tests/geo-page/geo-services.test.js — geo 服务与地块坐标/当前地块 Node 单测
// 运行：node tests/geo-page/geo-services.test.js
// 覆盖：distanceMeters（haversine）、plots active 读写与坐标兼容、/api/poi 后端成功映射、
//       后端失败/无网络时示例收购点兜底、/api/weather/geo 城市搜索与坐标反查兜底。
const assert = require('assert');
const path = require('path');

const MP = path.resolve(__dirname, '..', '..', 'miniprogram');
const storage = require(path.join(MP, 'utils/storage.js'));
const seed = require(path.join(MP, 'data/seed.js'));
const geo = require(path.join(MP, 'services/geo.js'));
const plots = require(path.join(MP, 'services/plots.js'));
const config = require(path.join(MP, 'config/index'));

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

function freshPlots() {
  storage.__resetMemory();
  seed.ensure();
}

const realWx = global.wx;

/** 模拟后端：handler({url, method, data}) 返回 data 或抛错；成功回调异步执行 */
function mockBackend(handler) {
  global.wx = {
    request(opt) {
      let data;
      try {
        data = handler({ url: opt.url, method: opt.method, data: opt.data });
      } catch (e) {
        setTimeout(() => opt.fail && opt.fail({ errMsg: 'request:fail ' + (e.message || e) }), 0);
        return;
      }
      setTimeout(() => opt.success && opt.success({ statusCode: 200, data: data }), 0);
    },
  };
}

function restoreWx() {
  if (realWx === undefined) delete global.wx;
  else global.wx = realWx;
}

function approx(a, b, eps) {
  return Math.abs(Number(a) - Number(b)) <= (eps || 1e-6);
}

function assertSortedByDistance(list) {
  for (let i = 0; i < list.length - 1; i++) {
    assert.ok(list[i].distanceM <= list[i + 1].distanceM, '收购点未按距离升序');
  }
}

(async () => {
  console.log('\n[geo 服务 / 地块坐标单测] ' + new Date().toISOString());

  // ---------- 1. distanceMeters ----------
  await test('distanceMeters：同点 0、1 度纬度约 111.2km、经度对称', () => {
    assert.strictEqual(geo.distanceMeters({ lat: 37.3, lon: 120.8 }, { lat: 37.3, lon: 120.8 }), 0);
    const d = geo.distanceMeters({ lat: 37, lon: 120 }, { lat: 38, lon: 120 });
    assert.ok(approx(d, 111195, 300), '1 度纬度应约 111195 m，实际 ' + d);
    const a = geo.distanceMeters({ lat: 37.3052, lon: 120.8421 }, { lat: 37.29, lon: 120.8612 });
    const b = geo.distanceMeters({ lat: 37.29, lon: 120.8612 }, { lat: 37.3052, lon: 120.8421 });
    assert.strictEqual(a, b);
    assert.ok(a > 1000 && a < 3000, '两地实际距离应在 1~3km，实际 ' + a);
  });

  await test('distanceMeters：非法坐标返回 NaN（null 不被当成 0）', () => {
    assert.ok(isNaN(geo.distanceMeters(null, { lat: 37, lon: 120 })));
    assert.ok(isNaN(geo.distanceMeters({ lat: null, lon: null }, { lat: 37, lon: 120 })));
    assert.ok(isNaN(geo.distanceMeters({ lat: 120, lon: 30 }, { lat: 37, lon: 120 })), '纬度超界应为非法');
    assert.ok(isNaN(geo.distanceMeters({ lat: '', lon: '' }, { lat: 37, lon: 120 })));
  });

  // ---------- 2. 当前地块 ----------
  await test('plots.getActiveId：seed 默认 activePlotId=plot_1，getActive 返回该地块', () => {
    freshPlots();
    assert.strictEqual(plots.getActiveId(), 'plot_1');
    assert.strictEqual(plots.getActive().name, '东坡 3 号园');
    assert.strictEqual(plots.getActive().address, '山东省烟台市栖霞市桃村镇东坡村');
  });

  await test('plots.setActiveId：写 storage gs:settings 并生效；切到 plot_2 后 getActive 变化', () => {
    freshPlots();
    plots.setActiveId('plot_2');
    const settings = storage.get('settings', {});
    assert.strictEqual(settings.activePlotId, 'plot_2');
    assert.strictEqual(plots.getActiveId(), 'plot_2');
    assert.strictEqual(plots.getActive().name, '南岭 1 号园');
    plots.setActiveId('');
    assert.strictEqual(storage.get('settings', {}).activePlotId, undefined);
    assert.strictEqual(plots.getActiveId(), plots.list()[0].id, '清空后应回退到第一块地');
  });

  await test('plots.getActiveId：activePlotId 指向已删除地块时回退第一块地', () => {
    freshPlots();
    plots.setActiveId('plot_3');
    plots.remove('plot_3');
    assert.strictEqual(storage.get('settings', {}).activePlotId, undefined);
    assert.ok(plots.getActiveId() && plots.getActive(), '删除当前地块后应回退到现有地块');
  });

  await test('plots 空数据：getActiveId 返回空串、getActive 返回 null', () => {
    storage.__resetMemory();
    assert.strictEqual(plots.getActiveId(), '');
    assert.strictEqual(plots.getActive(), null);
    assert.strictEqual(plots.hasLocation(plots.getActive()), false);
  });

  await test('plots.hasLocation/coordText/locationText：坐标校验与展示', () => {
    freshPlots();
    const p1 = plots.get('plot_1');
    assert.strictEqual(plots.hasLocation(p1), true);
    assert.strictEqual(plots.coordText(p1), '37.3052, 120.8421');
    assert.strictEqual(plots.locationText(p1), '山东省烟台市栖霞市桃村镇东坡村');
    assert.strictEqual(plots.hasLocation({ lat: null, lon: null }), false);
    assert.strictEqual(plots.hasLocation({ lat: 37.3 }), false);
    assert.strictEqual(plots.coordText({ lat: null, lon: null }), '');
  });

  await test('plots.save：坐标/地址/城市可保存并回读；不传坐标的编辑保留原坐标', () => {
    storage.__resetMemory();
    const created = plots.save({
      name: '测试定位园',
      varietyKey: 'fuji',
      lat: 37.3052,
      lon: 120.8421,
      address: '山东省烟台市栖霞市桃村镇东坡村',
      city: '烟台市',
      district: '栖霞市',
    });
    assert.strictEqual(created.lat, 37.3052);
    assert.strictEqual(created.lon, 120.8421);
    assert.strictEqual(created.city, '烟台市');
    assert.strictEqual(created.address, '山东省烟台市栖霞市桃村镇东坡村');
    const edited = plots.save({ id: created.id, name: '测试定位园改', treeCount: 120, regionKey: 'yantai' });
    assert.strictEqual(edited.lat, 37.3052, '未传 lat 时应保留原坐标');
    assert.strictEqual(edited.address, '山东省烟台市栖霞市桃村镇东坡村');
    const cleared = plots.save({ id: created.id, name: '测试定位园改', lat: null, lon: null, address: '', city: '' });
    assert.strictEqual(cleared.lat, undefined);
    assert.strictEqual(cleared.lon, undefined);
    assert.strictEqual(cleared.address, undefined);
    assert.strictEqual(scrub(plots.get(created.id)).hasLat, false);
  });

  function scrub(p) {
    return { hasLat: Object.prototype.hasOwnProperty.call(p, 'lat') && p.lat !== null };
  }

  // ---------- 3. POI 失败态：绝不返回参考市场/模拟点 ----------
  await test('getNearbyPoi：无 wx 环境 → source=none + 空 pois + 可读原因（不生成参考市场）', async () => {
    delete global.wx;
    const res = await geo.getNearbyPoi({ lat: 37.3052, lon: 120.8421, radiusMeters: 20000 });
    assert.strictEqual(res.source, 'none');
    assert.notStrictEqual(res.source, 'amap');
    assert.deepStrictEqual(res.pois, [], '绝不能返回参考市场/模拟点');
    assert.ok(res.reason && res.reason.length > 0, '必须透出失败原因');
    assert.ok(res.reason.indexOf('网络') >= 0 || res.reason.indexOf('后端') >= 0, '原因应可读：' + res.reason);
    assert.deepStrictEqual(res.center, { lat: 37.3052, lon: 120.8421 });
  });

  await test('getNearbyPoi：无坐标时返回 source=none 与引导文案，不崩溃', async () => {
    delete global.wx;
    const res = await geo.getNearbyPoi({});
    assert.strictEqual(res.source, 'none');
    assert.deepStrictEqual(res.pois, []);
    assert.ok(res.reason.indexOf('缺少有效坐标') >= 0 || res.reason.indexOf('选择位置') >= 0);
  });

  await test('getNearbyPoi：后端网络失败 → source=none、空列表、原因提示检查后端/网络', async () => {
    mockBackend(() => {
      throw new Error('connect ECONNREFUSED');
    });
    const res = await geo.getNearbyPoi({ lat: 37.3052, lon: 120.8421, radiusMeters: 10000 });
    restoreWx();
    assert.strictEqual(res.source, 'none');
    assert.deepStrictEqual(res.pois, []);
    assert.ok(res.reason.indexOf('后端') >= 0 || res.reason.indexOf('网络') >= 0, '原因应提示后端/网络：' + res.reason);
  });

  await test('getNearbyPoi：后端 404 → source=none，原因含 404/重启提示', async () => {
    global.wx = {
      request(opt) {
        setTimeout(() => opt.success({ statusCode: 404, data: { detail: 'Not Found' } }), 0);
      },
    };
    const res = await geo.getNearbyPoi({ lat: 37.3052, lon: 120.8421, radiusMeters: 10000 });
    restoreWx();
    assert.strictEqual(res.source, 'none');
    assert.deepStrictEqual(res.pois, []);
    assert.ok(res.reason.indexOf('404') >= 0, '原因应包含 HTTP 状态：' + res.reason);
    assert.ok(res.reason.indexOf('重启') >= 0, '应提示重启后端：' + res.reason);
  });

  await test('getNearbyPoi：高德 Key 10009 → source=none + 可读 Key 提示（不生成参考市场）', async () => {
    mockBackend(() => ({
      ok: false,
      source: 'unavailable',
      reason: 'Amap 10009: USERKEY_PLAT_NOMATCH - create a Web服务 (Web Service) key',
    }));
    const res = await geo.getNearbyPoi({ lat: 37.3052, lon: 120.8421, radiusMeters: 10000 });
    restoreWx();
    assert.strictEqual(res.source, 'none');
    assert.strictEqual(res.sourceLabel, '查询失败');
    assert.deepStrictEqual(res.pois, []);
    assert.ok(res.reason.indexOf('Web 服务') >= 0 || res.reason.indexOf('Web服务') >= 0, '应提示使用 Web 服务 Key：' + res.reason);
    assert.ok(res.reason.indexOf('server/.env') >= 0 && res.reason.indexOf('重启后端') >= 0, '应提示配置 server/.env 并重启：' + res.reason);
    assert.ok((res.reasonDetail || '').indexOf('USERKEY_PLAT_NOMATCH') >= 0, '保留原始原因便于排障');
  });

  await test('getNearbyPoi：后端返回非 amap 数据 → source=none（不接受模拟/未知来源）', async () => {
    mockBackend(() => ({ ok: true, source: 'fixture', pois: [{ id: 'x', name: '假市场', lat: 37.3, lon: 120.8 }] }));
    const res = await geo.getNearbyPoi({ lat: 37.3052, lon: 120.8421, radiusMeters: 10000 });
    restoreWx();
    assert.strictEqual(res.source, 'none');
    assert.deepStrictEqual(res.pois, [], '非高德来源不应展示');
    assert.ok(res.reason.indexOf('高德') >= 0);
  });

  await test('buildFixturePois 仅保留为工具函数，默认不再被 getNearbyPoi 使用', async () => {
    assert.strictEqual(typeof geo.buildFixturePois, 'function');
    const list = geo.buildFixturePois({ lat: 37.3052, lon: 120.8421 }, 20000, 20);
    assert.ok(list.length >= 2, '工具函数本身仍可用（测试/兼容）');
    delete global.wx;
    const res = await geo.getNearbyPoi({ lat: 37.3052, lon: 120.8421, radiusMeters: 20000 });
    assert.strictEqual(res.source, 'none', '真实查询失败绝不退化成参考市场');
    assert.deepStrictEqual(res.pois, []);
  });

  // ---------- 4. POI 后端成功路径 ----------
  await test('getNearbyPoi：/api/poi 成功时映射高德数据（tag/距离/quote/tel）并透传参数', async () => {
    let captured = null;
    mockBackend((req) => {
      captured = req;
      return {
        ok: true,
        source: 'amap',
        sourceLabel: '高德地图',
        center: { lon: 120.8421, lat: 37.3052 },
        pois: [
          {
            id: 'B1',
            name: '栖霞果品批发市场',
            address: '山东省烟台市栖霞市庄园路 8 号',
            distanceM: 3200,
            tag: '批发市场',
            lat: 37.31,
            lon: 120.85,
            tel: '0535-1234567',
            quote: null,
          },
          {
            id: 'B2',
            name: '桃村苹果收购点',
            address: '山东省烟台市栖霞市桃村镇',
            qtype: '购物服务;市场',
            lat: 37.3,
            lon: 120.85,
          },
        ],
      };
    });
    const res = await geo.getNearbyPoi({ lat: 37.3052, lon: 120.8421, radiusMeters: 10000, keywords: '苹果收购' });
    restoreWx();
    assert.ok(captured, '应发起后端请求');
    assert.ok(String(captured.url).indexOf('/api/poi') >= 0, '应请求 /api/poi，实际 ' + captured.url);
    assert.strictEqual(Number(captured.data.lat), 37.3052);
    assert.strictEqual(Number(captured.data.lon), 120.8421);
    assert.strictEqual(Number(captured.data.radius), 10000);
    assert.strictEqual(captured.data.keywords, '苹果收购');
    assert.strictEqual(res.source, 'amap');
    assert.strictEqual(res.sourceLabel, '高德地图');
    assert.strictEqual(res.reason, '');
    assert.strictEqual(res.pois.length, 2);
    assert.strictEqual(res.pois[0].id, 'B2', '应按距离升序（900m 的排前）');
    assert.ok(approx(res.pois[0].distanceM, 900 - 0) || (res.pois[0].distanceM > 0 && res.pois[0].distanceM < 3200));
    assert.strictEqual(res.pois[0].tag, '批发市场', 'tag 应按 qtype 映射');
    assert.strictEqual(res.pois[1].tel, '0535-1234567');
    assert.strictEqual(res.pois[1].quote, null);
  });

  await test('getNearbyPoi：后端 ok:false（一般原因）→ source=none + 空列表 + 原因透出', async () => {
    mockBackend(() => ({ ok: false, source: 'unavailable', reason: 'AMAP_KEY 未配置' }));
    const res = await geo.getNearbyPoi({ lat: 37.3052, lon: 120.8421, radiusMeters: 10000 });
    restoreWx();
    assert.strictEqual(res.source, 'none');
    assert.deepStrictEqual(res.pois, []);
    assert.ok((res.reasonDetail || res.reason || '').indexOf('AMAP_KEY') >= 0, 'reasonDetail 应包含后端原因：' + (res.reasonDetail || res.reason));
    assert.ok(res.reason.indexOf('高德') >= 0);
  });

  await test('getNearbyPoi：后端返回空列表时保持 source=amap 空结果（不伪造收购点）', async () => {
    mockBackend(() => ({ ok: true, source: 'amap', sourceLabel: '高德地图', pois: [] }));
    const res = await geo.getNearbyPoi({ lat: 37.3052, lon: 120.8421, radiusMeters: 10000 });
    restoreWx();
    assert.strictEqual(res.source, 'amap');
    assert.deepStrictEqual(res.pois, []);
  });

  // ---------- 5. 城市搜索 / 坐标反查 ----------
  await test('searchCity：后端成功返回城市列表（含经纬度）', async () => {
    let captured = null;
    mockBackend((req) => {
      captured = req;
      return {
        ok: true,
        source: 'qweather',
        cities: [{ id: '101120503', name: '栖霞', adm1: '山东', adm2: '烟台', lat: 37.3, lon: 120.83, district: '栖霞市' }],
      };
    });
    const res = await geo.searchCity('栖霞');
    restoreWx();
    assert.ok(String(captured.url).indexOf('/api/weather/geo') >= 0);
    assert.strictEqual(captured.data.q, '栖霞');
    assert.strictEqual(res.source, 'qweather');
    assert.strictEqual(res.cities.length, 1);
    assert.strictEqual(res.cities[0].name, '栖霞');
    assert.ok(isFinite(res.cities[0].lat));
  });

  await test('searchCity：后端不可用时用 config.REGIONS 模糊匹配并说明来源', async () => {
    delete global.wx;
    const res = await geo.searchCity('洛川');
    assert.strictEqual(res.source, 'fixture');
    assert.strictEqual(res.cities.length, 1);
    assert.strictEqual(res.cities[0].regionKey, 'luochuan');
    assert.ok(res.reason.indexOf('内置产区') >= 0);
    const empty = await geo.searchCity('不存在的城市');
    assert.deepStrictEqual(empty.cities, []);
    assert.ok(empty.reason.length > 0);
    const blank = await geo.searchCity('');
    assert.strictEqual(blank.source, 'none');
  });

  await test('searchCity：后端无结果时回退内置产区匹配', async () => {
    mockBackend(() => ({ ok: true, source: 'qweather', cities: [] }));
    const res = await geo.searchCity('烟台');
    restoreWx();
    assert.strictEqual(res.source, 'fixture');
    assert.ok(res.cities.some((c) => c.regionKey === 'yantai'));
  });

  await test('reverseGeocode：后端成功返回城市；失败/不可用时返回 city:null（不再用最近产区推断）', async () => {
    mockBackend(() => ({
      ok: true,
      source: 'qweather',
      city: { name: '栖霞市', adm1: '山东', adm2: '烟台市', lat: 37.3, lon: 120.83 },
    }));
    const okRes = await geo.reverseGeocode({ lat: 37.3052, lon: 120.8421 });
    restoreWx();
    assert.strictEqual(okRes.source, 'qweather');
    assert.strictEqual(okRes.city.name, '栖霞市');

    delete global.wx;
    const fb = await geo.reverseGeocode({ lat: 37.3052, lon: 120.8421 });
    assert.strictEqual(fb.city, null, '不可用时不得用最近产区推断城市（避免显示山西/烟台）');
    assert.strictEqual(fb.source, 'none');
    assert.ok(fb.reason.length > 0);

    const far = await geo.reverseGeocode({ lat: 0, lon: 0 });
    assert.strictEqual(far.city, null);
    assert.strictEqual(far.source, 'none');
  });

  await test('reverseGeocode：后端 ok:false / HTTP 异常 → city:null + source:none + reason', async () => {
    mockBackend(() => ({ ok: false, source: 'unavailable', reason: 'QWeather GeoAPI unavailable' }));
    const r1 = await geo.reverseGeocode({ lat: 37.3052, lon: 120.8421 });
    restoreWx();
    assert.strictEqual(r1.city, null);
    assert.strictEqual(r1.source, 'none');
    assert.ok(r1.reason.indexOf('GeoAPI') >= 0 || r1.reason.length > 0);

    global.wx = {
      request(opt) {
        setTimeout(() => opt.success({ statusCode: 500, data: {} }), 0);
      },
    };
    const r2 = await geo.reverseGeocode({ lat: 37.3052, lon: 120.8421 });
    restoreWx();
    assert.strictEqual(r2.city, null);
    assert.strictEqual(r2.source, 'none');
    assert.ok(r2.reason.indexOf('500') >= 0 || r2.reason.length > 0);
  });

  await test('reverseGeocode：非法坐标返回 none，不抛异常', async () => {
    delete global.wx;
    const res = await geo.reverseGeocode({ lat: null, lon: 'x' });
    assert.strictEqual(res.source, 'none');
    assert.strictEqual(res.city, null);
  });

  // ---------- 6. 任意位置 / 就近参考产区 / 地块字段兼容 ----------
  await test('nearestRegionInfo：任意坐标返回就近参考产区（不限制 18 产区）', () => {
    const near = geo.nearestRegionInfo(37.3052, 120.8421);
    assert.ok(near && near.regionKey === 'yantai', '栖霞坐标就近参考产区应为 yantai，实际 ' + (near && near.regionKey));
    assert.ok(near.distanceM < 2000, '距离应很近，实际 ' + near.distanceM);
    assert.ok(near.regionName && near.short);

    // 上海（不在 18 产区内）仍能返回最近参考产区，仅作天气/行情兜底
    const sh = geo.nearestRegionInfo(31.2304, 121.4737);
    assert.ok(sh && sh.regionKey, '任意坐标应能匹配到最近参考产区');
    assert.ok(config.REGIONS.some((r) => r.key === sh.regionKey));
    assert.ok(sh.distanceM > 100000, '上海到最近参考产区应超过 100km，实际 ' + sh.distanceM);

    assert.strictEqual(geo.nearestRegionInfo(null, null), null);
    assert.strictEqual(geo.nearestRegionInfo(200, 120), null);
  });

  await test('cityAddressText：省市同名去重、省市县拼接', () => {
    assert.strictEqual(geo.cityAddressText({ adm1: '上海市', adm2: '上海市', district: '浦东新区', name: '浦东新区' }), '上海市浦东新区');
    assert.strictEqual(geo.cityAddressText({ adm1: '山东', adm2: '烟台', district: '栖霞市', name: '栖霞' }), '山东烟台栖霞市');
    assert.strictEqual(geo.cityAddressText({ adm1: '陕西', adm2: '延安市', name: '洛川县' }), '陕西延安市洛川县');
    assert.strictEqual(geo.cityAddressText(null), '');
    assert.strictEqual(geo.cityAddressText({}), '');
  });

  await test('plots.save：任意位置字段兼容（regionKey 可空 / 自定义 regionName / regionSource / locationSource）', () => {
    storage.__resetMemory();
    // 1) 就近参考：regionKey=最近参考产区，regionName=真实城市/地址
    const nearest = plots.save({
      name: '上海自定义园',
      varietyKey: 'fuji',
      lat: 31.2304,
      lon: 121.4737,
      address: '上海市黄浦区人民大道',
      city: '上海市',
      regionKey: 'yantai',
      regionName: '上海市黄浦区人民大道',
      regionSource: 'nearest',
      locationSource: '地图选点',
    });
    assert.strictEqual(nearest.regionKey, 'yantai');
    assert.strictEqual(nearest.regionName, '上海市黄浦区人民大道', 'regionName 应保留真实地址');
    assert.strictEqual(nearest.regionSource, 'nearest');
    assert.strictEqual(nearest.locationSource, '地图选点');

    // 2) 手动选参考产区
    const manual = plots.save({
      name: '手动产区园',
      varietyKey: 'fuji',
      lat: 31.2304,
      lon: 121.4737,
      address: '上海市黄浦区人民大道',
      regionKey: 'luochuan',
      regionSource: 'manual',
    });
    assert.strictEqual(manual.regionKey, 'luochuan');
    assert.strictEqual(manual.regionName, config.getRegion('luochuan').name, '未传 regionName 时用产区名');
    assert.strictEqual(manual.regionSource, 'manual');

    // 3) 不指定参考产区 + 仅手填地址（无坐标）
    const addrOnly = plots.save({
      name: '仅地址园',
      varietyKey: 'fuji',
      address: '云南省昭通市昭阳区某村',
      city: '昭通市',
      regionKey: '',
      regionName: '云南省昭通市昭阳区某村',
      regionSource: '',
    });
    assert.strictEqual(addrOnly.lat, undefined);
    assert.strictEqual(addrOnly.lon, undefined);
    assert.strictEqual(addrOnly.address, '云南省昭通市昭阳区某村');
    assert.strictEqual(addrOnly.regionKey, '');
    assert.strictEqual(addrOnly.regionName, '云南省昭通市昭阳区某村');
    assert.strictEqual(addrOnly.regionSource, '');
    assert.strictEqual(plots.hasLocation(addrOnly), false);

    // 4) 未知 regionKey 归一化为空；旧调用方不传坐标时保留原坐标
    const unknown = plots.save({ name: '未知产区园', regionKey: 'not_a_region', lat: 30, lon: 120 });
    assert.strictEqual(unknown.regionKey, '');
    const preserved = plots.save({ id: nearest.id, name: '上海自定义园', note: '只改备注' });
    assert.strictEqual(preserved.lat, 31.2304, '未传坐标应保留原坐标');
    assert.strictEqual(preserved.regionKey, 'yantai');
    assert.strictEqual(preserved.regionName, '上海市黄浦区人民大道');
    assert.strictEqual(preserved.regionSource, 'nearest');
    assert.strictEqual(preserved.locationSource, '地图选点');
  });

  await test('plots.save：部分更新（只写回位置）沿用原名称/品种/株数', () => {
    storage.__resetMemory();
    const created = plots.save({
      name: '位置写回园',
      varietyKey: 'gala',
      treeAge: 7,
      areaMu: 3,
      treeCount: 150,
      regionKey: 'yantai',
      lat: 37.3052,
      lon: 120.8421,
    });
    const updated = plots.save({
      id: created.id,
      lat: 31.2304,
      lon: 121.4737,
      address: '上海市黄浦区人民大道',
      city: '上海市',
      regionKey: 'yantai',
      regionName: '上海市黄浦区人民大道',
      regionSource: 'nearest',
      locationSource: '当前定位',
    });
    assert.strictEqual(updated.name, '位置写回园', '未传 name 应沿用原名');
    assert.strictEqual(updated.varietyKey, 'gala');
    assert.strictEqual(updated.treeCount, 150);
    assert.strictEqual(updated.lat, 31.2304);
    assert.strictEqual(updated.regionSource, 'nearest');
    assert.strictEqual(plots.list().length, 1, '部分更新不应新增地块');
  });

  await test('plots.save：旧逻辑兼容——不传 regionKey 的新建默认 yantai；旧地块 regionKey/无坐标不崩', () => {
    storage.__resetMemory();
    const legacy = plots.save({ name: '老调用方园', varietyKey: 'fuji', treeCount: 100 });
    assert.strictEqual(legacy.regionKey, 'yantai', '未传 regionKey 时保持历史默认');
    assert.strictEqual(legacy.regionName, config.getRegion('yantai').name);
    assert.strictEqual(plots.hasLocation(legacy), false);
    assert.strictEqual(plots.locationText(legacy), '', '无地址无坐标时 locationText 为空');
    // 直接写入旧格式数据（regionKey 有值、无坐标、无 regionSource）
    const all = storage.get('plots', []);
    all.push({ id: 'plot_old', name: '旧地块', varietyKey: 'fuji', varietyName: '红富士', regionKey: 'yantai', regionName: '山东 · 烟台栖霞', lat: null, updatedAt: '2025-01-01 10:00' });
    storage.set('plots', all);
    const old = plots.get('plot_old');
    assert.ok(old);
    assert.strictEqual(plots.hasLocation(old), false);
    assert.strictEqual(plots.locationText(old), '');
    assert.ok(plots.getActive(), '旧数据无 activePlotId 时应回退到现有地块而不崩');
  });

  // ---------- 汇总 ----------
  console.log('\n结果：通过 ' + passed + ' / ' + (passed + failures.length) + '，失败 ' + failures.length);
  if (failures.length) {
    failures.forEach((f) => {
      console.log('\n[' + f.name + ']');
      console.log(f.error && f.error.stack);
    });
    process.exit(1);
  }
})();
